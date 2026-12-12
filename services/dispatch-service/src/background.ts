import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { createLogger, EventConsumer, EVENTS, KAFKA, KAFKA_PRODUCER, TOPICS } from '@kargo/platform';
import type { Kafka, Producer } from 'kafkajs';
import { DISPATCH_CONFIG, DispatchConfig } from './config';
import { OperationsService } from './operations/operations.service';

/** Gönderi servisinin olaylarını dinler: yeni gönderi paket kaydı açar, iptal paketi kapatır. */
@Injectable()
export class DispatchEventsConsumer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly consumer: EventConsumer;

  constructor(@Inject(KAFKA) kafka: Kafka, @Inject(KAFKA_PRODUCER) producer: Producer, operations: OperationsService) {
    this.consumer = new EventConsumer(kafka, producer, {
      serviceName: 'dispatch',
      topics: [TOPICS.shipment],
      logger: createLogger('dispatch', 'consumer'),
    })
      .on(EVENTS.ShipmentCreated, (event) => operations.onShipmentCreated(event))
      .on(EVENTS.ShipmentCancelled, (event) => operations.onShipmentCancelled(event));
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.consumer.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.consumer.stop();
  }
}

/** Şubede bekleme süresi dolan paketlerin iadesini düzenli aralıklarla başlatır (FR-22). */
@Injectable()
export class HoldExpiryJob implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(HoldExpiryJob.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly operations: OperationsService,
    @Inject(DISPATCH_CONFIG) private readonly config: DispatchConfig,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.run(), this.config.holdCheckIntervalSeconds * 1000);
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  private async run(): Promise<void> {
    try {
      const returned = await this.operations.returnExpiredHolds();
      if (returned > 0) this.logger.log(`${returned} paket bekleme süresi dolduğu için iadeye alındı`);
    } catch (error) {
      this.logger.error({ err: error }, 'Bekleme süresi görevi başarısız');
    }
  }
}
