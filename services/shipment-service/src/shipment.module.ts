import { Module } from '@nestjs/common';
import { BILLING_CLIENT, HttpBillingClient } from './billing/billing.client';
import { loadShipmentConfig, SHIPMENT_CONFIG } from './config';
import { ShipmentsController } from './shipments/shipments.controller';
import { ShipmentsService } from './shipments/shipments.service';
import { ShipmentStatsController } from './shipments/stats.controller';
import { ShipmentStatsService } from './shipments/stats.service';

/** Servisin iş mantığı. Kafka tüketicisi ve zamanlayıcı AppModule'de bağlanır. */
@Module({
  controllers: [ShipmentsController, ShipmentStatsController],
  providers: [
    { provide: SHIPMENT_CONFIG, useFactory: loadShipmentConfig },
    { provide: BILLING_CLIENT, useClass: HttpBillingClient },
    ShipmentsService,
    ShipmentStatsService,
  ],
  exports: [ShipmentsService, SHIPMENT_CONFIG],
})
export class ShipmentModule {}
