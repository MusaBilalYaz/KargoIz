import { intEnv, optionalEnv, requireEnv } from '@kargo/platform';

export interface BillingConfig {
  quoteTtlMinutes: number;
  paymentMaxAttempts: number;
  providerUrl: string;
  providerTimeoutMs: number;
}

export const BILLING_CONFIG = Symbol('BILLING_CONFIG');

export function loadBillingConfig(): BillingConfig {
  return {
    quoteTtlMinutes: intEnv('QUOTE_TTL_MINUTES', 15),
    paymentMaxAttempts: intEnv('PAYMENT_MAX_ATTEMPTS', 3),
    providerUrl: optionalEnv('PAYMENT_PROVIDER_URL', 'http://payment-provider-mock:4000'),
    providerTimeoutMs: intEnv('PAYMENT_PROVIDER_TIMEOUT_MS', 5000),
  };
}

export function databaseConfig() {
  return {
    host: optionalEnv('DB_HOST', 'postgres'),
    port: intEnv('DB_PORT', 5432),
    username: optionalEnv('DB_USER', 'billing_user'),
    password: requireEnv('DB_PASSWORD'),
    database: optionalEnv('DB_NAME', 'billing_db'),
  };
}
