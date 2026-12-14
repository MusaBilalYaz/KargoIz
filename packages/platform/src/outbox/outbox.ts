import type { Message, Producer, TopicMessages } from 'kafkajs';
import type { DataSource, EntityManager } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import type { EventEnvelope } from '../events/envelope';
import { topicFor } from '../events/catalog';
import { outboxFailures, outboxPublished } from '../observability/metrics';
import { currentTraceparent } from '../observability/trace';
import { OutboxMessage } from './outbox-message.entity';

/**
 * Olayları, çağıranın açtığı veritabanı işlemi içinde outbox tablosuna yazar. İz bağlamı (traceparent) verilmezse
 * etkin isteğinki kullanılır; olay, Kafka başlığıyla taşınarak tüketicide aynı izin devamı olur.
 *
 * İşlem geri alınırsa olaylar da yazılmamış olur; böylece "veri kaydedildi ama olay
 * yayınlanmadı" ya da tersi durum oluşmaz.
 */
export async function appendToOutbox(
  manager: EntityManager,
  events: EventEnvelope<unknown>[],
  traceparent: string | null = currentTraceparent(),
): Promise<void> {
  if (events.length === 0) return;
  // PostgreSQL'de now() işlem boyunca sabittir; aynı işlemdeki olayların sırası bozulmasın diye
  // her olaya bir milisaniye fark verilir (yayıncı created_at sırasıyla okur).
  const base = Date.now();
  const rows = events.map((event, index) =>
    manager.create(OutboxMessage, {
      createdAt: new Date(base + index),
      id: event.eventId,
      aggregateId: event.aggregateId,
      topic: topicFor(event.eventType),
      eventType: event.eventType,
      envelope: event as EventEnvelope,
      traceparent,
      sentAt: null,
    }),
  );
  // jsonb alanı TypeORM'un derin kısmi tip denetimine takıldığı için açık tip dönüşümü yapılır.
  await manager.insert(OutboxMessage, rows as unknown as QueryDeepPartialEntity<OutboxMessage>[]);
}

/** Outbox kayıtlarını, sıralarını koruyarak konu başına Kafka mesaj gruplarına çevirir. */
export function toTopicMessages(rows: OutboxMessage[]): TopicMessages[] {
  const byTopic = new Map<string, Message[]>();
  for (const row of rows) {
    const headers: Record<string, string> = { eventType: row.eventType };
    if (row.traceparent) headers.traceparent = row.traceparent;
    const messages = byTopic.get(row.topic) ?? [];
    messages.push({
      key: row.aggregateId,
      value: JSON.stringify(row.envelope),
      headers,
    });
    byTopic.set(row.topic, messages);
  }
  return [...byTopic.entries()].map(([topic, messages]) => ({ topic, messages }));
}

export interface OutboxPublisherOptions {
  intervalMs?: number;
  batchSize?: number;
  onError?: (error: unknown) => void;
}

/**
 * Outbox tablosunu düzenli aralıklarla okuyup Kafka'ya aktaran arka plan görevi.
 * FOR UPDATE SKIP LOCKED sayesinde servis birden fazla kopyayla çalışsa da aynı kayıt
 * iki kopya tarafından aynı anda yayınlanmaz. Kafka'ya yazım başarısız olursa işlem
 * geri alınır ve kayıtlar bir sonraki turda yeniden denenir (en az bir kez teslim).
 */
export class OutboxPublisher {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private stopped = true;
  private readonly intervalMs: number;
  private readonly batchSize: number;

  constructor(
    private readonly dataSource: DataSource,
    private readonly producer: Pick<Producer, 'sendBatch'>,
    private readonly options: OutboxPublisherOptions = {},
  ) {
    this.intervalMs = options.intervalMs ?? 500;
    this.batchSize = options.batchSize ?? 100;
  }

  start(): void {
    this.stopped = false;
    this.schedule();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  /** Bir tur çalıştırır ve yayınlanan kayıt sayısını döner. */
  async publishPending(): Promise<number> {
    return this.dataSource.transaction(async (manager) => {
      const rows = await manager
        .getRepository(OutboxMessage)
        .createQueryBuilder('o')
        .where('o.sent_at IS NULL')
        .orderBy('o.created_at', 'ASC')
        .limit(this.batchSize)
        .setLock('pessimistic_write')
        .setOnLocked('skip_locked')
        .getMany();
      if (rows.length === 0) return 0;

      await this.producer.sendBatch({ topicMessages: toTopicMessages(rows), acks: -1 });
      await manager.update(
        OutboxMessage,
        rows.map((row) => row.id),
        { sentAt: new Date() },
      );
      outboxPublished.inc(rows.length);
      return rows.length;
    });
  }

  private schedule(): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.tick(), this.intervalMs);
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      // Dolu bir sayfa yayınlandıysa beklemeden devam et; birikmiş kuyruk hızla boşalır.
      while (!this.stopped && (await this.publishPending()) === this.batchSize) {
        /* devam */
      }
    } catch (error) {
      outboxFailures.inc();
      this.options.onError?.(error);
    } finally {
      this.running = false;
      this.schedule();
    }
  }
}
