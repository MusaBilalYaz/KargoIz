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
import { BillingModule } from './billing.module';
import { databaseConfig } from './config';
import { AdditionalCharge, Payment, PaymentAttempt, Quote, Refund, Tariff } from './entities';
import { AdditionalCharges1765510000000 } from './migrations/1765510000000-AdditionalCharges';
import { InitialSchema1765400000000 } from './migrations/1765400000000-InitialSchema';
import { BillingEventsConsumer } from './payments/billing-events.consumer';

export const BILLING_ENTITIES = [Tariff, Quote, Payment, PaymentAttempt, Refund, AdditionalCharge, OutboxMessage, InboxMessage];
export const BILLING_MIGRATIONS = [InitialSchema1765400000000, AdditionalCharges1765510000000];

@Module({
  imports: [
    loggingModule('billing'),
    TypeOrmModule.forRootAsync({
      useFactory: () => ({
        type: 'postgres',
        ...databaseConfig(),
        entities: BILLING_ENTITIES,
        migrations: BILLING_MIGRATIONS,
        migrationsRun: true,
        synchronize: false,
      }),
    }),
    MessagingModule.forRoot({ serviceName: 'billing' }),
    HealthModule.register({
      provide: HEALTH_CHECKS,
      inject: [DataSource, KAFKA],
      useFactory: (dataSource: DataSource, kafka: Kafka) => [postgresCheck(dataSource), kafkaCheck(kafka)],
    }),
    BillingModule,
  ],
  providers: [...authProviders(), BillingEventsConsumer],
})
export class AppModule {}
