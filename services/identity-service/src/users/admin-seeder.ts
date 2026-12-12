import { Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { AuthService } from '../auth/auth.service';
import { IDENTITY_CONFIG, IdentityConfig } from '../config';

/** .env dosyasındaki ADMIN_EMAIL ve ADMIN_PASSWORD ile ilk yönetici hesabını açar. */
@Injectable()
export class AdminSeeder implements OnApplicationBootstrap {
  private readonly logger = new Logger(AdminSeeder.name);

  constructor(
    private readonly auth: AuthService,
    @Inject(IDENTITY_CONFIG) private readonly config: IdentityConfig,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const { adminEmail, adminPassword } = this.config;
    if (!adminEmail || !adminPassword) return;
    if (await this.auth.ensureAdmin(adminEmail, adminPassword)) {
      this.logger.log(`İlk yönetici hesabı oluşturuldu: ${adminEmail}`);
    }
  }
}
