import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { createLogger, EventConsumer, EVENTS, KAFKA, KAFKA_PRODUCER, TOPICS } from '@kargo/platform';
import type { Kafka, Producer } from 'kafkajs';
import { NOTIFICATION_CONFIG, NotificationConfig } from './config';
import { NotificationService } from './notifications/notification.service';

/** Bildirim üreten olayları dinler (rapor 5.4); gönderim ayrı bir döngüde yapılır. */
const HANDLED_EVENTS = [
  EVENTS.UserRegistered,
  EVENTS.ShipmentCreated,
  EVENTS.ShipmentCancelled,
  EVENTS.RefundIssued,
  EVENTS.AdditionalChargeIssued,
  EVENTS.ShipmentOutForDelivery,
  EVENTS.LiveTrackingLinkCreated,
  EVENTS.ShipmentDelivered,
  EVENTS.DeliveryFailed,
  EVENTS.ShipmentReturnInitiated,
  EVENTS.ShipmentReturnedToSender,
];

@Injectable()
export class NotificationEventsConsumer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly consumer: EventConsumer;

  constructor(@Inject(KAFKA) kafka: Kafka, @Inject(KAFKA_PRODUCER) producer: Producer, notifications: NotificationService) {
    this.consumer = new EventConsumer(kafka, producer, {
      serviceName: 'notification',
      topics: [TOPICS.identity, TOPICS.shipment, TOPICS.billing, TOPICS.dispatch, TOPICS.location],
      logger: createLogger('notification', 'consumer'),
    });
    for (const type of HANDLED_EVENTS) this.consumer.on(type, (event) => notifications.handleEvent(event));
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.consumer.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.consumer.stop();
  }
}

/** Bekleyen bildirimleri düzenli aralıklarla gönderir; e-posta sunucusu geri gelince birikenler eritilir. */
@Injectable()
export class NotificationDispatcher implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(NotificationDispatcher.name);
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly notifications: NotificationService,
    @Inject(NOTIFICATION_CONFIG) private readonly config: NotificationConfig,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.run(), this.config.dispatchIntervalSeconds * 1000);
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  private async run(): Promise<void> {
    if (this.running) return; // önceki tur bitmeden yenisi başlamaz
    this.running = true;
    try {
      const sent = await this.notifications.deliverDue();
      if (sent > 0) this.logger.log(`${sent} bildirim gönderildi`);
    } catch (error) {
      this.logger.error({ err: error }, 'Bildirim gönderim turu başarısız');
    } finally {
      this.running = false;
    }
  }
}
