import { Inject, Injectable, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { createLogger, EventConsumer, KAFKA, KAFKA_PRODUCER, TOPICS } from '@kargo/platform';
import type { Kafka, Producer } from 'kafkajs';
import { TRACKED_EVENTS } from './domain/record';
import { TrackingService } from './tracking.service';

/** Gönderi ve Şube/Kurye olaylarını dinleyip takip belgesini günceller. */
@Injectable()
export class TrackingEventsConsumer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly consumer: EventConsumer;

  constructor(@Inject(KAFKA) kafka: Kafka, @Inject(KAFKA_PRODUCER) producer: Producer, tracking: TrackingService) {
    this.consumer = new EventConsumer(kafka, producer, {
      serviceName: 'tracking',
      topics: [TOPICS.shipment, TOPICS.dispatch],
      logger: createLogger('tracking', 'consumer'),
    });
    for (const eventType of TRACKED_EVENTS) this.consumer.on(eventType, (event) => tracking.onEvent(event));
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.consumer.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.consumer.stop();
  }
}
