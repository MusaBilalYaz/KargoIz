import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppError, AuthUser, counter, EVENTS, EventEnvelope } from '@kargo/platform';

const courierLocations = counter('courier_locations_total', 'İşlenen kurye konum güncellemeleri (eski ve geçersiz olanlar sayılmaz)');
import { createHash, createHmac } from 'node:crypto';
import { LIVE_CONFIG, LiveConfig } from './config';
import type { ActiveStop, CourierLocation, CourierOverview, LatLng, LinkRecord, LinkStatus, LiveView, LocationView } from './domain/types';
import { EVENT_PUBLISHER, EventPublisher } from './publisher';
import { LIVE_STORE, LiveStore } from './store/live-store';

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.length > 0 ? value : undefined);

const point = (value: unknown): LatLng | null => {
  const v = value as { lat?: unknown; lng?: unknown } | null | undefined;
  return v && typeof v.lat === 'number' && typeof v.lng === 'number' && Number.isFinite(v.lat) && Number.isFinite(v.lng) ? { lat: v.lat, lng: v.lng } : null;
};

/** "Kemal Yılmaz" -> "Kemal Y." Alıcıya kuryenin tam adı gösterilmez. */
export function maskCourierName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'Kurye';
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1].charAt(0).toLocaleUpperCase('tr-TR')}.`;
}

/**
 * Olaydan türetilen, tekrar işlenince aynı değeri veren olay kimliği: aynı kaynak olay iki kez işlense bile
 * Bildirim servisi (inbox) ikinci SMS'i engeller.
 */
export function derivedEventId(sourceEventId: string, purpose: string): string {
  const hex = createHash('sha256').update(`${sourceEventId}:${purpose}`).digest('hex');
  const variant = ((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(18, 20)}-${hex.slice(20, 32)}`;
}

@Injectable()
export class LiveService {
  private readonly logger = new Logger(LiveService.name);

  constructor(
    @Inject(LIVE_STORE) private readonly store: LiveStore,
    @Inject(LIVE_CONFIG) private readonly config: LiveConfig,
    @Inject(EVENT_PUBLISHER) private readonly publisher: EventPublisher,
  ) {}

  /** Her paket ve deneme için sabit, tahmin edilemeyen belirteç; aynı olay tekrar işlenirse aynı bağlantı çıkar. */
  tokenFor(shipmentId: string, attempt: number): string {
    return createHmac('sha256', this.config.linkSecret).update(`v1:${shipmentId}:${attempt}`).digest('base64url').slice(0, 32);
  }

  // ---------------------------------------------------------------- Olaylar

  /** Dağıtıma çıkış: süreli bağlantıyı üretir, kuryeyi aktif yapar ve LiveTrackingLinkCreated olayını yayımlar (FR-29). */
  async onOutForDelivery(event: EventEnvelope): Promise<void> {
    if (await this.store.isProcessed(event.eventId)) return;
    const p = event.payload as Record<string, unknown>;
    const shipmentId = text(p.shipmentId);
    const courierId = text(p.courierId);
    const trackingNumber = text(p.trackingNumber);
    if (!shipmentId || !courierId || !trackingNumber) {
      this.logger.warn(`ShipmentOutForDelivery eksik alanlı, atlandı (${event.eventId})`);
      return;
    }
    const attempt = typeof p.attemptNumber === 'number' ? p.attemptNumber : 1;
    const createdAt = new Date(event.occurredAt);
    const expiresAt = new Date(createdAt.getTime() + this.config.linkTtlHours * 3_600_000);
    const remainingSeconds = Math.floor((expiresAt.getTime() - Date.now()) / 1000);
    if (remainingSeconds <= 0) {
      await this.store.markProcessed(event.eventId); // eski bir olayın tekrarı: bağlantı çoktan geçersiz
      return;
    }

    const link: LinkRecord = {
      token: this.tokenFor(shipmentId, attempt),
      shipmentId,
      trackingNumber,
      customerId: text(p.customerId) ?? null,
      courierId,
      courierName: text(p.courierName) ?? 'Kurye',
      attempt,
      destination: point(p.destination),
      status: 'ACTIVE',
      createdAt: createdAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
      closedAt: null,
    };
    const created = await this.store.createLinkIfAbsent(link, remainingSeconds);
    const existing = created ? link : await this.store.getLink(link.token);

    if (existing && existing.status === 'ACTIVE') {
      await this.store.setCourierMeta(courierId, { name: link.courierName, branchName: text(p.branchName) ?? null });
      await this.store.addActiveStop(courierId, {
        shipmentId,
        trackingNumber,
        destination: link.destination,
        sequence: typeof p.routeSequence === 'number' ? p.routeSequence : null,
      });
    }

    // Bağlantı kapanmışsa (olay tekrarı) yeni SMS gönderilmez.
    if (!existing || existing.status === 'ACTIVE') {
      await this.publisher.publish({
        eventId: derivedEventId(event.eventId, 'link'),
        eventType: EVENTS.LiveTrackingLinkCreated,
        version: 1,
        occurredAt: new Date().toISOString(),
        aggregateId: shipmentId,
        payload: { shipmentId, trackingNumber, token: link.token, expiresAt: link.expiresAt, courierId },
      });
    }
    // İşaret, Kafka'ya yazma başarılı olduktan sonra konur: yayın başarısız olursa olay yeniden işlenir (en az bir kez).
    await this.store.markProcessed(event.eventId);
  }

  /** Teslimat, başarısız teslimat veya iade: bağlantı kapanır, kurye bu duraktan düşer (UC-05). */
  async onShipmentClosed(event: EventEnvelope, status: LinkStatus): Promise<void> {
    const shipmentId = text((event.payload as Record<string, unknown>).shipmentId);
    if (!shipmentId) return;
    const link = await this.store.getLinkByShipment(shipmentId);
    if (!link || link.status !== 'ACTIVE') return;
    link.status = status;
    link.closedAt = new Date().toISOString();
    await this.store.updateLink(link, this.config.closedLinkRetentionHours * 3600);
    await this.store.removeActiveStop(link.courierId, shipmentId);
    await this.store.publish({ kind: 'link-closed', shipmentId, token: link.token, courierId: link.courierId, status });
  }

  /** Kurye simülatöründen veya mobil uygulamadan gelen konum (FR-28). */
  async onLocation(event: EventEnvelope): Promise<void> {
    const p = event.payload as Record<string, unknown>;
    const courierId = text(p.courierId);
    const lat = p.lat;
    const lng = p.lng;
    if (!courierId || typeof lat !== 'number' || typeof lng !== 'number' || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      this.logger.warn(`CourierLocationUpdated geçersiz, atlandı (${event.eventId})`);
      return;
    }
    const at = text(p.at) && !Number.isNaN(Date.parse(p.at as string)) ? (p.at as string) : event.occurredAt;
    // Yeniden başlatmada Kafka'dan eski konumlar tekrar okunabilir; kayıt ömründen eski olanlar atılır.
    if (Date.now() - Date.parse(at) > this.config.locationTtlSeconds * 1000) return;
    const location: CourierLocation = { lat, lng, speedKmh: typeof p.speedKmh === 'number' ? p.speedKmh : null, at };
    if (await this.store.setLocation(courierId, location, this.config.locationTtlSeconds)) {
      courierLocations.inc();
      await this.store.publish({ kind: 'location', courierId, location });
    }
  }

  // ---------------------------------------------------------------- Sorgular

  async viewByToken(token: string): Promise<LiveView> {
    const link = await this.store.getLink(token);
    if (!link) throw AppError.notFound('LINK_NOT_FOUND', 'Takip bağlantısı bulunamadı');
    if (link.status !== 'ACTIVE') {
      throw new AppError(410, 'LINK_CLOSED', closedMessage(link.status), { status: link.status, trackingNumber: link.trackingNumber });
    }
    if (Date.parse(link.expiresAt) <= Date.now()) {
      throw new AppError(410, 'LINK_EXPIRED', 'Bu takip bağlantısının süresi doldu', { trackingNumber: link.trackingNumber });
    }
    return this.buildView(link);
  }

  /** Göndericinin hesabından canlı izleme (FR-29): yalnızca kendi gönderisi ve yalnızca dağıtımdayken. */
  async viewByShipment(shipmentId: string, user: AuthUser): Promise<LiveView> {
    const link = await this.store.getLinkByShipment(shipmentId);
    if (!link) throw AppError.notFound('LIVE_NOT_AVAILABLE', 'Bu gönderi şu anda dağıtımda değil');
    if (user.role !== 'admin' && link.customerId !== user.id) throw AppError.forbidden();
    if (link.status !== 'ACTIVE' || Date.parse(link.expiresAt) <= Date.now()) {
      throw new AppError(410, 'LINK_CLOSED', closedMessage(link.status), { status: link.status });
    }
    return this.buildView(link);
  }

  /**
   * Gönderi takip sayfası için: takip numarasından, kullanıcının canlı izleyebileceği gönderi kimliği.
   * Yalnızca gönderici (veya yönetici) görür; başkasının paketi için ya da dağıtımda değilse aynı "yok" yanıtı döner,
   * böylece takip numarası denenerek kimin paketinin yolda olduğu anlaşılamaz.
   */
  async shipmentIdByTracking(trackingNumber: string, user: AuthUser): Promise<{ shipmentId: string }> {
    const link = await this.store.getLinkByTrackingNumber(trackingNumber);
    const visible = link && link.status === 'ACTIVE' && Date.parse(link.expiresAt) > Date.now() && (user.role === 'admin' || link.customerId === user.id);
    if (!visible) throw AppError.notFound('LIVE_NOT_AVAILABLE', 'Bu gönderi şu anda dağıtımda değil');
    return { shipmentId: link.shipmentId };
  }

  async linkForAccess(token: string): Promise<LinkRecord | null> {
    const link = await this.store.getLink(token);
    return link && link.status === 'ACTIVE' && Date.parse(link.expiresAt) > Date.now() ? link : null;
  }

  async linkForShipment(shipmentId: string): Promise<LinkRecord | null> {
    return this.store.getLinkByShipment(shipmentId);
  }

  /**
   * Yönetici haritası: yoldaki tüm kuryeler, son konumları ve durakları (FR-30).
   * Durak kayıtları süre dolunca Redis'ten silinir ama kurye kimliği aktif listede kalabilir; durağı olmayan
   * kurye yanıta girmez ve listeden temizlenir, böylece haritada adsız, konumsuz "hayalet" kartlar görünmez.
   */
  async couriers(): Promise<CourierOverview[]> {
    const ids = await this.store.listActiveCourierIds();
    const overviews = await Promise.all(
      ids.map(async (courierId): Promise<CourierOverview | null> => {
        const stops = await this.store.getActiveStops(courierId);
        if (stops.length === 0) {
          await this.store.pruneCourierIfIdle(courierId).catch(() => undefined);
          return null;
        }
        const [meta, location] = await Promise.all([this.store.getCourierMeta(courierId), this.store.getLocation(courierId)]);
        return {
          courierId,
          courierName: meta?.name ?? 'Kurye',
          branchName: meta?.branchName ?? null,
          location: location ? toLocationView(location) : null,
          stale: this.isStale(location),
          lastSeenAt: location?.at ?? null,
          stops: sortStops(stops),
        };
      }),
    );
    return overviews.filter((item): item is CourierOverview => item !== null).sort((a, b) => a.courierName.localeCompare(b.courierName, 'tr'));
  }

  async courierLocation(courierId: string): Promise<CourierLocation | null> {
    return this.store.getLocation(courierId);
  }

  async buildView(link: LinkRecord): Promise<LiveView> {
    const location = await this.store.getLocation(link.courierId);
    return {
      trackingNumber: link.trackingNumber,
      status: link.status,
      courierName: maskCourierName(link.courierName),
      destination: link.destination,
      location: location ? toLocationView(location) : null,
      stale: this.isStale(location),
      lastSeenAt: location?.at ?? null,
      expiresAt: link.expiresAt,
      closedAt: link.closedAt,
    };
  }

  isStale(location: CourierLocation | null, now: number = Date.now()): boolean {
    return !location || now - Date.parse(location.at) > this.config.staleAfterSeconds * 1000;
  }
}

const toLocationView = (location: CourierLocation): LocationView => ({ lat: location.lat, lng: location.lng, speedKmh: location.speedKmh, at: location.at });

const sortStops = (stops: ActiveStop[]): ActiveStop[] =>
  [...stops].sort((a, b) => (a.sequence ?? Number.MAX_SAFE_INTEGER) - (b.sequence ?? Number.MAX_SAFE_INTEGER) || a.trackingNumber.localeCompare(b.trackingNumber));

function closedMessage(status: LinkStatus): string {
  switch (status) {
    case 'DELIVERED':
      return 'Paketiniz teslim edildi; canlı izleme sona erdi';
    case 'FAILED':
      return 'Teslimat denemesi tamamlandı; canlı izleme sona erdi';
    case 'RETURNING':
      return 'Paket iade sürecinde; canlı izleme sona erdi';
    default:
      return 'Bu takip bağlantısı artık geçerli değil';
  }
}
