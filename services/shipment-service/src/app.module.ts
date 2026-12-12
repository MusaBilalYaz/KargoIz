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
import { databaseConfig } from './config';
import { Shipment } from './domain/shipment.entity';
import { InitialSchema1765400000000 } from './migrations/1765400000000-InitialSchema';
import { ShipmentModule } from './shipment.module';
import { ShipmentEventsConsumer, TimeoutJob } from './shipments/background';

export const SHIPMENT_ENTITIES = [Shipment, OutboxMessage, InboxMessage];
export const SHIPMENT_MIGRATIONS = [InitialSchema1765400000000];

@Module({
  imports: [
    loggingModule('shipment'),
    TypeOrmModule.forRootAsync({
      useFactory: () => ({
        type: 'postgres',
        ...databaseConfig(),
        entities: SHIPMENT_ENTITIES,
        migrations: SHIPMENT_MIGRATIONS,
        migrationsRun: true,
        synchronize: false,
      }),
    }),
    MessagingModule.forRoot({ serviceName: 'shipment' }),
    HealthModule.register({
      provide: HEALTH_CHECKS,
      inject: [DataSource, KAFKA],
      useFactory: (dataSource: DataSource, kafka: Kafka) => [postgresCheck(dataSource), kafkaCheck(kafka)],
    }),
    ShipmentModule,
  ],
  providers: [...authProviders(), ShipmentEventsConsumer, TimeoutJob],
})
export class AppModule {}
