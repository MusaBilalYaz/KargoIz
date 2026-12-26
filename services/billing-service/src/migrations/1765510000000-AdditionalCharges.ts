import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Şubede ölçüm beyandan yüksek çıkarsa tahsil edilen fark ücreti (FR-17) ve ödemenin hangi tekliften geldiği. */
// Şubede ölçüm farkından doğan ücretler ayrı tabloda tutulur; ödemeye de hangi teklifle açıldığı bilgisi eklenir.
export class AdditionalCharges1765510000000 implements MigrationInterface {
  name = 'AdditionalCharges1765510000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE payments ADD COLUMN quote_id uuid');
    await queryRunner.query(`
      CREATE TABLE additional_charges (
        id                  uuid PRIMARY KEY,
        shipment_id         uuid NOT NULL UNIQUE,
        payment_id          uuid NOT NULL REFERENCES payments (id),
        quote_id            uuid NOT NULL,
        tariff_version      int  NOT NULL,
        declared_chargeable real NOT NULL,
        measured_chargeable real NOT NULL,
        previous_kurus      int  NOT NULL,
        new_total_kurus     int  NOT NULL,
        amount_kurus        int  NOT NULL,
        created_at          timestamptz NOT NULL DEFAULT now()
      )`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS additional_charges');
    await queryRunner.query('ALTER TABLE payments DROP COLUMN IF EXISTS quote_id');
  }
}
