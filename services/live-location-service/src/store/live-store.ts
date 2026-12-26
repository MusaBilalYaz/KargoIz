import Redis from 'ioredis';
import type { ActiveStop, CourierLocation, CourierMeta, LinkRecord, LiveMessage } from '../domain/types';

export const LIVE_STORE = Symbol('LIVE_STORE');

/**
 * Canlı konum verisinin saklandığı yer. Tüm veri Redis'tedir ve kısa ömürlüdür (rapor 4.5);
 * kalıcı kayıt tutulmaz, konum geçmişi saklanmaz.
 */
export interface LiveStore {
  /** Bağlantıyı yalnızca yoksa yazar. Zaten varsa false döner; tekrar işlenen olay kapanmış bağlantıyı canlandırmaz. */
  createLinkIfAbsent(link: LinkRecord, ttlSeconds: number): Promise<boolean>;
  updateLink(link: LinkRecord, ttlSeconds: number): Promise<void>;
  getLink(token: string): Promise<LinkRecord | null>;
  getLinkByShipment(shipmentId: string): Promise<LinkRecord | null>;
  getLinkByTrackingNumber(trackingNumber: string): Promise<LinkRecord | null>;

  setCourierMeta(courierId: string, meta: CourierMeta): Promise<void>;
  getCourierMeta(courierId: string): Promise<CourierMeta | null>;
  addActiveStop(courierId: string, stop: ActiveStop): Promise<void>;
  /** Durağı kaldırır; kuryenin kalan durak sayısını döner. */
  removeActiveStop(courierId: string, shipmentId: string): Promise<number>;
  getActiveStops(courierId: string): Promise<ActiveStop[]>;
  listActiveCourierIds(): Promise<string[]>;
  /** Durağı kalmamış kuryeyi aktif listeden çıkarır (durak kayıtları süre dolunca silindiğinde liste kendiliğinden temizlenmez). */
  pruneCourierIfIdle(courierId: string): Promise<void>;

  /** Konumu yalnızca mevcut kayıttan yeniyse yazar. */
  setLocation(courierId: string, location: CourierLocation, ttlSeconds: number): Promise<boolean>;
  getLocation(courierId: string): Promise<CourierLocation | null>;

  /** Olayı işlenmiş olarak işaretler; daha önce işlenmişse false döner. */
  markProcessed(eventId: string): Promise<boolean>;
  isProcessed(eventId: string): Promise<boolean>;

  publish(message: LiveMessage): Promise<void>;
  subscribe(handler: (message: LiveMessage) => void): Promise<void>;

  ping(): Promise<void>;
  close(): Promise<void>;
}

const CHANNEL = 'live';
const ACTIVE_SET = 'couriers:active';
const ACTIVE_TTL_SECONDS = 24 * 3600;
const PROCESSED_TTL_SECONDS = 24 * 3600;

const linkKey = (token: string) => `track-link:${token}`;
const shipmentKey = (shipmentId: string) => `shipment-link:${shipmentId}`;
const trackingKey = (trackingNumber: string) => `tracking-link:${trackingNumber}`;
const locationKey = (courierId: string) => `courier:${courierId}:location`;
const stopsKey = (courierId: string) => `courier:${courierId}:active`;
const metaKey = (courierId: string) => `courier:${courierId}:meta`;
const processedKey = (eventId: string) => `inbox:${eventId}`;

export class RedisLiveStore implements LiveStore {
  private readonly redis: Redis;
  private subscriber: Redis | undefined;

  constructor(private readonly options: { host: string; port: number; password?: string }) {
    this.redis = this.connect();
  }

  private connect(): Redis {
    const client = new Redis({
      ...this.options,
      maxRetriesPerRequest: 2,
      connectTimeout: 2000,
      commandTimeout: 1000,
      retryStrategy: (attempt) => Math.min(attempt * 200, 3000),
    });
    client.on('error', () => undefined); // hatalar çağrı sonuçlarında ele alınır
    return client;
  }

  async createLinkIfAbsent(link: LinkRecord, ttlSeconds: number): Promise<boolean> {
    const created = await this.redis.set(linkKey(link.token), JSON.stringify(link), 'EX', ttlSeconds, 'NX');
    if (created !== 'OK') return false;
    await this.redis.set(shipmentKey(link.shipmentId), link.token, 'EX', ttlSeconds);
    await this.redis.set(trackingKey(link.trackingNumber), link.token, 'EX', ttlSeconds);
    return true;
  }

  async updateLink(link: LinkRecord, ttlSeconds: number): Promise<void> {
    await this.redis.set(linkKey(link.token), JSON.stringify(link), 'EX', ttlSeconds);
    await this.redis.expire(shipmentKey(link.shipmentId), ttlSeconds);
    await this.redis.expire(trackingKey(link.trackingNumber), ttlSeconds);
  }

  async getLink(token: string): Promise<LinkRecord | null> {
    const raw = await this.redis.get(linkKey(token));
    return raw ? (JSON.parse(raw) as LinkRecord) : null;
  }

  async getLinkByShipment(shipmentId: string): Promise<LinkRecord | null> {
    const token = await this.redis.get(shipmentKey(shipmentId));
    return token ? this.getLink(token) : null;
  }

  async getLinkByTrackingNumber(trackingNumber: string): Promise<LinkRecord | null> {
    const token = await this.redis.get(trackingKey(trackingNumber));
    return token ? this.getLink(token) : null;
  }

  async setCourierMeta(courierId: string, meta: CourierMeta): Promise<void> {
    await this.redis.set(metaKey(courierId), JSON.stringify(meta), 'EX', ACTIVE_TTL_SECONDS);
  }

  async getCourierMeta(courierId: string): Promise<CourierMeta | null> {
    const raw = await this.redis.get(metaKey(courierId));
    return raw ? (JSON.parse(raw) as CourierMeta) : null;
  }

  async addActiveStop(courierId: string, stop: ActiveStop): Promise<void> {
    await this.redis.multi().hset(stopsKey(courierId), stop.shipmentId, JSON.stringify(stop)).expire(stopsKey(courierId), ACTIVE_TTL_SECONDS).sadd(ACTIVE_SET, courierId).exec();
  }

  async removeActiveStop(courierId: string, shipmentId: string): Promise<number> {
    await this.redis.hdel(stopsKey(courierId), shipmentId);
    const remaining = await this.redis.hlen(stopsKey(courierId));
    if (remaining === 0) await this.redis.srem(ACTIVE_SET, courierId);
    return remaining;
  }

  async getActiveStops(courierId: string): Promise<ActiveStop[]> {
    const all = await this.redis.hgetall(stopsKey(courierId));
    return Object.values(all).map((raw) => JSON.parse(raw) as ActiveStop);
  }

  async listActiveCourierIds(): Promise<string[]> {
    return this.redis.smembers(ACTIVE_SET);
  }

  async pruneCourierIfIdle(courierId: string): Promise<void> {
    if ((await this.redis.hlen(stopsKey(courierId))) === 0) await this.redis.srem(ACTIVE_SET, courierId);
  }

  async setLocation(courierId: string, location: CourierLocation, ttlSeconds: number): Promise<boolean> {
    const current = await this.getLocation(courierId);
    if (current && Date.parse(current.at) >= Date.parse(location.at)) return false;
    await this.redis.set(locationKey(courierId), JSON.stringify(location), 'EX', ttlSeconds);
    return true;
  }

  async getLocation(courierId: string): Promise<CourierLocation | null> {
    const raw = await this.redis.get(locationKey(courierId));
    return raw ? (JSON.parse(raw) as CourierLocation) : null;
  }

  async markProcessed(eventId: string): Promise<boolean> {
    return (await this.redis.set(processedKey(eventId), '1', 'EX', PROCESSED_TTL_SECONDS, 'NX')) === 'OK';
  }

  async isProcessed(eventId: string): Promise<boolean> {
    return (await this.redis.exists(processedKey(eventId))) === 1;
  }

  async publish(message: LiveMessage): Promise<void> {
    await this.redis.publish(CHANNEL, JSON.stringify(message));
  }

  async subscribe(handler: (message: LiveMessage) => void): Promise<void> {
    // Abonelik modundaki bağlantı başka komut çalıştıramaz; ayrı bir bağlantı kullanılır.
    const subscriber = new Redis({ ...this.options, retryStrategy: (attempt) => Math.min(attempt * 200, 3000) });
    subscriber.on('error', () => undefined);
    subscriber.on('message', (_channel, raw) => {
      try {
        handler(JSON.parse(raw) as LiveMessage);
      } catch {
        // bozuk ileti yok sayılır
      }
    });
    await subscriber.subscribe(CHANNEL);
    this.subscriber = subscriber;
  }

  async ping(): Promise<void> {
    await this.redis.ping();
  }

  async close(): Promise<void> {
    this.subscriber?.disconnect();
    this.redis.disconnect();
  }
}

/** Testler için bellek içi saklama; çökme simülasyonu için failing bayrağı vardır. */
export class InMemoryLiveStore implements LiveStore {
  failing = false;
  private readonly links = new Map<string, LinkRecord>();
  private readonly shipments = new Map<string, string>();
  private readonly trackingNumbers = new Map<string, string>();
  private readonly meta = new Map<string, CourierMeta>();
  private readonly stops = new Map<string, Map<string, ActiveStop>>();
  private readonly locations = new Map<string, CourierLocation>();
  private readonly processed = new Set<string>();
  private handlers: Array<(message: LiveMessage) => void> = [];
  readonly published: LiveMessage[] = [];

  private guard(): void {
    if (this.failing) throw new Error('Redis erişilemiyor');
  }

  async createLinkIfAbsent(link: LinkRecord): Promise<boolean> {
    this.guard();
    if (this.links.has(link.token)) return false;
    this.links.set(link.token, structuredClone(link));
    this.shipments.set(link.shipmentId, link.token);
    this.trackingNumbers.set(link.trackingNumber, link.token);
    return true;
  }

  async updateLink(link: LinkRecord): Promise<void> {
    this.guard();
    this.links.set(link.token, structuredClone(link));
  }

  async getLink(token: string): Promise<LinkRecord | null> {
    this.guard();
    return structuredClone(this.links.get(token) ?? null);
  }

  async getLinkByShipment(shipmentId: string): Promise<LinkRecord | null> {
    this.guard();
    const token = this.shipments.get(shipmentId);
    return token ? this.getLink(token) : null;
  }

  async getLinkByTrackingNumber(trackingNumber: string): Promise<LinkRecord | null> {
    this.guard();
    const token = this.trackingNumbers.get(trackingNumber);
    return token ? this.getLink(token) : null;
  }

  async setCourierMeta(courierId: string, meta: CourierMeta): Promise<void> {
    this.guard();
    this.meta.set(courierId, meta);
  }

  async getCourierMeta(courierId: string): Promise<CourierMeta | null> {
    this.guard();
    return this.meta.get(courierId) ?? null;
  }

  async addActiveStop(courierId: string, stop: ActiveStop): Promise<void> {
    this.guard();
    const map = this.stops.get(courierId) ?? new Map<string, ActiveStop>();
    map.set(stop.shipmentId, structuredClone(stop));
    this.stops.set(courierId, map);
  }

  async removeActiveStop(courierId: string, shipmentId: string): Promise<number> {
    this.guard();
    const map = this.stops.get(courierId);
    map?.delete(shipmentId);
    if (map && map.size === 0) this.stops.delete(courierId);
    return map?.size ?? 0;
  }

  async getActiveStops(courierId: string): Promise<ActiveStop[]> {
    this.guard();
    return [...(this.stops.get(courierId)?.values() ?? [])].map((stop) => structuredClone(stop));
  }

  async listActiveCourierIds(): Promise<string[]> {
    this.guard();
    return [...this.stops.keys()];
  }

  /** Test: süre dolumunu taklit eder; durak kaydı silinir ama kurye aktif listede kalır. */
  removeActiveStopRecordOnly(courierId: string, shipmentId: string): void {
    this.stops.get(courierId)?.delete(shipmentId);
  }

  async pruneCourierIfIdle(courierId: string): Promise<void> {
    this.guard();
    if ((this.stops.get(courierId)?.size ?? 0) === 0) this.stops.delete(courierId);
  }

  async setLocation(courierId: string, location: CourierLocation, _ttlSeconds?: number): Promise<boolean> {
    this.guard();
    const current = this.locations.get(courierId);
    if (current && Date.parse(current.at) >= Date.parse(location.at)) return false;
    this.locations.set(courierId, structuredClone(location));
    return true;
  }

  async getLocation(courierId: string): Promise<CourierLocation | null> {
    this.guard();
    return structuredClone(this.locations.get(courierId) ?? null);
  }

  async markProcessed(eventId: string): Promise<boolean> {
    this.guard();
    if (this.processed.has(eventId)) return false;
    this.processed.add(eventId);
    return true;
  }

  async isProcessed(eventId: string): Promise<boolean> {
    this.guard();
    return this.processed.has(eventId);
  }

  async publish(message: LiveMessage): Promise<void> {
    this.guard();
    this.published.push(message);
    for (const handler of this.handlers) handler(structuredClone(message));
  }

  async subscribe(handler: (message: LiveMessage) => void): Promise<void> {
    this.handlers.push(handler);
  }

  async ping(): Promise<void> {
    this.guard();
  }

  async close(): Promise<void> {
    this.handlers = [];
  }
}
