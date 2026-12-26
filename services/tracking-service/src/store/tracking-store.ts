import { MongoClient, MongoServerError } from 'mongodb';
import type { Collection } from 'mongodb';
import type { TrackingRecord } from '../domain/record';

export const TRACKING_STORE = Symbol('TRACKING_STORE');

/** Eşzamanlı yazma çakışması: kayıt, okunduktan sonra başka bir tüketici tarafından güncellendi. */
export class VersionConflictError extends Error {
  constructor() {
    super('Takip kaydı eşzamanlı olarak değiştirildi');
  }
}

/**
 * Depolama sözleşmesi. Tek düğümlü MongoDB çok belgeli işlem sunmadığı için tutarlılık, belge başına
 * iyimser sürüm denetimiyle ve olay kimliğinin belge içinde tutulmasıyla (idempotency) sağlanır.
 */
export interface TrackingStore {
  find(trackingNumber: string): Promise<TrackingRecord | null>;
  /** expectedVersion 0 ise yeni belge eklenir; değilse yalnızca sürüm eşleşirse güncellenir. */
  save(record: TrackingRecord, expectedVersion: number): Promise<void>;
  ping(): Promise<void>;
  close(): Promise<void>;
}

const DUPLICATE_KEY = 11000;

export class MongoTrackingStore implements TrackingStore {
  private readonly client: MongoClient;
  private collection!: Collection<TrackingRecord>;

  constructor(url: string) {
    this.client = new MongoClient(url, { serverSelectionTimeoutMS: 5000 });
  }

  async connect(): Promise<void> {
    await this.client.connect();
    this.collection = this.client.db().collection<TrackingRecord>('tracking_records');
    await this.collection.createIndex({ shipmentId: 1 }, { unique: true });
  }

  find(trackingNumber: string): Promise<TrackingRecord | null> {
    return this.collection.findOne({ _id: trackingNumber });
  }

  // İyimser kilit: ilk kayıt insert ile yazılır, aynı numaralı ikinci insert çakışma sayılır.
  // Sonraki güncellemeler yalnızca beklenen sürümdeyse yapılır; çakışmada tracking.service olayı yeniden işler.
  async save(record: TrackingRecord, expectedVersion: number): Promise<void> {
    const next = { ...record, version: expectedVersion + 1 };
    if (expectedVersion === 0) {
      try {
        await this.collection.insertOne(next);
      } catch (error) {
        if (error instanceof MongoServerError && error.code === DUPLICATE_KEY) throw new VersionConflictError();
        throw error;
      }
      return;
    }
    const { _id, ...fields } = next;
    const result = await this.collection.replaceOne({ _id, version: expectedVersion }, fields);
    if (result.matchedCount === 0) throw new VersionConflictError();
  }

  async ping(): Promise<void> {
    await this.client.db().command({ ping: 1 });
  }

  close(): Promise<void> {
    return this.client.close();
  }
}

/** Testler için bellek içi karşılık; Mongo ile aynı sürüm denetimini uygular. */
export class InMemoryTrackingStore implements TrackingStore {
  readonly records = new Map<string, TrackingRecord>();

  async find(trackingNumber: string): Promise<TrackingRecord | null> {
    const record = this.records.get(trackingNumber);
    return record ? structuredClone(record) : null;
  }

  async save(record: TrackingRecord, expectedVersion: number): Promise<void> {
    const existing = this.records.get(record._id);
    if ((existing?.version ?? 0) !== expectedVersion) throw new VersionConflictError();
    this.records.set(record._id, { ...structuredClone(record), version: expectedVersion + 1 });
  }

  async ping(): Promise<void> {}

  async close(): Promise<void> {}
}
