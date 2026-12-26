import { AppError } from '@kargo/platform';
import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { Branch } from './entities';
import { FailureReason, ReturnReason } from './labels';

/** Şube ve Kurye servisinin koliyi izlediği durumlar; adlar Gönderi servisindekilerle aynıdır (rapor 3.3). */
export type ParcelStatus =
  | 'CREATED'
  | 'ACCEPTED_AT_BRANCH'
  | 'IN_TRANSIT'
  | 'AT_HUB'
  | 'AT_DESTINATION_BRANCH'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERY_FAILED'
  | 'RETURNING'
  | 'DELIVERED'
  | 'RETURNED_TO_SENDER'
  | 'CANCELLED';

export const PARCEL_STATUS_LABELS: Record<ParcelStatus, string> = {
  CREATED: 'Şubeye bekleniyor',
  ACCEPTED_AT_BRANCH: 'Şubede kabul edildi',
  IN_TRANSIT: 'Transferde',
  AT_HUB: 'Transfer merkezinde',
  AT_DESTINATION_BRANCH: 'Varış şubesinde',
  OUT_FOR_DELIVERY: 'Dağıtımda',
  DELIVERY_FAILED: 'Teslim edilemedi, şubede bekliyor',
  RETURNING: 'İade sürecinde',
  DELIVERED: 'Teslim edildi',
  RETURNED_TO_SENDER: 'Göndericiye iade edildi',
  CANCELLED: 'İptal edildi',
};

/** Gönderici veya alıcı bilgisi; ShipmentCreated olayından kopyalanır (rapor 4.5). */
export interface Party {
  name: string;
  phone: string;
  email?: string;
  city: string;
  district: string;
  addressLine: string;
}

export interface Measurements {
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
}

const round2 = (value: number): number => Math.round(value * 100) / 100;

/** Hacimsel ağırlık (desi) = en × boy × yükseklik / 3000 (FR-10). */
export const desiOf = ({ lengthCm, widthCm, heightCm }: Measurements): number =>
  round2((lengthCm * widthCm * heightCm) / 3000);

export const chargeableWeightOf = (measurements: Measurements): number =>
  Math.max(round2(measurements.weightKg), desiOf(measurements));

export type Leg = 'FORWARD' | 'RETURN';

const wrongState = (parcel: Parcel, action: string): AppError =>
  AppError.conflict(
    'INVALID_PARCEL_STATE',
    `"${PARCEL_STATUS_LABELS[parcel.status]}" durumundaki paket için bu işlem yapılamaz (${action})`,
    { status: parcel.status },
  );

/**
 * Koli kümesi (aggregate): paketin fiziksel konumunu ve yolculuğunu yönetir. Geçiş kuralları altyapıdan
 * bağımsızdır, veritabanı olmadan birim testiyle sınanabilir. Durumun resmi sahibi Gönderi servisidir;
 * bu sınıf yalnızca fiziksel hareketlerin geçerli sırada yapıldığını garanti eder.
 */
@Entity({ name: 'parcels' })
export class Parcel {
  @PrimaryColumn({ name: 'shipment_id', type: 'uuid' })
  shipmentId: string;

  @Column({ name: 'tracking_number', type: 'varchar', length: 14, unique: true })
  trackingNumber: string;

  @Column({ name: 'customer_id', type: 'uuid' })
  customerId: string;

  @Column({ type: 'jsonb' })
  sender: Party;

  @Column({ type: 'jsonb' })
  recipient: Party;

  @Column({ name: 'origin_city', type: 'varchar', length: 32 })
  originCity: string;

  @Column({ name: 'destination_city', type: 'varchar', length: 32 })
  destinationCity: string;

  @Column({ name: 'declared_weight_kg', type: 'real' })
  declaredWeightKg: number;

  @Column({ name: 'declared_length_cm', type: 'int' })
  declaredLengthCm: number;

  @Column({ name: 'declared_width_cm', type: 'int' })
  declaredWidthCm: number;

  @Column({ name: 'declared_height_cm', type: 'int' })
  declaredHeightCm: number;

  @Column({ name: 'declared_desi', type: 'real' })
  declaredDesi: number;

  @Column({ name: 'total_kurus', type: 'int' })
  totalKurus: number;

  @Column({ type: 'varchar', length: 24 })
  status: ParcelStatus;

  /** Paketin şu an bulunduğu şube veya merkez; yolda ya da kuryedeyken null. */
  @Column({ name: 'current_branch_id', type: 'uuid', nullable: true })
  currentBranchId: string | null;

  @Column({ name: 'origin_branch_id', type: 'uuid', nullable: true })
  originBranchId: string | null;

  @Column({ name: 'measured_weight_kg', type: 'real', nullable: true })
  measuredWeightKg: number | null;

  @Column({ name: 'measured_length_cm', type: 'int', nullable: true })
  measuredLengthCm: number | null;

  @Column({ name: 'measured_width_cm', type: 'int', nullable: true })
  measuredWidthCm: number | null;

  @Column({ name: 'measured_height_cm', type: 'int', nullable: true })
  measuredHeightCm: number | null;

  @Column({ name: 'measured_desi', type: 'real', nullable: true })
  measuredDesi: number | null;

  @Column({ name: 'delivery_attempts', type: 'int', default: 0 })
  deliveryAttempts: number;

  /** Teslim edilemeyen paketin şubede beklemeye başladığı an (3 günlük bekleme süresi için). */
  @Column({ name: 'held_since', type: 'timestamptz', nullable: true })
  heldSince: Date | null;

  @Column({ name: 'accepted_at', type: 'timestamptz', nullable: true })
  acceptedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  /** Şube kabulü: tartım ve ölçüm kaydedilir (FR-16). */
  accept(branch: Branch, measured: Measurements, at: Date = new Date()): void {
    if (this.status !== 'CREATED') {
      throw this.status === 'CANCELLED'
        ? AppError.conflict('PARCEL_CANCELLED', 'Bu gönderi iptal edilmiş; paket kabul edilemez')
        : wrongState(this, 'kabul');
    }
    this.measuredWeightKg = measured.weightKg;
    this.measuredLengthCm = measured.lengthCm;
    this.measuredWidthCm = measured.widthCm;
    this.measuredHeightCm = measured.heightCm;
    this.measuredDesi = desiOf(measured);
    this.originBranchId = branch.id;
    this.currentBranchId = branch.id;
    this.acceptedAt = at;
    this.status = 'ACCEPTED_AT_BRANCH';
  }

  /** Bulunduğu şubeden çıkış: transfer merkezine veya varış şubesine doğru yola çıkar. */
  depart(branchId: string): Leg {
    const departable: ParcelStatus[] = ['ACCEPTED_AT_BRANCH', 'AT_HUB', 'RETURNING'];
    if (!departable.includes(this.status)) throw wrongState(this, 'transfer çıkışı');
    if (this.currentBranchId !== branchId) {
      throw AppError.conflict('NOT_AT_THIS_BRANCH', 'Paket bu şubede değil; çıkış kaydı yalnızca bulunduğu şubede girilebilir');
    }
    this.currentBranchId = null;
    if (this.status === 'RETURNING') return 'RETURN';
    this.status = 'IN_TRANSIT';
    return 'FORWARD';
  }

  /**
   * Yoldaki paketin bu konuma varış kaydı yapılabilir mi? Transfer merkezleri her yoldaki paketi kabul eder;
   * şubeler yalnızca paketin gittiği şehirde (iade yolculuğunda gönderici şehrinde) kabul eder.
   * Hem varış kaydında hem de arayüze dönen işlem listesinde aynı kural kullanılır.
   */
  isHeadedTo(branch: Branch): boolean {
    if (branch.type === 'HUB') return true;
    return branch.city === (this.status === 'RETURNING' ? this.originCity : this.destinationCity);
  }

  /**
   * Varış kaydı: transfer merkezinde AT_HUB, doğru şehirdeki şubede AT_DESTINATION_BRANCH olur.
   * İade yolculuğunda durum RETURNING kalır; paket gönderici şehrindeki şubeye döner.
   */
  arrive(branch: Branch): Leg {
    const inTransit = this.currentBranchId === null && (this.status === 'IN_TRANSIT' || this.status === 'RETURNING');
    if (!inTransit) throw wrongState(this, 'varış');
    const leg: Leg = this.status === 'RETURNING' ? 'RETURN' : 'FORWARD';
    if (!this.isHeadedTo(branch)) {
      const expectedCity = leg === 'FORWARD' ? this.destinationCity : this.originCity;
      throw AppError.conflict('WRONG_BRANCH', `Paket ${expectedCity} şubesine gidiyor; bu şube ${branch.city} şehrinde`, {
        expectedCity,
      });
    }
    this.currentBranchId = branch.id;
    if (leg === 'FORWARD') this.status = branch.type === 'HUB' ? 'AT_HUB' : 'AT_DESTINATION_BRANCH';
    return leg;
  }

  /** Kuryeye atanabilir mi: varış şubesinde bekliyor ya da teslim edilemedi ve hakkı var. */
  assertAssignable(branchId: string, maxAttempts: number): void {
    if (this.status !== 'AT_DESTINATION_BRANCH' && this.status !== 'DELIVERY_FAILED') throw wrongState(this, 'kurye ataması');
    if (this.currentBranchId !== branchId) {
      throw AppError.conflict('NOT_AT_THIS_BRANCH', 'Paket bu şubede değil');
    }
    if (this.deliveryAttempts >= maxAttempts) {
      throw AppError.conflict('NO_ATTEMPTS_LEFT', 'Bu paket için teslimat deneme hakkı doldu');
    }
  }

  startDelivery(): void {
    if (this.status !== 'AT_DESTINATION_BRANCH' && this.status !== 'DELIVERY_FAILED') throw wrongState(this, 'dağıtıma çıkış');
    this.status = 'OUT_FOR_DELIVERY';
    this.currentBranchId = null;
    this.heldSince = null;
  }

  deliver(): void {
    if (this.status !== 'OUT_FOR_DELIVERY') throw wrongState(this, 'adreste teslim');
    this.status = 'DELIVERED';
  }

  /** Teslim edilemedi: paket şubeye geri alınır. İade gerekiyorsa sebebini döner (FR-21, FR-22). */
  failDelivery(branchId: string, reason: FailureReason, maxAttempts: number, at: Date = new Date()): ReturnReason | null {
    if (this.status !== 'OUT_FOR_DELIVERY') throw wrongState(this, 'teslim edilemedi kaydı');
    this.status = 'DELIVERY_FAILED';
    this.currentBranchId = branchId;
    this.deliveryAttempts += 1;
    this.heldSince = at;
    if (reason === 'REFUSED') return 'RECIPIENT_REFUSED';
    return this.deliveryAttempts >= maxAttempts ? 'MAX_ATTEMPTS_REACHED' : null;
  }

  initiateReturn(): void {
    if (this.status !== 'DELIVERY_FAILED') throw wrongState(this, 'iade başlatma');
    this.status = 'RETURNING';
    this.heldSince = null;
  }

  /** Şubede teslim: alıcıya (UC-07) ya da iade edilen paketin göndericiye verilmesi. */
  handover(branch: Branch): 'RECIPIENT' | 'SENDER' {
    const deliverable: ParcelStatus[] = ['AT_DESTINATION_BRANCH', 'DELIVERY_FAILED', 'RETURNING'];
    if (!deliverable.includes(this.status)) throw wrongState(this, 'şubeden teslim');
    if (this.currentBranchId !== branch.id) {
      throw AppError.conflict('NOT_AT_THIS_BRANCH', 'Paket bu şubede değil');
    }
    if (this.status === 'RETURNING') {
      if (branch.type !== 'BRANCH' || branch.city !== this.originCity) {
        throw AppError.conflict('WRONG_BRANCH', `İade paketi ${this.originCity} şehrindeki bir şubede göndericiye verilebilir`);
      }
      this.status = 'RETURNED_TO_SENDER';
      this.currentBranchId = null;
      return 'SENDER';
    }
    this.status = 'DELIVERED';
    this.currentBranchId = null;
    this.heldSince = null;
    return 'RECIPIENT';
  }

  /** İptal yalnızca paket şubede kabul edilmeden önce mümkündür. */
  cancel(): boolean {
    if (this.status !== 'CREATED') return false;
    this.status = 'CANCELLED';
    return true;
  }
}
