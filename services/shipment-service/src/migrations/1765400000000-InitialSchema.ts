import { INBOX_TABLE_SQL, OUTBOX_TABLE_SQL } from '@kargo/platform';
import type { MigrationInterface, QueryRunner } from 'typeorm';

// İlk şema: gönderiler tablosu (durum geçmişi jsonb olarak satırın içinde tutulur).
export class InitialSchema1765400000000 implements MigrationInterface {
  name = 'InitialSchema1765400000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE shipments (
        id                     uuid PRIMARY KEY,
        tracking_number        varchar(14) NOT NULL UNIQUE,
        customer_id            uuid NOT NULL,
        status                 varchar(24) NOT NULL,
        sender                 jsonb NOT NULL,
        recipient              jsonb NOT NULL,
        origin_city            varchar(32) NOT NULL,
        destination_city       varchar(32) NOT NULL,
        weight_kg              real NOT NULL,
        length_cm              int  NOT NULL,
        width_cm               int  NOT NULL,
        height_cm              int  NOT NULL,
        desi                   real NOT NULL,
        quote_id               uuid NOT NULL UNIQUE,
        net_kurus              int  NOT NULL,
        vat_kurus              int  NOT NULL,
        total_kurus            int  NOT NULL,
        payment_attempts_used  int  NOT NULL DEFAULT 0,
        payment_deadline       timestamptz NOT NULL,
        drop_off_deadline      timestamptz,
        cancel_reason          varchar(32),
        status_history         jsonb NOT NULL,
        created_at             timestamptz NOT NULL DEFAULT now(),
        updated_at             timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query('CREATE INDEX idx_shipments_customer ON shipments (customer_id, created_at)');
    await queryRunner.query('CREATE INDEX idx_shipments_status ON shipments (status)');
    await queryRunner.query(OUTBOX_TABLE_SQL);
    await queryRunner.query(INBOX_TABLE_SQL);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['inbox', 'outbox', 'shipments']) {
      await queryRunner.query(`DROP TABLE IF EXISTS ${table}`);
    }
  }
}
