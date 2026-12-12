import { Inject, Injectable, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { createLogger, EventConsumer, EVENTS, KAFKA, KAFKA_PRODUCER, TOPICS } from '@kargo/platform';
import type { Kafka, Producer } from 'kafkajs';
import { LiveService } from './live.service';

/**
 * Dağıtım olaylarını (bağlantı aç/kapat) ve kurye konumlarını dinler.
 * Tek tüketici iki konuyu birden okur; hata kuyruğu adı location.dlq'dur.
 */
@Injectable()
export class LiveEventsConsumer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly consumer: EventConsumer;

  constructor(@Inject(KAFKA) kafka: Kafka, @Inject(KAFKA_PRODUCER) producer: Producer, live: LiveService) {
    this.consumer = new EventConsumer(kafka, producer, {
      serviceName: 'location',
      topics: [TOPICS.dispatch, TOPICS.courierLocations],
      logger: createLogger('live-location', 'consumer'),
    });
    this.consumer
      .on(EVENTS.ShipmentOutForDelivery, (event) => live.onOutForDelivery(event))
      .on(EVENTS.ShipmentDelivered, (event) => live.onShipmentClosed(event, 'DELIVERED'))
      .on(EVENTS.DeliveryFailed, (event) => live.onShipmentClosed(event, 'FAILED'))
      .on(EVENTS.ShipmentReturnInitiated, (event) => live.onShipmentClosed(event, 'RETURNING'))
      .on(EVENTS.CourierLocationUpdated, (event) => live.onLocation(event));
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.consumer.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.consumer.stop();
  }
}
