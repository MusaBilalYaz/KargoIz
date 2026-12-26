import { Column, Entity, PrimaryColumn } from 'typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import type { EventEnvelope } from '../events/envelope';

/**
 * İşlenmiş olayların kaydı (rapor 4.5). Kafka en az bir kez teslim ettiği için aynı olay
 * birden fazla gelebilir; inbox, olayın etkisinin yalnızca bir kez uygulanmasını sağlar.
 */
@Entity({ name: 'inbox' })
export class InboxMessage {
  @PrimaryColumn({ name: 'event_id', type: 'uuid' })
  eventId: string;

  @Column({ name: 'event_type', type: 'varchar', length: 64 })
  eventType: string;

  @Column({ name: 'processed_at', type: 'timestamptz', default: () => 'now()' })
  processedAt: Date;
}

/**
 * Olayın kimliğini inbox'a yazmayı dener. Yazılabildiyse işleyici aynı veritabanı
 * işleminde çalışır; kimlik zaten varsa olay daha önce işlenmiştir ve atlanır.
 * İşleyici hata verirse işlem geri alınır ve inbox kaydı da silinmiş olur.
 *
 * @returns olay bu çağrıda işlendiyse true, tekrar geldiği için atlandıysa false.
 */
export async function processOnce(
  dataSource: Pick<DataSource, 'transaction'>,
  event: Pick<EventEnvelope, 'eventId' | 'eventType'>,
  handler: (manager: EntityManager) => Promise<void>,
): Promise<boolean> {
  return dataSource.transaction(async (manager) => {
    const inserted: unknown[] = await manager.query(
      'INSERT INTO inbox (event_id, event_type) VALUES ($1, $2) ON CONFLICT (event_id) DO NOTHING RETURNING event_id',
      [event.eventId, event.eventType],
    );
    if (inserted.length === 0) return false;
    await handler(manager);
    return true;
  });
}
