import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  authProviders,
  HEALTH_CHECKS,
  HealthModule,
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
import { IdentityModule } from './identity.module';
import { InitialSchema1765400000000 } from './migrations/1765400000000-InitialSchema';
import { RefreshToken } from './users/refresh-token.entity';
import { User } from './users/user.entity';

export const IDENTITY_ENTITIES = [User, RefreshToken, OutboxMessage];
export const IDENTITY_MIGRATIONS = [InitialSchema1765400000000];

@Module({
  imports: [
    loggingModule('identity'),
    TypeOrmModule.forRootAsync({
      useFactory: () => ({
        type: 'postgres',
        ...databaseConfig(),
        entities: IDENTITY_ENTITIES,
        migrations: IDENTITY_MIGRATIONS,
        migrationsRun: true,
        synchronize: false,
      }),
    }),
    MessagingModule.forRoot({ serviceName: 'identity' }),
    HealthModule.register({
      provide: HEALTH_CHECKS,
      inject: [DataSource, KAFKA],
      useFactory: (dataSource: DataSource, kafka: Kafka) => [postgresCheck(dataSource), kafkaCheck(kafka)],
    }),
    IdentityModule,
  ],
  providers: [...authProviders()],
})
export class AppModule {}
