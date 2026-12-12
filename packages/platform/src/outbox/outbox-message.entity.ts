import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';
import type { EventEnvelope } from '../events/envelope';

/**
 * Transactional Outbox tablosu (rapor 6.5).
 * Durum değişikliğiyle aynı veritabanı işleminde yazılır; sent_at boş kalan kayıtlar
 * OutboxPublisher tarafından sırayla Kafka'ya aktarılır.
 */
@Entity({ name: 'outbox' })
@Index('idx_outbox_unsent', ['createdAt'], { where: 'sent_at IS NULL' })
export class OutboxMessage {
  /** Olayın eventId değeri; aynı olay iki kez yazılamaz. */
  @PrimaryColumn('uuid')
  id: string;

  @Column({ name: 'aggregate_id', type: 'varchar', length: 64 })
  aggregateId: string;

  @Column({ type: 'varchar', length: 64 })
  topic: string;

  @Column({ name: 'event_type', type: 'varchar', length: 64 })
  eventType: string;

  @Column({ type: 'jsonb' })
  envelope: EventEnvelope;

  /** Olayı üreten isteğin W3C traceparent değeri; Kafka başlığına taşınır. */
  @Column({ type: 'varchar', length: 128, nullable: true })
  traceparent: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'sent_at', type: 'timestamptz', nullable: true })
  sentAt: Date | null;
}
