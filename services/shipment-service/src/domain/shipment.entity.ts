import { randomInt } from 'node:crypto';
import { AppError } from '@kargo/platform';
import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import { canTransition, CancelReason, ShipmentStatus, STATUS_LABELS } from './shipment-status';

/** Gönderici veya alıcı (değer nesnesi). */
export interface Party {
  name: string;
  phone: string;
  email?: string;
  city: string;
  district: string;
  addressLine: string;
}

export interface StatusChange {
  status: ShipmentStatus;
  at: string;
  note?: string;
}

/**
 * Gönderi kümesi (aggregate). Durum yalnızca transitionTo ile değişir; geçiş kuralları
 * altyapıdan bağımsız olduğu için veritabanı olmadan birim testiyle sınanabilir (rapor 6.1).
 */
@Entity({ name: 'shipments' })
export class Shipment {
  @PrimaryColumn('uuid')
  id: string;

  /** Tahmin edilemeyen takip numarası: KT + 12 rastgele rakam (FR-06). */
  @Column({ name: 'tracking_number', type: 'varchar', length: 14, unique: true })
  trackingNumber: string;

  @Column({ name: 'customer_id', type: 'uuid' })
  customerId: string;

  @Column({ type: 'varchar', length: 24 })
  status: ShipmentStatus;

  @Column({ type: 'jsonb' })
  sender: Party;

  @Column({ type: 'jsonb' })
  recipient: Party;

  @Column({ name: 'origin_city', type: 'varchar', length: 32 })
  originCity: string;

  @Column({ name: 'destination_city', type: 'varchar', length: 32 })
  destinationCity: string;

  @Column({ name: 'weight_kg', type: 'real' })
  weightKg: number;

  @Column({ name: 'length_cm', type: 'int' })
  lengthCm: number;

  @Column({ name: 'width_cm', type: 'int' })
  widthCm: number;

  @Column({ name: 'height_cm', type: 'int' })
  heightCm: number;

  @Column({ type: 'real' })
  desi: number;

  @Column({ name: 'quote_id', type: 'uuid', unique: true })
  quoteId: string;

  @Column({ name: 'net_kurus', type: 'int' })
  netKurus: number;

  @Column({ name: 'vat_kurus', type: 'int' })
  vatKurus: number;

  @Column({ name: 'total_kurus', type: 'int' })
  totalKurus: number;

  @Column({ name: 'payment_attempts_used', type: 'int', default: 0 })
  paymentAttemptsUsed: number;

  @Column({ name: 'payment_deadline', type: 'timestamptz' })
  paymentDeadline: Date;

  @Column({ name: 'drop_off_deadline', type: 'timestamptz', nullable: true })
  dropOffDeadline: Date | null;

  @Column({ name: 'cancel_reason', type: 'varchar', length: 32, nullable: true })
  cancelReason: CancelReason | null;

  @Column({ name: 'status_history', type: 'jsonb' })
  statusHistory: StatusChange[];

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  static newTrackingNumber(): string {
    let digits = '';
    for (let i = 0; i < 12; i += 1) digits += randomInt(0, 10).toString();
    return `KT${digits}`;
  }

  /** Durum makinesi: tanımsız geçişte 409 INVALID_STATE_TRANSITION fırlatır. */
  transitionTo(next: ShipmentStatus, note?: string, at: Date = new Date()): void {
    if (!canTransition(this.status, next)) {
      throw AppError.conflict(
        'INVALID_STATE_TRANSITION',
        `"${STATUS_LABELS[this.status]}" durumundaki gönderi "${STATUS_LABELS[next]}" durumuna geçemez`,
        { from: this.status, to: next },
      );
    }
    this.status = next;
    this.statusHistory = [...(this.statusHistory ?? []), { status: next, at: at.toISOString(), ...(note ? { note } : {}) }];
  }

  cancel(reason: CancelReason, note?: string): void {
    this.transitionTo('CANCELLED', note);
    this.cancelReason = reason;
  }

  /** Takip numarası ödeme alındıktan sonra paylaşılır (UC-01). */
  get isPaid(): boolean {
    return (this.statusHistory ?? []).some((change) => change.status === 'CREATED');
  }
}
