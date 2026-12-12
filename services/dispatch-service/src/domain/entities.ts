import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

export type BranchType = 'BRANCH' | 'HUB';

/** Şube (paketin kabul edildiği ve teslim alındığı nokta) veya transfer merkezi. */
@Entity({ name: 'branches' })
export class Branch {
  @PrimaryColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 16, unique: true })
  code: string;

  @Column({ type: 'varchar', length: 80 })
  name: string;

  @Column({ type: 'varchar', length: 8 })
  type: BranchType;

  @Column({ type: 'varchar', length: 32 })
  city: string;

  @Column({ type: 'varchar', length: 200 })
  address: string;

  @Column({ type: 'boolean', default: true })
  active: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

/** Kimlik servisindeki bir kullanıcıyı şubeye bağlayan şube personeli kaydı. */
@Entity({ name: 'staff_members' })
export class StaffMember {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId: string;

  @Column({ name: 'full_name', type: 'varchar', length: 120 })
  fullName: string;

  @Column({ name: 'branch_id', type: 'uuid' })
  branchId: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

@Entity({ name: 'couriers' })
export class Courier {
  @PrimaryColumn('uuid')
  id: string;

  @Column({ name: 'user_id', type: 'uuid', unique: true })
  userId: string;

  @Column({ name: 'full_name', type: 'varchar', length: 120 })
  fullName: string;

  @Column({ name: 'branch_id', type: 'uuid' })
  branchId: string;

  /** Aracın taşıyabileceği toplam desi; atamada aşılamaz. */
  @Column({ name: 'capacity_desi', type: 'int', default: 150 })
  capacityDesi: number;

  @Column({ type: 'boolean', default: true })
  active: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

export type TaskStatus = 'ASSIGNED' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'FAILED' | 'CANCELLED';

/** Bir koliyi bir kuryeye bağlayan teslimat görevi; her deneme ayrı görevdir. */
@Entity({ name: 'delivery_tasks' })
export class DeliveryTask {
  @PrimaryColumn('uuid')
  id: string;

  @Column({ name: 'shipment_id', type: 'uuid' })
  shipmentId: string;

  @Column({ name: 'courier_id', type: 'uuid' })
  courierId: string;

  @Column({ name: 'branch_id', type: 'uuid' })
  branchId: string;

  @Column({ type: 'varchar', length: 16 })
  status: TaskStatus;

  @Column({ name: 'attempt_number', type: 'int' })
  attemptNumber: number;

  @Column({ name: 'assigned_at', type: 'timestamptz' })
  assignedAt: Date;

  @Column({ name: 'started_at', type: 'timestamptz', nullable: true })
  startedAt: Date | null;

  @Column({ name: 'finished_at', type: 'timestamptz', nullable: true })
  finishedAt: Date | null;

  @Column({ name: 'received_by', type: 'varchar', length: 120, nullable: true })
  receivedBy: string | null;

  @Column({ type: 'varchar', length: 16, nullable: true })
  relationship: string | null;

  @Column({ name: 'failure_reason', type: 'varchar', length: 24, nullable: true })
  failureReason: string | null;

  /** Optimize edilmiş teslim sırası (1'den başlar); optimizasyon yapılmadıysa null. */
  @Column({ name: 'route_sequence', type: 'int', nullable: true })
  routeSequence: number | null;
}

export type MovementType =
  | 'ACCEPTED'
  | 'DEPARTED'
  | 'ARRIVED'
  | 'ASSIGNED'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'DELIVERY_FAILED'
  | 'RETURN_INITIATED'
  | 'RETURNED_TO_SENDER'
  | 'CANCELLED';

/** Koli üzerindeki her fiziksel hareketin denetim kaydı (kim, nerede, ne zaman). */
@Entity({ name: 'movements' })
export class Movement {
  @PrimaryColumn('uuid')
  id: string;

  @Column({ name: 'shipment_id', type: 'uuid' })
  shipmentId: string;

  @Column({ type: 'varchar', length: 24 })
  type: MovementType;

  @Column({ name: 'branch_id', type: 'uuid', nullable: true })
  branchId: string | null;

  @Column({ name: 'actor_user_id', type: 'uuid', nullable: true })
  actorUserId: string | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  note: string | null;

  @CreateDateColumn({ name: 'occurred_at', type: 'timestamptz' })
  occurredAt: Date;
}
