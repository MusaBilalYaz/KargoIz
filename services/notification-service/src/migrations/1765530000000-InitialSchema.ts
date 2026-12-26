import { INBOX_TABLE_SQL } from '@kargo/platform';
import type { MigrationInterface, QueryRunner } from 'typeorm';

// İlk şema: iletişim bilgisi kopyaları ve bildirim kuyruğu. notifications_due_idx, gönderilecek
// bildirimleri bulan sorguyu hızlandırır.
export class InitialSchema1765530000000 implements MigrationInterface {
  name = 'InitialSchema1765530000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE contacts (
        user_id    uuid PRIMARY KEY,
        email      varchar(254) NOT NULL,
        full_name  varchar(120) NOT NULL,
        role       varchar(16)  NOT NULL
      )`);
    await queryRunner.query(`
      CREATE TABLE shipment_contacts (
        shipment_id       uuid PRIMARY KEY,
        tracking_number   varchar(14),
        customer_id       uuid NOT NULL,
        sender_name       varchar(120) NOT NULL,
        recipient_name    varchar(120) NOT NULL,
        recipient_phone   varchar(24)  NOT NULL,
        origin_city       varchar(32)  NOT NULL,
        destination_city  varchar(32)  NOT NULL
      )`);
    await queryRunner.query(`
      CREATE TABLE notifications (
        id               uuid PRIMARY KEY,
        event_id         uuid         NOT NULL,
        kind             varchar(40)  NOT NULL,
        audience         varchar(12)  NOT NULL,
        channel          varchar(8)   NOT NULL,
        shipment_id      uuid,
        customer_id      uuid,
        tracking_number  varchar(14),
        data             jsonb        NOT NULL,
        recipient        varchar(254),
        subject          varchar(200),
        body             text,
        status           varchar(8)   NOT NULL DEFAULT 'PENDING',
        attempts         int          NOT NULL DEFAULT 0,
        last_error       varchar(300),
        next_attempt_at  timestamptz  NOT NULL DEFAULT now(),
        created_at       timestamptz  NOT NULL DEFAULT now(),
        sent_at          timestamptz,
        CONSTRAINT notifications_once_per_event UNIQUE (event_id, kind, audience, channel)
      )`);
    await queryRunner.query(`CREATE INDEX notifications_due_idx ON notifications (status, next_attempt_at)`);
    await queryRunner.query(`CREATE INDEX notifications_created_idx ON notifications (created_at DESC)`);
    await queryRunner.query(INBOX_TABLE_SQL);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE inbox');
    await queryRunner.query('DROP TABLE notifications');
    await queryRunner.query('DROP TABLE shipment_contacts');
    await queryRunner.query('DROP TABLE contacts');
  }
}
