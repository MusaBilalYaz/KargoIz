import { INBOX_TABLE_SQL, OUTBOX_TABLE_SQL } from '@kargo/platform';
import type { MigrationInterface, QueryRunner } from 'typeorm';

// İlk şema: şube/merkez, personel, kurye, paket, dağıtım görevi ve hareket kayıtları.
// İndeksler şubedeki paket listesi, bekleme süresi sorgusu ve kuryenin açık görevleri için konmuştur.
export class InitialSchema1765500000000 implements MigrationInterface {
  name = 'InitialSchema1765500000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE branches (
        id          uuid PRIMARY KEY,
        code        varchar(16)  NOT NULL UNIQUE,
        name        varchar(80)  NOT NULL,
        type        varchar(8)   NOT NULL,
        city        varchar(32)  NOT NULL,
        address     varchar(200) NOT NULL,
        active      boolean      NOT NULL DEFAULT true,
        created_at  timestamptz  NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(`
      CREATE TABLE staff_members (
        user_id     uuid PRIMARY KEY,
        full_name   varchar(120) NOT NULL,
        branch_id   uuid NOT NULL REFERENCES branches (id),
        created_at  timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(`
      CREATE TABLE couriers (
        id            uuid PRIMARY KEY,
        user_id       uuid NOT NULL UNIQUE,
        full_name     varchar(120) NOT NULL,
        branch_id     uuid NOT NULL REFERENCES branches (id),
        capacity_desi int  NOT NULL DEFAULT 150,
        active        boolean NOT NULL DEFAULT true,
        created_at    timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(`
      CREATE TABLE parcels (
        shipment_id          uuid PRIMARY KEY,
        tracking_number      varchar(14) NOT NULL UNIQUE,
        customer_id          uuid NOT NULL,
        sender               jsonb NOT NULL,
        recipient            jsonb NOT NULL,
        origin_city          varchar(32) NOT NULL,
        destination_city     varchar(32) NOT NULL,
        declared_weight_kg   real NOT NULL,
        declared_length_cm   int  NOT NULL,
        declared_width_cm    int  NOT NULL,
        declared_height_cm   int  NOT NULL,
        declared_desi        real NOT NULL,
        total_kurus          int  NOT NULL,
        status               varchar(24) NOT NULL,
        current_branch_id    uuid,
        origin_branch_id     uuid,
        measured_weight_kg   real,
        measured_length_cm   int,
        measured_width_cm    int,
        measured_height_cm   int,
        measured_desi        real,
        delivery_attempts    int NOT NULL DEFAULT 0,
        held_since           timestamptz,
        accepted_at          timestamptz,
        created_at           timestamptz NOT NULL DEFAULT now(),
        updated_at           timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query('CREATE INDEX idx_parcels_branch ON parcels (current_branch_id, status)');
    await queryRunner.query('CREATE INDEX idx_parcels_held ON parcels (status, held_since)');
    await queryRunner.query(`
      CREATE TABLE delivery_tasks (
        id              uuid PRIMARY KEY,
        shipment_id     uuid NOT NULL,
        courier_id      uuid NOT NULL REFERENCES couriers (id),
        branch_id       uuid NOT NULL,
        status          varchar(16) NOT NULL,
        attempt_number  int NOT NULL,
        assigned_at     timestamptz NOT NULL,
        started_at      timestamptz,
        finished_at     timestamptz,
        received_by     varchar(120),
        relationship    varchar(16),
        failure_reason  varchar(24)
      )`);
    await queryRunner.query('CREATE INDEX idx_tasks_courier ON delivery_tasks (courier_id, status)');
    await queryRunner.query('CREATE INDEX idx_tasks_shipment ON delivery_tasks (shipment_id)');
    await queryRunner.query(`
      CREATE TABLE movements (
        id             uuid PRIMARY KEY,
        shipment_id    uuid NOT NULL,
        type           varchar(24) NOT NULL,
        branch_id      uuid,
        actor_user_id  uuid,
        note           varchar(200),
        occurred_at    timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query('CREATE INDEX idx_movements_shipment ON movements (shipment_id, occurred_at)');
    await queryRunner.query(OUTBOX_TABLE_SQL);
    await queryRunner.query(INBOX_TABLE_SQL);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['inbox', 'outbox', 'movements', 'delivery_tasks', 'parcels', 'couriers', 'staff_members', 'branches']) {
      await queryRunner.query(`DROP TABLE IF EXISTS ${table}`);
    }
  }
}
