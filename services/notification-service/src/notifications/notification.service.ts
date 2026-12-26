import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { counter, EVENTS, EventEnvelope, processOnce } from '@kargo/platform';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager, ILike } from 'typeorm';
import { NOTIFICATION_CONFIG, NotificationConfig } from '../config';
import { Channel, Contact, Notification, NotificationStatus, ShipmentContact } from '../domain/entities';
import { Draft, draftsFor, render } from '../domain/templates';
import { Mailer, MAILER, maskPhone, SMS_GATEWAY, SmsGateway } from '../delivery/transports';

const LEASE_MS = 60_000;

export interface NotificationView {
  id: string;
  kind: string;
  channel: Channel;
  audience: string;
  status: NotificationStatus;
  recipient: string | null;
  subject: string | null;
  body: string | null;
  trackingNumber: string | null;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
}

export interface NotificationFilter {
  status?: NotificationStatus;
  channel?: Channel;
  /** Takip numarasının tamamı ya da bir parçası; boşluk, tire ve küçük/büyük harf yok sayılır. */
  trackingNumber?: string;
  limit?: number;
}

export interface NotificationPage {
  items: NotificationView[];
  total: number;
  page: number;
  pageSize: number;
}

/** İletişim bilgisi henüz gelmediği için şimdilik gönderilemeyen bildirim: sonra yeniden denenir. */
class ContactNotYetKnown extends Error {}

const notificationsTotal = counter('notifications_total', 'Bildirim gönderim sonuçları: sent, retry (yeniden denenecek), failed (vazgeçildi)', ['channel', 'kind', 'outcome']);

@Injectable()
export class NotificationService {
  private readonly logger = new Logger(NotificationService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(NOTIFICATION_CONFIG) private readonly config: NotificationConfig,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(SMS_GATEWAY) private readonly sms: SmsGateway,
  ) {}

  // ---------------------------------------------------------------- Kafka girişi

  /**
   * Bir olayı işler: gerekiyorsa iletişim bilgisini kopyalar ve olayın bildirimlerini PENDING olarak kaydeder.
   * Olayın etkisi inbox ile aynı işlemde yazıldığı için aynı olay ikinci kez gelse de mükerrer bildirim açılmaz (FR-27).
   * Gönderim burada yapılmaz; e-posta sunucusu kapalıyken bile Kafka tüketimi sürer (NFR-04).
   */
  async handleEvent(event: EventEnvelope): Promise<void> {
    await processOnce(this.dataSource, event, async (manager) => {
      await this.learnContacts(manager, event);
      for (const draft of draftsFor(event)) await this.insertDraft(manager, event.eventId, draft);
    });
  }

  // Bildirim servisi başka servisin veritabanına bakmaz. Kime e-posta/SMS gideceğini bilmek için
  // kayıt ve gönderi olaylarındaki iletişim bilgisini kendi tablosuna kopyalar.
  private async learnContacts(manager: EntityManager, event: EventEnvelope): Promise<void> {
    const p = event.payload as Record<string, any>;
    if (event.eventType === EVENTS.UserRegistered && typeof p.userId === 'string' && typeof p.email === 'string') {
      await manager.query(
        `INSERT INTO contacts (user_id, email, full_name, role) VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id) DO UPDATE SET email = EXCLUDED.email, full_name = EXCLUDED.full_name, role = EXCLUDED.role`,
        [p.userId, p.email, p.fullName ?? '', p.role ?? 'customer'],
      );
    }
    if (event.eventType === EVENTS.ShipmentCreated && typeof p.shipmentId === 'string') {
      await manager.query(
        `INSERT INTO shipment_contacts (shipment_id, tracking_number, customer_id, sender_name, recipient_name, recipient_phone, origin_city, destination_city)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (shipment_id) DO UPDATE SET tracking_number = EXCLUDED.tracking_number`,
        [p.shipmentId, p.trackingNumber ?? null, p.customerId, p.sender?.name ?? '', p.recipient?.name ?? '', p.recipient?.phone ?? '', p.originCity ?? '', p.destinationCity ?? ''],
      );
    }
  }

  // Aynı olayın taslağı daha önce yazıldıysa orIgnore ile atlanır; tekrar gelen olay çift bildirim üretmez.
  private async insertDraft(manager: EntityManager, eventId: string, draft: Draft): Promise<void> {
    await manager
      .createQueryBuilder()
      .insert()
      .into(Notification)
      .values({
        id: randomUUID(),
        eventId,
        kind: draft.kind,
        audience: draft.audience,
        channel: draft.channel,
        shipmentId: draft.shipmentId ?? null,
        customerId: draft.customerId ?? null,
        trackingNumber: draft.trackingNumber ?? null,
        data: draft.data as never,
      })
      .orIgnore()
      .execute();
  }

  // ---------------------------------------------------------------- Gönderim

  /**
   * Vadesi gelen bildirimleri gönderir. Satırlar önce kısa bir işlemde "kiralanır" (deneme sayısı artar, sonraki
   * deneme zamanı ilerletilir); ağ çağrısı bu işlemin dışında yapılır. Servis kopyaları aynı bildirimi iki kez almaz.
   * @returns bu turda başarıyla gönderilen bildirim sayısı
   */
  async deliverDue(now: Date = new Date()): Promise<number> {
    const claimed = await this.claimDue(now);
    let sent = 0;
    for (const notification of claimed) {
      if (await this.deliverOne(notification, now)) sent += 1;
    }
    return sent;
  }

  // Satırlar kilitli okunur; skip_locked açıksa başka kopyanın tuttuğu satırlar beklenmeden atlanır.
  // Kiralama süresi dolana kadar aynı bildirimi başka bir tur almaz.
  private claimDue(now: Date): Promise<Notification[]> {
    return this.dataSource.transaction(async (manager) => {
      const query = manager
        .getRepository(Notification)
        .createQueryBuilder('n')
        .where('n.status = :status', { status: 'PENDING' })
        .andWhere('n.nextAttemptAt <= :now', { now })
        .orderBy('n.createdAt', 'ASC')
        .limit(this.config.batchSize)
        .setLock('pessimistic_write');
      if (this.config.skipLockedRows) query.setOnLocked('skip_locked');
      const due = await query.getMany();
      for (const notification of due) {
        notification.attempts += 1;
        notification.nextAttemptAt = new Date(now.getTime() + LEASE_MS);
        await manager.getRepository(Notification).save(notification);
      }
      return due;
    });
  }

  // Tek bildirimi gönderir. İletişim bilgisi henüz gelmediyse (olay sırası garanti değil) bu da
  // bir hata sayılır ve geri çekilmeli aralıklarla yeniden denenir.
  private async deliverOne(notification: Notification, now: Date): Promise<boolean> {
    const repository = this.dataSource.getRepository(Notification);
    try {
      const shipment = notification.shipmentId ? await this.dataSource.getRepository(ShipmentContact).findOneBy({ shipmentId: notification.shipmentId }) : null;
      const trackingNumber = notification.trackingNumber ?? shipment?.trackingNumber ?? null;

      if (notification.channel === 'EMAIL') {
        const customerId = notification.customerId ?? shipment?.customerId;
        const contact = customerId ? await this.dataSource.getRepository(Contact).findOneBy({ userId: customerId }) : null;
        if (!contact) throw new ContactNotYetKnown('Gönderici e-posta adresi henüz bilinmiyor');
        const message = render(notification.kind, 'EMAIL', notification.data, { baseUrl: this.config.publicBaseUrl, recipientName: contact.fullName, trackingNumber });
        await this.mailer.send({ to: contact.email, subject: message.subject as string, text: message.text, html: message.html });
        notification.recipient = contact.email;
        notification.subject = message.subject ?? null;
        notification.body = message.text;
      } else {
        if (!shipment || !shipment.recipientPhone) throw new ContactNotYetKnown('Alıcı telefonu henüz bilinmiyor');
        const message = render(notification.kind, 'SMS', notification.data, { baseUrl: this.config.publicBaseUrl, trackingNumber });
        await this.sms.send({ to: shipment.recipientPhone, text: message.text });
        notification.recipient = maskPhone(shipment.recipientPhone);
        notification.body = message.text;
      }
      notificationsTotal.inc({ channel: notification.channel, kind: notification.kind, outcome: 'sent' });
      notification.status = 'SENT';
      notification.sentAt = new Date();
      notification.lastError = null;
      await repository.save(notification);
      return true;
    } catch (error) {
      const reason = (error as Error).message.slice(0, 300);
      if (notification.attempts >= this.config.maxAttempts) {
        notification.status = 'FAILED';
        notificationsTotal.inc({ channel: notification.channel, kind: notification.kind, outcome: 'failed' });
        this.logger.error(`Bildirim gönderilemedi, vazgeçildi (${notification.kind}/${notification.channel}): ${reason}`);
      } else {
        // Üstel bekleme: 5 sn, 10 sn, 20 sn ... en çok 5 dk
        const delay = Math.min(5000 * 2 ** (notification.attempts - 1), 300_000);
        notification.nextAttemptAt = new Date(now.getTime() + delay);
        notificationsTotal.inc({ channel: notification.channel, kind: notification.kind, outcome: 'retry' });
        if (!(error instanceof ContactNotYetKnown)) this.logger.warn(`Bildirim gönderimi başarısız, yeniden denenecek (${reason})`);
      }
      notification.lastError = reason;
      await repository.save(notification);
      return false;
    }
  }

  // ---------------------------------------------------------------- Sorgu

  async list(filter: NotificationFilter): Promise<NotificationView[]> {
    const rows = await this.dataSource.getRepository(Notification).find({
      where: this.where(filter),
      order: { createdAt: 'DESC' },
      take: Math.min(Math.max(filter.limit ?? 50, 1), 200),
    });
    return rows.map(toView);
  }

  /** Yönetici ekranı için sayfalı sorgu: en yeniden eskiye, toplam kayıt sayısıyla birlikte. */
  async search(filter: NotificationFilter, page = 1, pageSize = 20): Promise<NotificationPage> {
    const size = Math.min(Math.max(pageSize, 1), 100);
    const [rows, total] = await this.dataSource.getRepository(Notification).findAndCount({
      where: this.where(filter),
      order: { createdAt: 'DESC', id: 'DESC' },
      skip: (Math.max(page, 1) - 1) * size,
      take: size,
    });
    return { items: rows.map(toView), total, page: Math.max(page, 1), pageSize: size };
  }

  private where(filter: NotificationFilter) {
    // Yalnızca harf ve rakam kalır; böylece LIKE'ın özel karakterleri (%, _) aramaya karışmaz
    const tracking = filter.trackingNumber?.replace(/[\s-]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    return {
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.channel ? { channel: filter.channel } : {}),
      ...(tracking ? { trackingNumber: ILike(`%${tracking}%`) } : {}),
    };
  }
}

function toView(row: Notification): NotificationView {
  return {
    id: row.id,
    kind: row.kind,
    channel: row.channel,
    audience: row.audience,
    status: row.status,
    recipient: row.recipient,
    subject: row.subject,
    body: row.body,
    trackingNumber: row.trackingNumber,
    attempts: row.attempts,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
    sentAt: row.sentAt?.toISOString() ?? null,
  };
}
