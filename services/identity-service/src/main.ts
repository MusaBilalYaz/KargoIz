import 'reflect-metadata';
import { bootstrapService } from '@kargo/platform';
import { AppModule } from './app.module';

void bootstrapService(AppModule, {
  serviceName: 'identity',
  description: 'Kimlik servisi: kayıt, giriş, JWT üretimi ve yenileme, kullanıcı yönetimi',
});
