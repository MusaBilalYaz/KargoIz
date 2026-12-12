import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  authProviders,
  HEALTH_CHECKS,
  HealthModule,
  InboxMessage,
  KAFKA,
  kafkaCheck,
  loggingModule,
  MessagingModule,
  postgresCheck,
} from '@kargo/platform';
import type { Kafka } from 'kafkajs';
import { DataSource } from 'typeorm';
import { NotificationDispatcher, NotificationEventsConsumer } from './background';
import { databaseConfig } from './config';
import { Contact, Notification, ShipmentContact } from './domain/entities';
import { InitialSchema1765530000000 } from './migrations/1765530000000-InitialSchema';
import { NotificationModule } from './notification.module';

export const NOTIFICATION_ENTITIES = [Contact, ShipmentContact, Notification, InboxMessage];
export const NOTIFICATION_MIGRATIONS = [InitialSchema1765530000000];

@Module({
  imports: [
    loggingModule('notification'),
    TypeOrmModule.forRootAsync({
      useFactory: () => ({
        type: 'postgres',
        ...databaseConfig(),
        entities: NOTIFICATION_ENTITIES,
        migrations: NOTIFICATION_MIGRATIONS,
        migrationsRun: true,
        synchronize: false,
      }),
    }),
    // Bildirim servisi olay üretmez: outbox yayıncısı gerekmez.
    MessagingModule.forRoot({ serviceName: 'notification', outbox: false }),
    HealthModule.register({
      provide: HEALTH_CHECKS,
      inject: [DataSource, KAFKA],
      useFactory: (dataSource: DataSource, kafka: Kafka) => [postgresCheck(dataSource), kafkaCheck(kafka)],
    }),
    NotificationModule,
  ],
  providers: [...authProviders(), NotificationEventsConsumer, NotificationDispatcher],
})
export class AppModule {}
