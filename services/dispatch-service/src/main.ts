import 'reflect-metadata';
import { bootstrapService } from '@kargo/platform';
import { AppModule } from './app.module';

void bootstrapService(AppModule, {
  serviceName: 'dispatch',
  description: 'Şube ve Kurye servisi: şubeler, kabul, transfer, kurye ataması, teslim, şubede bekleme ve iade',
});
