import { Module } from '@nestjs/common';
import { BILLING_CLIENT, HttpBillingClient } from './billing/billing.client';
import { loadShipmentConfig, SHIPMENT_CONFIG } from './config';
import { ShipmentsController } from './shipments/shipments.controller';
import { ShipmentsService } from './shipments/shipments.service';

/** Servisin iş mantığı. Kafka tüketicisi ve zamanlayıcı AppModule'de bağlanır. */
@Module({
  controllers: [ShipmentsController],
  providers: [
    { provide: SHIPMENT_CONFIG, useFactory: loadShipmentConfig },
    { provide: BILLING_CLIENT, useClass: HttpBillingClient },
    ShipmentsService,
  ],
  exports: [ShipmentsService, SHIPMENT_CONFIG],
})
export class ShipmentModule {}
