import { Inject, Injectable, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { createLogger, EventConsumer, EVENTS, KAFKA, KAFKA_PRODUCER, TOPICS } from '@kargo/platform';
import type { Kafka, Producer } from 'kafkajs';
import { AdditionalChargesService } from './additional-charges.service';
import { PaymentsService } from './payments.service';

/** Gönderi olaylarını dinler: ödeme kaydı açma, iptalde iade (saga) ve şube kabulünde fark ücreti. */
@Injectable()
export class BillingEventsConsumer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly consumer: EventConsumer;

  constructor(
    @Inject(KAFKA) kafka: Kafka,
    @Inject(KAFKA_PRODUCER) producer: Producer,
    payments: PaymentsService,
    additionalCharges: AdditionalChargesService,
  ) {
    this.consumer = new EventConsumer(kafka, producer, {
      serviceName: 'billing',
      topics: [TOPICS.shipment, TOPICS.dispatch],
      logger: createLogger('billing', 'consumer'),
    })
      .on(EVENTS.ShipmentRequested, (event) => payments.onShipmentRequested(event))
      .on(EVENTS.ShipmentCancelled, (event) => payments.onShipmentCancelled(event))
      .on(EVENTS.ShipmentAcceptedAtBranch, (event) => additionalCharges.onShipmentAccepted(event));
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.consumer.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.consumer.stop();
  }
}
