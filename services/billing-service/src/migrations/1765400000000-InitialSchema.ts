import { INBOX_TABLE_SQL, OUTBOX_TABLE_SQL } from '@kargo/platform';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import { DEFAULT_TARIFF } from '../pricing/pricing';

// İlk şema: tarife (sürümlü), ücret teklifi, ödeme, ödeme denemesi ve iade tabloları.
// Outbox ve inbox tabloları ortak paketten gelir; olay yayını ve tekrarlı olayın elenmesi bunlara dayanır.
export class InitialSchema1765400000000 implements MigrationInterface {
  name = 'InitialSchema1765400000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE tariffs (
        version     int PRIMARY KEY,
        definition  jsonb NOT NULL,
        created_by  varchar(64) NOT NULL,
        created_at  timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(
      'INSERT INTO tariffs (version, definition, created_by) VALUES ($1, $2, $3)',
      [1, JSON.stringify(DEFAULT_TARIFF), 'system'],
    );
    await queryRunner.query(`
      CREATE TABLE quotes (
        id                 uuid PRIMARY KEY,
        origin_city        varchar(32) NOT NULL,
        destination_city   varchar(32) NOT NULL,
        zone               varchar(16) NOT NULL,
        weight_kg          real NOT NULL,
        length_cm          int  NOT NULL,
        width_cm           int  NOT NULL,
        height_cm          int  NOT NULL,
        desi               real NOT NULL,
        chargeable_weight  real NOT NULL,
        net_kurus          int  NOT NULL,
        vat_kurus          int  NOT NULL,
        total_kurus        int  NOT NULL,
        tariff_version     int  NOT NULL REFERENCES tariffs (version),
        expires_at         timestamptz NOT NULL,
        created_at         timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(`
      CREATE TABLE payments (
        id                  uuid PRIMARY KEY,
        shipment_id         uuid NOT NULL UNIQUE,
        customer_id         uuid NOT NULL,
        amount_kurus        int  NOT NULL CHECK (amount_kurus > 0),
        status              varchar(16) NOT NULL,
        attempts_used       int  NOT NULL DEFAULT 0,
        max_attempts        int  NOT NULL,
        deadline            timestamptz NOT NULL,
        card_last4          varchar(4),
        provider_charge_id  varchar(64),
        paid_at             timestamptz,
        created_at          timestamptz NOT NULL DEFAULT now(),
        updated_at          timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(`
      CREATE TABLE payment_attempts (
        id               uuid PRIMARY KEY,
        payment_id       uuid NOT NULL REFERENCES payments (id),
        idempotency_key  varchar(64) NOT NULL UNIQUE,
        status           varchar(16) NOT NULL,
        card_last4       varchar(4)  NOT NULL,
        decline_code     varchar(32),
        decline_message  varchar(200),
        created_at       timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query('CREATE INDEX idx_payment_attempts_payment ON payment_attempts (payment_id)');
    await queryRunner.query(`
      CREATE TABLE refunds (
        id                  uuid PRIMARY KEY,
        payment_id          uuid NOT NULL UNIQUE REFERENCES payments (id),
        amount_kurus        int  NOT NULL,
        provider_refund_id  varchar(64) NOT NULL,
        reason              varchar(64) NOT NULL,
        created_at          timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(OUTBOX_TABLE_SQL);
    await queryRunner.query(INBOX_TABLE_SQL);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['inbox', 'outbox', 'refunds', 'payment_attempts', 'payments', 'quotes', 'tariffs']) {
      await queryRunner.query(`DROP TABLE IF EXISTS ${table}`);
    }
  }
}
