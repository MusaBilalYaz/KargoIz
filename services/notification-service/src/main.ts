import 'reflect-metadata';
import { bootstrapService } from '@kargo/platform';
import { AppModule } from './app.module';

void bootstrapService(AppModule, {
  serviceName: 'notification',
  description: 'Bildirim servisi: olaylara göre e-posta ve SMS (simülasyon) gönderimi, bildirim kayıtları',
});
