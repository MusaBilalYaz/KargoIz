import { intEnv, optionalEnv, requireEnv } from '@kargo/platform';

export interface TrackingConfig {
  mongoUrl: string;
  redis: { host: string; port: number; password?: string };
  cacheTtlSeconds: number;
}

export function loadTrackingConfig(): TrackingConfig {
  return {
    // Kullanıcı "tracking" veritabanında tanımlıdır; kimlik doğrulama da orada yapılır.
    mongoUrl: requireEnv('MONGO_URL'),
    redis: {
      host: optionalEnv('REDIS_HOST', 'redis'),
      port: intEnv('REDIS_PORT', 6379),
      password: process.env.REDIS_PASSWORD || undefined,
    },
    cacheTtlSeconds: intEnv('TRACKING_CACHE_TTL_SECONDS', 300),
  };
}
