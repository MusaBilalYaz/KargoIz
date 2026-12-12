import { readFileSync } from 'node:fs';
import { intEnv, optionalEnv, requireEnv } from '@kargo/platform';

export interface IdentityConfig {
  privateKey: string;
  accessTokenTtlSeconds: number;
  refreshTokenTtlDays: number;
  adminEmail?: string;
  adminPassword?: string;
}

export const IDENTITY_CONFIG = Symbol('IDENTITY_CONFIG');

export function loadIdentityConfig(): IdentityConfig {
  const privateKey = process.env.JWT_PRIVATE_KEY
    ? process.env.JWT_PRIVATE_KEY.replace(/\\n/g, '\n')
    : readFileSync(optionalEnv('JWT_PRIVATE_KEY_FILE', '/run/secrets/jwt_private_key'), 'utf8');
  return {
    privateKey,
    accessTokenTtlSeconds: intEnv('ACCESS_TOKEN_TTL_SECONDS', 15 * 60),
    refreshTokenTtlDays: intEnv('REFRESH_TOKEN_TTL_DAYS', 7),
    adminEmail: process.env.ADMIN_EMAIL,
    adminPassword: process.env.ADMIN_PASSWORD,
  };
}

export function databaseConfig() {
  return {
    host: optionalEnv('DB_HOST', 'postgres'),
    port: intEnv('DB_PORT', 5432),
    username: optionalEnv('DB_USER', 'identity_user'),
    password: requireEnv('DB_PASSWORD'),
    database: optionalEnv('DB_NAME', 'identity_db'),
  };
}
