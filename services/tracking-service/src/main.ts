import 'reflect-metadata';
import { bootstrapService } from '@kargo/platform';
import { AppModule } from './app.module';

void bootstrapService(AppModule, {
  serviceName: 'tracking',
  description: 'Takip servisi: herkese açık, maskelenmiş kargo hareketleri (MongoDB + Redis önbelleği)',
});
