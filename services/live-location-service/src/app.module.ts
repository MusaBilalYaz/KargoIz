import { Module } from '@nestjs/common';
import { authProviders, HEALTH_CHECKS, HealthModule, KAFKA, kafkaCheck, loggingModule, MessagingModule } from '@kargo/platform';
import type { Kafka } from 'kafkajs';
import { LiveEventsConsumer } from './background';
import { LiveGateway } from './live.gateway';
import { LiveModule } from './live.module';
import { LIVE_STORE, LiveStore } from './store/live-store';

@Module({
  imports: [
    loggingModule('live-location'),
    // İlişkisel veritabanı yok: outbox yayıncısı kurulmaz, olaylar doğrudan Kafka'ya yazılır.
    MessagingModule.forRoot({ serviceName: 'location', outbox: false }),
    LiveModule,
    HealthModule.register(
      {
        provide: HEALTH_CHECKS,
        inject: [KAFKA, LIVE_STORE],
        useFactory: (kafka: Kafka, store: LiveStore) => [kafkaCheck(kafka), { name: 'redis', check: () => store.ping() }],
      },
      [LiveModule],
    ),
  ],
  providers: [...authProviders(), LiveEventsConsumer, LiveGateway],
})
export class AppModule {}
