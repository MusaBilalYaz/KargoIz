import { intEnv, optionalEnv, requireEnv } from '@kargo/platform';

export interface LiveConfig {
  redis: { host: string; port: number; password?: string };
  /** Takip bağlantısı belirteçlerinin türetildiği gizli anahtar; Git'e girmez. */
  linkSecret: string;
  /** Bağlantının geçerlilik süresi, saat. Süre dolunca bağlantı kapanır (FR-29). */
  linkTtlHours: number;
  /** Kapanmış bağlantının "teslim edildi" bilgisini göstermek için saklandığı süre, saat. */
  closedLinkRetentionHours: number;
  /** Bu süreden uzun süredir konum gelmemişse görünüm "son görülme" olarak işaretlenir (UC-05). */
  staleAfterSeconds: number;
  /** Redis'te tutulan son konum kaydının ömrü, saniye. */
  locationTtlSeconds: number;
}

export const LIVE_CONFIG = Symbol('LIVE_CONFIG');

export function loadLiveConfig(): LiveConfig {
  return {
    redis: {
      host: optionalEnv('REDIS_HOST', 'redis'),
      port: intEnv('REDIS_PORT', 6379),
      password: process.env.REDIS_PASSWORD || undefined,
    },
    linkSecret: requireEnv('LIVE_LINK_SECRET'),
    linkTtlHours: intEnv('LIVE_LINK_TTL_HOURS', 12),
    closedLinkRetentionHours: intEnv('LIVE_CLOSED_LINK_RETENTION_HOURS', 24),
    staleAfterSeconds: intEnv('LIVE_STALE_AFTER_SECONDS', 60),
    locationTtlSeconds: intEnv('LIVE_LOCATION_TTL_SECONDS', 600),
  };
}
