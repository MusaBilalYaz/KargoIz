import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { createLogger, EventConsumer, EVENTS, KAFKA, KAFKA_PRODUCER, TOPICS } from '@kargo/platform';
import type { Kafka, Producer } from 'kafkajs';
import { SHIPMENT_CONFIG, ShipmentConfig } from '../config';
import { DISPATCH_EVENT_STATUS } from '../domain/shipment-status';
import { ShipmentsService } from './shipments.service';

/** Ödeme ve Şube ve Kurye olaylarını dinler (saga'nın Gönderi tarafı). */
@Injectable()
export class ShipmentEventsConsumer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly consumer: EventConsumer;

  constructor(@Inject(KAFKA) kafka: Kafka, @Inject(KAFKA_PRODUCER) producer: Producer, shipments: ShipmentsService) {
    this.consumer = new EventConsumer(kafka, producer, {
      serviceName: 'shipment',
      topics: [TOPICS.billing, TOPICS.dispatch],
      logger: createLogger('shipment', 'consumer'),
    })
      .on(EVENTS.PaymentCompleted, (event) => shipments.onPaymentCompleted(event))
      .on(EVENTS.PaymentFailed, (event) => shipments.onPaymentFailed(event));
    for (const eventType of Object.keys(DISPATCH_EVENT_STATUS)) {
      this.consumer.on(eventType, (event) => shipments.onDispatchEvent(event));
    }
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.consumer.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.consumer.stop();
  }
}

/** Zaman aşımı görevini düzenli aralıklarla çalıştırır (FR-08, FR-12). */
@Injectable()
export class TimeoutJob implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(TimeoutJob.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly shipments: ShipmentsService,
    @Inject(SHIPMENT_CONFIG) private readonly config: ShipmentConfig,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.run(), this.config.timeoutCheckIntervalSeconds * 1000);
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  private async run(): Promise<void> {
    try {
      const expired = await this.shipments.expireOverdue();
      if (expired > 0) this.logger.log(`${expired} gönderi zaman aşımı nedeniyle iptal edildi`);
    } catch (error) {
      this.logger.error({ err: error }, 'Zaman aşımı görevi başarısız');
    }
  }
}
