import { intEnv, optionalEnv, requireEnv } from '@kargo/platform';

export interface ShipmentConfig {
  billingUrl: string;
  billingTimeoutMs: number;
  paymentTimeoutMinutes: number;
  dropOffTimeoutDays: number;
  timeoutCheckIntervalSeconds: number;
  /** Gerçek PostgreSQL'de true. Testlerde kullanılan pg-mem SKIP LOCKED desteklemediği için kapatılır. */
  skipLockedRows: boolean;
}

export const SHIPMENT_CONFIG = Symbol('SHIPMENT_CONFIG');

export function loadShipmentConfig(): ShipmentConfig {
  return {
    billingUrl: optionalEnv('BILLING_URL', 'http://billing-service:3000'),
    billingTimeoutMs: intEnv('BILLING_TIMEOUT_MS', 2000),
    paymentTimeoutMinutes: intEnv('PAYMENT_TIMEOUT_MINUTES', 30),
    dropOffTimeoutDays: intEnv('DROP_OFF_TIMEOUT_DAYS', 7),
    timeoutCheckIntervalSeconds: intEnv('TIMEOUT_CHECK_INTERVAL_SECONDS', 30),
    skipLockedRows: optionalEnv('TIMEOUT_JOB_SKIP_LOCKED', 'true') === 'true',
  };
}

export function databaseConfig() {
  return {
    host: optionalEnv('DB_HOST', 'postgres'),
    port: intEnv('DB_PORT', 5432),
    username: optionalEnv('DB_USER', 'shipment_user'),
    password: requireEnv('DB_PASSWORD'),
    database: optionalEnv('DB_NAME', 'shipment_db'),
  };
}
