import 'reflect-metadata';
import { bootstrapService } from '@kargo/platform';
import { AppModule } from './app.module';

void bootstrapService(AppModule, {
  serviceName: 'billing',
  description: 'Fiyatlandırma ve Ödeme servisi: ücret teklifi, tarife, kartla ödeme, iade',
});
