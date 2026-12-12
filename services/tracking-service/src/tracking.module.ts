import { Module } from '@nestjs/common';
import { TrackingController } from './tracking.controller';
import { TrackingService } from './tracking.service';

/** Servisin iş mantığı. Depolama ve önbellek sağlayıcıları (TRACKING_STORE, TRACKING_CACHE) uygulama modülünde bağlanır. */
@Module({
  controllers: [TrackingController],
  providers: [TrackingService],
  exports: [TrackingService],
})
export class TrackingModule {}
