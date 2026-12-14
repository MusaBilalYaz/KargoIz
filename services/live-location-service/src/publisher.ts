import { Inject, Injectable } from '@nestjs/common';
import { currentTraceparent, EventEnvelope, KAFKA_PRODUCER, topicFor } from '@kargo/platform';
import type { Producer } from 'kafkajs';

export const EVENT_PUBLISHER = Symbol('EVENT_PUBLISHER');

/** Olayı doğrudan Kafka'ya yazan bileşenin portu. Canlı Konum servisinin ilişkisel veritabanı yoktur, bu yüzden outbox kullanmaz. */
export interface EventPublisher {
  publish(event: EventEnvelope): Promise<void>;
}

@Injectable()
export class KafkaEventPublisher implements EventPublisher {
  constructor(@Inject(KAFKA_PRODUCER) private readonly producer: Producer) {}

  async publish(event: EventEnvelope): Promise<void> {
    // Olay, onu başlatan olayın izinin devamı olur (Jaeger'da tek iz).
    const traceparent = currentTraceparent();
    await this.producer.send({
      topic: topicFor(event.eventType),
      acks: -1,
      messages: [{ key: event.aggregateId, value: JSON.stringify(event), headers: { eventType: event.eventType, ...(traceparent ? { traceparent } : {}) } }],
    });
  }
}
