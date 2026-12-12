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
  OutboxMessage,
  postgresCheck,
} from '@kargo/platform';
import type { Kafka } from 'kafkajs';
import { DataSource } from 'typeorm';
import { DispatchEventsConsumer, HoldExpiryJob } from './background';
import { databaseConfig } from './config';
import { DispatchModule } from './dispatch.module';
import { Branch, Courier, DeliveryTask, Movement, StaffMember } from './domain/entities';
import { Parcel } from './domain/parcel.entity';
import { InitialSchema1765500000000 } from './migrations/1765500000000-InitialSchema';
import { RouteSequence1765520000000 } from './migrations/1765520000000-RouteSequence';

export const DISPATCH_ENTITIES = [Branch, StaffMember, Courier, Parcel, DeliveryTask, Movement, OutboxMessage, InboxMessage];
export const DISPATCH_MIGRATIONS = [InitialSchema1765500000000, RouteSequence1765520000000];

@Module({
  imports: [
    loggingModule('dispatch'),
    TypeOrmModule.forRootAsync({
      useFactory: () => ({
        type: 'postgres',
        ...databaseConfig(),
        entities: DISPATCH_ENTITIES,
        migrations: DISPATCH_MIGRATIONS,
        migrationsRun: true,
        synchronize: false,
      }),
    }),
    MessagingModule.forRoot({ serviceName: 'dispatch' }),
    HealthModule.register({
      provide: HEALTH_CHECKS,
      inject: [DataSource, KAFKA],
      useFactory: (dataSource: DataSource, kafka: Kafka) => [postgresCheck(dataSource), kafkaCheck(kafka)],
    }),
    DispatchModule,
  ],
  providers: [...authProviders(), DispatchEventsConsumer, HoldExpiryJob],
})
export class AppModule {}
