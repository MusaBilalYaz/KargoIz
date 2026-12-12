import { intEnv, optionalEnv, requireEnv } from '@kargo/platform';

export interface NotificationConfig {
  /** Bildirimlerdeki bağlantıların kök adresi (takip ve canlı izleme sayfaları). */
  publicBaseUrl: string;
  smtp: { host: string; port: number; from: string };
  /** Bir bildirim için en fazla gönderim denemesi; sonra FAILED olur. */
  maxAttempts: number;
  /** Gönderim döngüsünün çalışma aralığı, saniye. */
  dispatchIntervalSeconds: number;
  /** Bir turda işlenen en fazla bildirim. */
  batchSize: number;
  /** Gerçek PostgreSQL'de true; testlerdeki pg-mem SKIP LOCKED desteklemez. */
  skipLockedRows: boolean;
}

export const NOTIFICATION_CONFIG = Symbol('NOTIFICATION_CONFIG');

export function loadNotificationConfig(): NotificationConfig {
  return {
    publicBaseUrl: optionalEnv('PUBLIC_BASE_URL', 'http://localhost:3000').replace(/\/+$/, ''),
    smtp: {
      host: optionalEnv('SMTP_HOST', 'mailpit'),
      port: intEnv('SMTP_PORT', 1025),
      from: optionalEnv('MAIL_FROM', 'KargoIz <bildirim@kargoiz.local>'),
    },
    maxAttempts: intEnv('NOTIFICATION_MAX_ATTEMPTS', 6),
    dispatchIntervalSeconds: intEnv('NOTIFICATION_DISPATCH_INTERVAL_SECONDS', 2),
    batchSize: intEnv('NOTIFICATION_BATCH_SIZE', 20),
    skipLockedRows: optionalEnv('NOTIFICATION_SKIP_LOCKED', 'true') === 'true',
  };
}

export function databaseConfig() {
  return {
    host: optionalEnv('DB_HOST', 'postgres'),
    port: intEnv('DB_PORT', 5432),
    username: optionalEnv('DB_USER', 'notification_user'),
    password: requireEnv('DB_PASSWORD'),
    database: optionalEnv('DB_NAME', 'notification_db'),
  };
}
