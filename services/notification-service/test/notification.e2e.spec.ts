import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { authProviders, configureApp, createEvent, EVENTS, TOKEN_ISSUER } from '@kargo/platform';
import jwt from 'jsonwebtoken';
import { DataType, newDb } from 'pg-mem';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { NOTIFICATION_ENTITIES, NOTIFICATION_MIGRATIONS } from '../src/app.module';
import { EmailMessage, Mailer, MAILER, SMS_GATEWAY, SmsGateway, SmsMessage } from '../src/delivery/transports';
import { Notification } from '../src/domain/entities';
import { NotificationModule } from '../src/notification.module';
import { NotificationService } from '../src/notifications/notification.service';

class FakeMailer implements Mailer {
  sent: EmailMessage[] = [];
  failing = false;
  async send(message: EmailMessage): Promise<void> {
    if (this.failing) throw new Error('SMTP bağlantısı reddedildi');
    this.sent.push(message);
  }
}

class FakeSms implements SmsGateway {
  sent: SmsMessage[] = [];
  async send(message: SmsMessage): Promise<void> {
    this.sent.push(message);
  }
}

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const tokenFor = (role: string) =>
  jwt.sign({ typ: 'access', email: `${role}@example.com`, role }, privateKey, { algorithm: 'RS256', issuer: TOKEN_ISSUER, subject: randomUUID(), expiresIn: 900 });

async function createInMemoryDataSource(): Promise<DataSource> {
  const db = newDb({ autoCreateForeignKeyIndices: true });
  db.public.registerFunction({ name: 'current_database', implementation: () => 'notification_test' });
  db.public.registerFunction({ name: 'version', implementation: () => 'PostgreSQL 17' });
  db.public.registerFunction({ name: 'now', returns: DataType.timestamptz, implementation: () => new Date(), impure: true });
  const dataSource: DataSource = await db.adapters.createTypeormDataSource({ type: 'postgres', entities: NOTIFICATION_ENTITIES, migrations: NOTIFICATION_MIGRATIONS });
  await dataSource.initialize();
  await dataSource.runMigrations();
  return dataSource;
}

describe('Bildirim servisi (uçtan uca)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let service: NotificationService;
  const mailer = new FakeMailer();
  const sms = new FakeSms();
  const adminToken = tokenFor('admin');

  const customerId = randomUUID();
  const shipmentId = randomUUID();
  const trackingNumber = 'KT000000000077';

  const registered = createEvent(EVENTS.UserRegistered, customerId, { userId: customerId, email: 'ayse@example.com', fullName: 'Ayşe Yılmaz', role: 'customer' });
  const created = createEvent(EVENTS.ShipmentCreated, shipmentId, {
    shipmentId,
    trackingNumber,
    customerId,
    sender: { name: 'Ayşe Yılmaz', phone: '+905550000001', city: 'İstanbul', district: 'Kadıköy', addressLine: 'Moda' },
    recipient: { name: 'Mehmet Demir', phone: '+905551112233', city: 'Ankara', district: 'Çankaya', addressLine: 'Tunalı' },
    originCity: 'İstanbul',
    destinationCity: 'Ankara',
    totalAmount: 192,
    dropOffDeadline: '2026-12-20T09:00:00.000Z',
  });

  beforeAll(async () => {
    process.env.NOTIFICATION_SKIP_LOCKED = 'false'; // pg-mem SKIP LOCKED desteklemiyor
    process.env.NOTIFICATION_MAX_ATTEMPTS = '3';
    dataSource = await createInMemoryDataSource();
    const moduleRef = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRootAsync({ useFactory: () => ({ type: 'postgres', entities: NOTIFICATION_ENTITIES }), dataSourceFactory: async () => dataSource }),
        NotificationModule,
      ],
      providers: [...authProviders(() => publicKey)],
    })
      .overrideProvider(MAILER)
      .useValue(mailer)
      .overrideProvider(SMS_GATEWAY)
      .useValue(sms)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app, { serviceName: 'notification', description: 'test' });
    await app.init();
    service = app.get(NotificationService);
  });

  afterAll(async () => {
    await app.close();
  });

  it('kayıt olan müşteriye hoş geldin e-postası gönderir', async () => {
    await service.handleEvent(registered);
    expect(await service.deliverDue()).toBe(1);
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0].to).toBe('ayse@example.com');
    expect(mailer.sent[0].subject).toContain('hoş geldiniz');
  });

  it('aynı olay ikinci kez gelirse mükerrer bildirim açılmaz', async () => {
    await service.handleEvent(registered);
    expect(await service.deliverDue()).toBe(0);
    expect(mailer.sent).toHaveLength(1);
  });

  it('gönderi oluşunca göndericiye e-posta gider', async () => {
    await service.handleEvent(created);
    await service.deliverDue();
    const mail = mailer.sent.at(-1) as EmailMessage;
    expect(mail.to).toBe('ayse@example.com');
    expect(mail.text).toContain('KT 0000 0000 0077');
    expect(mail.text).toContain('/takip/KT000000000077');
  });

  it('dağıtıma çıkışta göndericiye e-posta, alıcıya SMS gider; SMS numarası kayıtta maskelidir', async () => {
    const out = createEvent(EVENTS.ShipmentOutForDelivery, shipmentId, { shipmentId, trackingNumber, customerId, courierName: 'Kemal Kurye' });
    await service.handleEvent(out);
    await service.deliverDue();
    expect(sms.sent).toHaveLength(1);
    expect(sms.sent[0].to).toBe('+905551112233');
    const list = await service.list({ channel: 'SMS' });
    expect(list[0].recipient).toBe('0555 *** ** 33');
    expect(JSON.stringify(list)).not.toContain('5551112233');
  });

  it('canlı izleme bağlantısı alıcıya SMS ile gider', async () => {
    const link = createEvent(EVENTS.LiveTrackingLinkCreated, shipmentId, { shipmentId, trackingNumber, token: 'tok.en', expiresAt: new Date().toISOString() });
    await service.handleEvent(link);
    await service.deliverDue();
    expect((sms.sent.at(-1) as SmsMessage).text).toContain(`/takip/${trackingNumber}?k=tok.en`);
  });

  it('e-posta sunucusu kapalıyken bildirim beklemede kalır, açılınca gönderilir', async () => {
    mailer.failing = true;
    const delivered = createEvent(EVENTS.ShipmentDelivered, shipmentId, { shipmentId, trackingNumber, deliveryType: 'ADDRESS', receivedBy: 'Mehmet Demir' });
    await service.handleEvent(delivered);
    const before = mailer.sent.length;
    await service.deliverDue();
    expect(mailer.sent).toHaveLength(before);
    const pending = await service.list({ status: 'PENDING' });
    expect(pending.some((n) => n.kind === 'DELIVERED' && n.channel === 'EMAIL' && n.lastError?.includes('SMTP'))).toBe(true);

    mailer.failing = false;
    await service.deliverDue(new Date(Date.now() + 10 * 60_000)); // bekleme süresi geçtikten sonra
    expect(mailer.sent.at(-1)?.subject).toContain('teslim edildi');
  });

  it('deneme hakkı bitince bildirim FAILED olur', async () => {
    mailer.failing = true;
    const cancelled = createEvent(EVENTS.ShipmentCancelled, shipmentId, { shipmentId, trackingNumber, customerId, reason: 'CUSTOMER_REQUEST' });
    await service.handleEvent(cancelled);
    let at = Date.now();
    for (let i = 0; i < 4; i += 1) {
      at += 10 * 60_000;
      await service.deliverDue(new Date(at));
    }
    mailer.failing = false;
    const failed = await service.list({ status: 'FAILED' });
    expect(failed.some((n) => n.kind === 'SHIPMENT_CANCELLED')).toBe(true);
  });

  it('iletişim bilgisi henüz gelmediyse bildirim sonra denenir, kaybolmaz', async () => {
    const strangerShipment = randomUUID();
    await service.handleEvent(createEvent(EVENTS.ShipmentDelivered, strangerShipment, { shipmentId: strangerShipment, trackingNumber: 'KT000000000099', deliveryType: 'ADDRESS' }));
    await service.deliverDue();
    const pending = await service.list({ status: 'PENDING' });
    expect(pending.some((n) => n.trackingNumber === 'KT000000000099')).toBe(true);
  });

  describe('GET /api/notifications', () => {
    it('yönetici kayıtları sayfa sayfa listeler', async () => {
      const first = await request(app.getHttpServer()).get('/api/notifications?pageSize=5').set('Authorization', `Bearer ${adminToken}`).expect(200);
      expect(first.body.items.length).toBeGreaterThan(0);
      expect(first.body.items.length).toBeLessThanOrEqual(5);
      expect(first.body).toMatchObject({ page: 1, pageSize: 5 });
      expect(first.body.total).toBeGreaterThanOrEqual(first.body.items.length);

      const second = await request(app.getHttpServer()).get('/api/notifications?pageSize=5&page=2').set('Authorization', `Bearer ${adminToken}`).expect(200);
      const firstIds = new Set(first.body.items.map((n: { id: string }) => n.id));
      expect(second.body.page).toBe(2);
      expect(second.body.items.every((n: { id: string }) => !firstIds.has(n.id))).toBe(true);
    });

    it('varsayılan sayfa boyutu 20 kayıttır', async () => {
      const response = await request(app.getHttpServer()).get('/api/notifications').set('Authorization', `Bearer ${adminToken}`).expect(200);
      expect(response.body.pageSize).toBe(20);
      expect(response.body.items.length).toBeLessThanOrEqual(20);
    });

    it('filtreler çalışır', async () => {
      const response = await request(app.getHttpServer()).get('/api/notifications?status=SENT&channel=SMS').set('Authorization', `Bearer ${adminToken}`).expect(200);
      expect(response.body.items.length).toBeGreaterThan(0);
      expect(response.body.items.every((n: { channel: string; status: string }) => n.channel === 'SMS' && n.status === 'SENT')).toBe(true);
    });

    it('takip numarasına göre süzer: tam, biçimli ve kısmi numara', async () => {
      const get = (q: string) => request(app.getHttpServer()).get(`/api/notifications?trackingNumber=${encodeURIComponent(q)}`).set('Authorization', `Bearer ${adminToken}`);
      const full = await get(trackingNumber).expect(200);
      expect(full.body.items.length).toBeGreaterThan(0);
      expect(full.body.items.every((n: { trackingNumber: string }) => n.trackingNumber === trackingNumber)).toBe(true);
      const formatted = await get(trackingNumber.replace(/^(KT)(\d{4})(\d{4})(\d{4})$/, '$1 $2 $3 $4').toLowerCase()).expect(200);
      expect(formatted.body.total).toBe(full.body.total);
      const partial = await get(trackingNumber.slice(-4)).expect(200);
      expect(partial.body.items.some((n: { trackingNumber: string }) => n.trackingNumber === trackingNumber)).toBe(true);
      const none = await get('KT999999999999').expect(200);
      expect(none.body).toMatchObject({ items: [], total: 0 });
      await get('KT%27;--').expect(400);
    });

    it('geçersiz filtre 400 döner', async () => {
      await request(app.getHttpServer()).get('/api/notifications?status=YANLIS').set('Authorization', `Bearer ${adminToken}`).expect(400);
    });

    it('müşteri erişemez, anonim 401 alır', async () => {
      await request(app.getHttpServer()).get('/api/notifications').set('Authorization', `Bearer ${tokenFor('customer')}`).expect(403);
      await request(app.getHttpServer()).get('/api/notifications').expect(401);
    });
  });
  describe('yönetici istatistikleri', () => {
    it('kanala göre sonuçları, başarı oranını ve günlük sayıları verir; yalnızca yönetici görür', async () => {
      const http = () => request(app.getHttpServer());
      await http().get('/api/admin/stats/notifications').set('Authorization', `Bearer ${tokenFor('customer')}`).expect(403);
      const { body } = await http().get('/api/admin/stats/notifications').set('Authorization', `Bearer ${adminToken}`).expect(200);

      const total = await dataSource.getRepository(Notification).count();
      expect(total).toBeGreaterThan(0);
      expect(body.total).toBe(total);
      expect(body.byChannel.map((row: { channel: string }) => row.channel)).toEqual(['EMAIL', 'SMS']);
      expect(body.byChannel.reduce((sum: number, row: { sent: number }) => sum + row.sent, 0)).toBeGreaterThan(0);
      expect(body.successRate).toBeGreaterThan(0);
      expect(body.successRate).toBeLessThanOrEqual(1);
      expect(body.averageDeliverySeconds).toBeGreaterThanOrEqual(0);
      expect(body.byKind.length).toBeGreaterThan(0);
      expect(body.perDay).toHaveLength(14);
    });
  });
});
