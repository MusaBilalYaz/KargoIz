import { intEnv, optionalEnv, requireEnv } from '@kargo/platform';

export interface DispatchConfig {
  /** Bir paket için en fazla teslimat denemesi (varsayılan 2, FR-22). */
  deliveryMaxAttempts: number;
  /** Teslim edilemeyen paketin şubede bekleme süresi, gün (varsayılan 3, FR-22). */
  branchHoldDays: number;
  holdCheckIntervalSeconds: number;
  /** Gerçek PostgreSQL'de true; testlerdeki pg-mem SKIP LOCKED desteklemez. */
  skipLockedRows: boolean;
}

export const DISPATCH_CONFIG = Symbol('DISPATCH_CONFIG');

export function loadDispatchConfig(): DispatchConfig {
  return {
    deliveryMaxAttempts: intEnv('DELIVERY_MAX_ATTEMPTS', 2),
    branchHoldDays: intEnv('BRANCH_HOLD_DAYS', 3),
    holdCheckIntervalSeconds: intEnv('HOLD_CHECK_INTERVAL_SECONDS', 60),
    skipLockedRows: optionalEnv('HOLD_JOB_SKIP_LOCKED', 'true') === 'true',
  };
}

export function databaseConfig() {
  return {
    host: optionalEnv('DB_HOST', 'postgres'),
    port: intEnv('DB_PORT', 5432),
    username: optionalEnv('DB_USER', 'dispatch_user'),
    password: requireEnv('DB_PASSWORD'),
    database: optionalEnv('DB_NAME', 'dispatch_db'),
  };
}
