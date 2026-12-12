import { Module } from '@nestjs/common';
import { authProviders, HEALTH_CHECKS, HealthModule, KAFKA, kafkaCheck, loggingModule, MessagingModule } from '@kargo/platform';
import type { Kafka } from 'kafkajs';
import { TrackingEventsConsumer } from './background';
import { StorageModule } from './store/storage.module';
import { TRACKING_CACHE, TrackingCache } from './store/tracking-cache';
import { TRACKING_STORE, TrackingStore } from './store/tracking-store';
import { TrackingModule } from './tracking.module';

@Module({
  imports: [
    loggingModule('tracking'),
    MessagingModule.forRoot({ serviceName: 'tracking', outbox: false }),
    StorageModule,
    HealthModule.register(
      {
        provide: HEALTH_CHECKS,
        inject: [KAFKA, TRACKING_STORE, TRACKING_CACHE],
        useFactory: (kafka: Kafka, store: TrackingStore, cache: TrackingCache) => [
          kafkaCheck(kafka),
          { name: 'mongodb', check: () => store.ping() },
          { name: 'redis', check: () => cache.ping() },
        ],
      },
      [StorageModule],
    ),
    TrackingModule,
  ],
  providers: [...authProviders(), TrackingEventsConsumer],
})
export class AppModule {}
