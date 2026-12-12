import 'reflect-metadata';
import { bootstrapService } from '@kargo/platform';
import { AppModule } from './app.module';

void bootstrapService(AppModule, {
  serviceName: 'live-location',
  description: 'Canlı Konum servisi: kurye konumları, süreli takip bağlantıları ve WebSocket yayını (Redis)',
});
