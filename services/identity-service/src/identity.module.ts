import { Module } from '@nestjs/common';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { TokenService } from './auth/token.service';
import { IDENTITY_CONFIG, loadIdentityConfig } from './config';
import { AdminSeeder } from './users/admin-seeder';
import { UsersController } from './users/users.controller';

/** Servisin iş mantığı. Altyapı (veritabanı, Kafka, log) AppModule'de bağlanır. */
@Module({
  controllers: [AuthController, UsersController],
  providers: [
    { provide: IDENTITY_CONFIG, useFactory: loadIdentityConfig },
    TokenService,
    AuthService,
    AdminSeeder,
  ],
})
export class IdentityModule {}
