import Redis from 'ioredis';
import type { PublicTracking } from '../domain/record';

export const TRACKING_CACHE = Symbol('TRACKING_CACHE');

/** Okuma önbelleği sözleşmesi. Önbellek bir iyileştirmedir: erişilemezse sistem yine doğru çalışır. */
export interface TrackingCache {
  get(trackingNumber: string): Promise<PublicTracking | null>;
  set(trackingNumber: string, value: PublicTracking): Promise<void>;
  invalidate(trackingNumber: string): Promise<void>;
  ping(): Promise<void>;
  close(): Promise<void>;
}

const keyOf = (trackingNumber: string): string => `tracking:${trackingNumber}`;

export class RedisTrackingCache implements TrackingCache {
  private readonly redis: Redis;

  constructor(
    options: { host: string; port: number; password?: string },
    private readonly ttlSeconds: number,
  ) {
    this.redis = new Redis({
      ...options,
      // Redis yokken istekler sonsuza dek beklemesin: hızlı hata ver, çağıran veritabanına düşsün.
      maxRetriesPerRequest: 1,
      connectTimeout: 2000,
      commandTimeout: 500,
      enableOfflineQueue: false,
      retryStrategy: (attempt) => Math.min(attempt * 200, 3000),
    });
    this.redis.on('error', () => undefined); // hatalar çağrı sonuçlarında ele alınır
  }

  async get(trackingNumber: string): Promise<PublicTracking | null> {
    const raw = await this.redis.get(keyOf(trackingNumber));
    return raw ? (JSON.parse(raw) as PublicTracking) : null;
  }

  async set(trackingNumber: string, value: PublicTracking): Promise<void> {
    await this.redis.set(keyOf(trackingNumber), JSON.stringify(value), 'EX', this.ttlSeconds);
  }

  async invalidate(trackingNumber: string): Promise<void> {
    await this.redis.del(keyOf(trackingNumber));
  }

  async ping(): Promise<void> {
    await this.redis.ping();
  }

  async close(): Promise<void> {
    this.redis.disconnect();
  }
}

/** Testler için bellek içi önbellek; çökme simülasyonu için failing bayrağı vardır. */
export class InMemoryTrackingCache implements TrackingCache {
  readonly entries = new Map<string, PublicTracking>();
  failing = false;
  hits = 0;

  private guard(): void {
    if (this.failing) throw new Error('Redis erişilemiyor');
  }

  async get(trackingNumber: string): Promise<PublicTracking | null> {
    this.guard();
    const value = this.entries.get(trackingNumber) ?? null;
    if (value) this.hits += 1;
    return value ? structuredClone(value) : null;
  }

  async set(trackingNumber: string, value: PublicTracking): Promise<void> {
    this.guard();
    this.entries.set(trackingNumber, structuredClone(value));
  }

  async invalidate(trackingNumber: string): Promise<void> {
    this.guard();
    this.entries.delete(trackingNumber);
  }

  async ping(): Promise<void> {
    this.guard();
  }

  async close(): Promise<void> {}
}
