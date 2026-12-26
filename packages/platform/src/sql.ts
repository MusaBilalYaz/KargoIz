/**
 * Ortak outbox ve inbox tablolarının şeması (rapor 4.5). Her servis bunları kendi ilk
 * migration'ında, kendi veritabanında oluşturur; tablolar servisler arasında paylaşılmaz.
 */
export const OUTBOX_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS outbox (
  id            uuid PRIMARY KEY,
  aggregate_id  varchar(64)  NOT NULL,
  topic         varchar(64)  NOT NULL,
  event_type    varchar(64)  NOT NULL,
  envelope      jsonb        NOT NULL,
  traceparent   varchar(128),
  created_at    timestamptz  NOT NULL DEFAULT now(),
  sent_at       timestamptz
);
CREATE INDEX IF NOT EXISTS idx_outbox_unsent ON outbox (created_at) WHERE sent_at IS NULL;
`;

export const INBOX_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS inbox (
  event_id      uuid PRIMARY KEY,
  event_type    varchar(64) NOT NULL,
  processed_at  timestamptz NOT NULL DEFAULT now()
);
`;
