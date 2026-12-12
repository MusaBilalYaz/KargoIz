import { Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { loadTrackingConfig } from '../config';
import { RedisTrackingCache, TRACKING_CACHE, TrackingCache } from './tracking-cache';
import { MongoTrackingStore, TRACKING_STORE, TrackingStore } from './tracking-store';

/** MongoDB ve Redis bağlantıları; uygulama kapanırken düzgünce kapatılır. Genel (global) olduğu için testlerde sahteleriyle değiştirilebilir. */
@Global()
@Module({
  providers: [
    {
      provide: TRACKING_STORE,
      useFactory: async (): Promise<TrackingStore> => {
        const store = new MongoTrackingStore(loadTrackingConfig().mongoUrl);
        await store.connect();
        return store;
      },
    },
    {
      provide: TRACKING_CACHE,
      useFactory: (): TrackingCache => {
        const config = loadTrackingConfig();
        return new RedisTrackingCache(config.redis, config.cacheTtlSeconds);
      },
    },
  ],
  exports: [TRACKING_STORE, TRACKING_CACHE],
})
export class StorageModule implements OnApplicationShutdown {
  constructor(
    @Inject(TRACKING_STORE) private readonly store: TrackingStore,
    @Inject(TRACKING_CACHE) private readonly cache: TrackingCache,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await Promise.allSettled([this.store.close(), this.cache.close()]);
  }
}
