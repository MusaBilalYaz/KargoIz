import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

/** Kullanıcının iletişim bilgisi; UserRegistered olayından kopyalanır (rapor 4.5). */
@Entity({ name: 'contacts' })
export class Contact {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId: string;

  @Column({ type: 'varchar', length: 254 })
  email: string;

  @Column({ name: 'full_name', type: 'varchar', length: 120 })
  fullName: string;

  @Column({ type: 'varchar', length: 16 })
  role: string;
}

/** Bir gönderinin tarafları; ShipmentCreated olayından kopyalanır, böylece Gönderi servisine çağrı yapılmaz. */
@Entity({ name: 'shipment_contacts' })
export class ShipmentContact {
  @PrimaryColumn({ name: 'shipment_id', type: 'uuid' })
  shipmentId: string;

  @Column({ name: 'tracking_number', type: 'varchar', length: 14, nullable: true })
  trackingNumber: string | null;

  @Column({ name: 'customer_id', type: 'uuid' })
  customerId: string;

  @Column({ name: 'sender_name', type: 'varchar', length: 120 })
  senderName: string;

  @Column({ name: 'recipient_name', type: 'varchar', length: 120 })
  recipientName: string;

  @Column({ name: 'recipient_phone', type: 'varchar', length: 24 })
  recipientPhone: string;

  @Column({ name: 'origin_city', type: 'varchar', length: 32 })
  originCity: string;

  @Column({ name: 'destination_city', type: 'varchar', length: 32 })
  destinationCity: string;
}

export type Channel = 'EMAIL' | 'SMS';
export type Audience = 'USER' | 'SENDER' | 'RECIPIENT';
export type NotificationStatus = 'PENDING' | 'SENT' | 'FAILED';

/**
 * Bildirim kaydı (FR-27). Kayıt olay işlendiği anda PENDING olarak açılır; gönderim ayrı bir döngüde yapılır.
 * (event_id, kind, audience, channel) benzersizdir; aynı olay için ikinci bildirim açılamaz.
 */
@Entity({ name: 'notifications' })
export class Notification {
  @PrimaryColumn('uuid')
  id: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId: string;

  /** Şablon anahtarı, örn. SHIPMENT_CREATED. */
  @Column({ type: 'varchar', length: 40 })
  kind: string;

  @Column({ type: 'varchar', length: 12 })
  audience: Audience;

  @Column({ type: 'varchar', length: 8 })
  channel: Channel;

  @Column({ name: 'shipment_id', type: 'uuid', nullable: true })
  shipmentId: string | null;

  @Column({ name: 'customer_id', type: 'uuid', nullable: true })
  customerId: string | null;

  @Column({ name: 'tracking_number', type: 'varchar', length: 14, nullable: true })
  trackingNumber: string | null;

  /** Şablonu dolduran olay verisi; gönderim anında kullanılır. */
  @Column({ type: 'jsonb' })
  data: Record<string, unknown>;

  /** Gönderim anında çözülen alıcı (e-posta adresi veya telefon). */
  @Column({ type: 'varchar', length: 254, nullable: true })
  recipient: string | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  subject: string | null;

  @Column({ type: 'text', nullable: true })
  body: string | null;

  @Column({ type: 'varchar', length: 8, default: 'PENDING' })
  status: NotificationStatus;

  @Column({ type: 'int', default: 0 })
  attempts: number;

  @Column({ name: 'last_error', type: 'varchar', length: 300, nullable: true })
  lastError: string | null;

  @Column({ name: 'next_attempt_at', type: 'timestamptz', default: () => 'now()' })
  nextAttemptAt: Date;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'sent_at', type: 'timestamptz', nullable: true })
  sentAt: Date | null;
}
