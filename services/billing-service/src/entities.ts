import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { TariffDefinition } from './pricing/pricing';
import type { Zone } from './pricing/provinces';

/** Tarifeler sürümlüdür; güncelleme yeni sürüm açar, verilmiş teklifler değişmez (FR-14). */
@Entity({ name: 'tariffs' })
export class Tariff {
  @PrimaryColumn('int')
  version: number;

  @Column({ type: 'jsonb' })
  definition: TariffDefinition;

  @Column({ name: 'created_by', type: 'varchar', length: 64 })
  createdBy: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

/** 15 dakika geçerli ücret teklifi; gönderi oluşturulurken tutar buradan sabitlenir. */
@Entity({ name: 'quotes' })
export class Quote {
  @PrimaryColumn('uuid')
  id: string;

  @Column({ name: 'origin_city', type: 'varchar', length: 32 })
  originCity: string;

  @Column({ name: 'destination_city', type: 'varchar', length: 32 })
  destinationCity: string;

  @Column({ type: 'varchar', length: 16 })
  zone: Zone;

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

  @Column({ name: 'chargeable_weight', type: 'real' })
  chargeableWeight: number;

  @Column({ name: 'net_kurus', type: 'int' })
  netKurus: number;

  @Column({ name: 'vat_kurus', type: 'int' })
  vatKurus: number;

  @Column({ name: 'total_kurus', type: 'int' })
  totalKurus: number;

  @Column({ name: 'tariff_version', type: 'int' })
  tariffVersion: number;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt: Date;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

export type PaymentStatus = 'PENDING' | 'PROCESSING' | 'PAID' | 'FAILED' | 'CANCELLED' | 'REFUNDED';

/** Bir gönderinin ödemesi. ShipmentRequested olayıyla PENDING olarak açılır. */
@Entity({ name: 'payments' })
export class Payment {
  @PrimaryColumn('uuid')
  id: string;

  @Column({ name: 'shipment_id', type: 'uuid', unique: true })
  shipmentId: string;

  @Column({ name: 'customer_id', type: 'uuid' })
  customerId: string;

  /** Ücretin sabitlendiği teklif; fark ücreti aynı tarife sürümüyle hesaplanır. */
  @Column({ name: 'quote_id', type: 'uuid', nullable: true })
  quoteId: string | null;

  @Column({ name: 'amount_kurus', type: 'int' })
  amountKurus: number;

  @Column({ type: 'varchar', length: 16 })
  status: PaymentStatus;

  @Column({ name: 'attempts_used', type: 'int', default: 0 })
  attemptsUsed: number;

  @Column({ name: 'max_attempts', type: 'int' })
  maxAttempts: number;

  @Column({ type: 'timestamptz' })
  deadline: Date;

  @Column({ name: 'card_last4', type: 'varchar', length: 4, nullable: true })
  cardLast4: string | null;

  @Column({ name: 'provider_charge_id', type: 'varchar', length: 64, nullable: true })
  providerChargeId: string | null;

  @Column({ name: 'paid_at', type: 'timestamptz', nullable: true })
  paidAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}

export type AttemptStatus = 'PENDING' | 'SUCCEEDED' | 'DECLINED' | 'UNKNOWN';

/** Her kart denemesi; idempotency anahtarı benzersizdir, aynı istek ikinci kez tahsil edilmez. */
@Entity({ name: 'payment_attempts' })
export class PaymentAttempt {
  @PrimaryColumn('uuid')
  id: string;

  @Column({ name: 'payment_id', type: 'uuid' })
  paymentId: string;

  @Column({ name: 'idempotency_key', type: 'varchar', length: 64, unique: true })
  idempotencyKey: string;

  @Column({ type: 'varchar', length: 16 })
  status: AttemptStatus;

  @Column({ name: 'card_last4', type: 'varchar', length: 4 })
  cardLast4: string;

  @Column({ name: 'decline_code', type: 'varchar', length: 32, nullable: true })
  declineCode: string | null;

  @Column({ name: 'decline_message', type: 'varchar', length: 200, nullable: true })
  declineMessage: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

@Entity({ name: 'refunds' })
export class Refund {
  @PrimaryColumn('uuid')
  id: string;

  @Column({ name: 'payment_id', type: 'uuid', unique: true })
  paymentId: string;

  @Column({ name: 'amount_kurus', type: 'int' })
  amountKurus: number;

  @Column({ name: 'provider_refund_id', type: 'varchar', length: 64 })
  providerRefundId: string;

  @Column({ type: 'varchar', length: 64 })
  reason: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

/** Şubede ölçüm sonrası tahsil edilen fark ücreti (simülasyon: şubede tahsil edildi kabul edilir). */
@Entity({ name: 'additional_charges' })
export class AdditionalCharge {
  @PrimaryColumn('uuid')
  id: string;

  @Column({ name: 'shipment_id', type: 'uuid', unique: true })
  shipmentId: string;

  @Column({ name: 'payment_id', type: 'uuid' })
  paymentId: string;

  @Column({ name: 'quote_id', type: 'uuid' })
  quoteId: string;

  @Column({ name: 'tariff_version', type: 'int' })
  tariffVersion: number;

  @Column({ name: 'declared_chargeable', type: 'real' })
  declaredChargeable: number;

  @Column({ name: 'measured_chargeable', type: 'real' })
  measuredChargeable: number;

  @Column({ name: 'previous_kurus', type: 'int' })
  previousKurus: number;

  @Column({ name: 'new_total_kurus', type: 'int' })
  newTotalKurus: number;

  @Column({ name: 'amount_kurus', type: 'int' })
  amountKurus: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
