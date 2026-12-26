import { OUTBOX_TABLE_SQL } from '@kargo/platform';
import type { MigrationInterface, QueryRunner } from 'typeorm';

// İlk şema: kullanıcılar ve yenileme belirteçleri. Belirteçler aile kimliğiyle tutulur; eski bir belirteç
// tekrar kullanılırsa tüm aile geçersiz kılınabilir.
export class InitialSchema1765400000000 implements MigrationInterface {
  name = 'InitialSchema1765400000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE users (
        id             uuid PRIMARY KEY,
        email          varchar(254) NOT NULL UNIQUE,
        password_hash  varchar(100) NOT NULL,
        full_name      varchar(120) NOT NULL,
        phone          varchar(20),
        role           varchar(16)  NOT NULL CHECK (role IN ('customer', 'staff', 'courier', 'admin')),
        created_at     timestamptz  NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(`
      CREATE TABLE refresh_tokens (
        id          uuid PRIMARY KEY,
        user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        family_id   uuid NOT NULL,
        expires_at  timestamptz NOT NULL,
        revoked_at  timestamptz,
        created_at  timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query('CREATE INDEX idx_refresh_tokens_user ON refresh_tokens (user_id)');
    await queryRunner.query('CREATE INDEX idx_refresh_tokens_family ON refresh_tokens (family_id)');
    await queryRunner.query(OUTBOX_TABLE_SQL);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS outbox');
    await queryRunner.query('DROP TABLE IF EXISTS refresh_tokens');
    await queryRunner.query('DROP TABLE IF EXISTS users');
  }
}
