import 'reflect-metadata';
import { bootstrapService } from '@kargo/platform';
import { AppModule } from './app.module';

void bootstrapService(AppModule, {
  serviceName: 'shipment',
  description: 'Gönderi servisi: gönderi oluşturma, durum makinesi, ödeme sagası, iptal ve zaman aşımları',
});
