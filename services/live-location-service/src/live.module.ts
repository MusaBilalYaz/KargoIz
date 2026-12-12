import { Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { LIVE_CONFIG, loadLiveConfig } from './config';
import { LiveController } from './live.controller';
import { LiveService } from './live.service';
import { EVENT_PUBLISHER, KafkaEventPublisher } from './publisher';
import { LIVE_STORE, LiveStore, RedisLiveStore } from './store/live-store';

/** İş mantığı ve Redis bağlantısı. Testlerde LIVE_STORE ve EVENT_PUBLISHER sahteleriyle değiştirilir. */
@Global()
@Module({
  controllers: [LiveController],
  providers: [
    { provide: LIVE_CONFIG, useFactory: loadLiveConfig },
    { provide: LIVE_STORE, useFactory: (): LiveStore => new RedisLiveStore(loadLiveConfig().redis) },
    { provide: EVENT_PUBLISHER, useClass: KafkaEventPublisher },
    LiveService,
  ],
  exports: [LIVE_STORE, LIVE_CONFIG, LiveService],
})
export class LiveModule implements OnApplicationShutdown {
  constructor(@Inject(LIVE_STORE) private readonly store: LiveStore) {}

  async onApplicationShutdown(): Promise<void> {
    await this.store.close();
  }
}
