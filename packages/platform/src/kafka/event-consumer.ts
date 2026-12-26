import type { Consumer, EachMessagePayload, IHeaders, Kafka, Producer } from 'kafkajs';
import { dlqTopic } from '../events/catalog';
import { EventEnvelope, parseEnvelope } from '../events/envelope';
import { consumerDuration, consumerEvents } from '../observability/metrics';
import { withConsumerSpan } from '../observability/trace';
import { retry } from '../resilience/retry';

export interface EventContext {
  topic: string;
  partition: number;
  offset: string;
  traceparent?: string;
}

export type EventHandler = (event: EventEnvelope, context: EventContext) => Promise<void>;

export interface EventConsumerLogger {
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
}

export interface EventConsumerOptions {
  /** Servis adı: tüketici grubu ve hata kuyruğu adı bundan türetilir (ör. notification). */
  serviceName: string;
  topics: string[];
  /** Başarısız işleyicinin yeniden denenmeden önceki bekleme süreleri (rapor 5.3: 3 deneme). */
  retryDelaysMs?: number[];
  logger?: EventConsumerLogger;
}

const headerValue = (headers: IHeaders | undefined, name: string): string | undefined => {
  const value = headers?.[name];
  if (value === undefined) return undefined;
  const single = Array.isArray(value) ? value[0] : value;
  return single?.toString();
};

const silentLogger: EventConsumerLogger = { info: () => {}, warn: () => {}, error: () => {} };

/**
 * Kafka tüketicisi sarmalayıcısı.
 * - Her olay türü için bir işleyici kaydedilir; tanınmayan türler sessizce atlanır.
 * - İşleyici hata verirse artan bekleme süreleriyle yeniden denenir.
 * - Hâlâ işlenemeyen veya bozuk mesajlar servisin hata kuyruğuna (DLQ) aktarılır ve
 *   ofset ilerler; tek bir zehirli mesaj bölümdeki diğer mesajları bloke etmez.
 */
export class EventConsumer {
  private readonly handlers = new Map<string, EventHandler>();
  private readonly consumer: Consumer;
  private readonly logger: EventConsumerLogger;
  private readonly retryDelaysMs: number[];

  constructor(
    kafka: Pick<Kafka, 'consumer'>,
    private readonly dlqProducer: Pick<Producer, 'send'>,
    private readonly options: EventConsumerOptions,
  ) {
    this.consumer = kafka.consumer({ groupId: `${options.serviceName}-service` });
    this.logger = options.logger ?? silentLogger;
    this.retryDelaysMs = options.retryDelaysMs ?? [200, 1000, 5000];
  }

  on(eventType: string, handler: EventHandler): this {
    this.handlers.set(eventType, handler);
    return this;
  }

  async start(): Promise<void> {
    await this.consumer.connect();
    await this.consumer.subscribe({ topics: this.options.topics, fromBeginning: true });
    await this.consumer.run({ eachMessage: (payload) => this.handleMessage(payload) });
    this.logger.info({ topics: this.options.topics }, 'Kafka tüketicisi başladı');
  }

  async stop(): Promise<void> {
    await this.consumer.disconnect();
  }

  /** Testlerde doğrudan çağrılabilmesi için ayrı tutulmuştur. */
  async handleMessage({ topic, partition, message }: EachMessagePayload): Promise<void> {
    const context: EventContext = {
      topic,
      partition,
      offset: message.offset,
      traceparent: headerValue(message.headers, 'traceparent'),
    };

    let event: EventEnvelope;
    try {
      event = parseEnvelope(message.value);
    } catch (error) {
      consumerEvents.inc({ event_type: 'unknown', outcome: 'invalid' });
      await this.sendToDlq(message.key, message.value, context, error, 'unknown');
      return;
    }

    const handler = this.handlers.get(event.eventType);
    if (!handler) return;

    const stopTimer = consumerDuration.startTimer({ event_type: event.eventType });
    try {
      // İşleyici, olayı üreten isteğin izine bağlı bir kesit içinde çalışır (Jaeger'da tek iz).
      await withConsumerSpan(
        `process ${event.eventType}`,
        context.traceparent,
        { 'messaging.system': 'kafka', 'messaging.destination.name': topic, 'messaging.consumer.group': `${this.options.serviceName}-service`, 'kargo.event_id': event.eventId },
        () =>
          retry(() => handler(event, context), {
            delaysMs: this.retryDelaysMs,
            onRetry: (error, attempt) => {
              consumerEvents.inc({ event_type: event.eventType, outcome: 'retried' });
              this.logger.warn(
                { eventId: event.eventId, eventType: event.eventType, attempt, err: describe(error) },
                'Olay işlenemedi, yeniden denenecek',
              );
            },
          }),
      );
      consumerEvents.inc({ event_type: event.eventType, outcome: 'processed' });
    } catch (error) {
      consumerEvents.inc({ event_type: event.eventType, outcome: 'dlq' });
      await this.sendToDlq(message.key, message.value, context, error, event.eventType, event.eventId);
    } finally {
      stopTimer();
    }
  }

  private async sendToDlq(
    key: Buffer | null,
    value: Buffer | null,
    context: EventContext,
    error: unknown,
    eventType: string,
    eventId?: string,
  ): Promise<void> {
    const topic = dlqTopic(this.options.serviceName);
    this.logger.error(
      { eventId, eventType, sourceTopic: context.topic, offset: context.offset, err: describe(error), dlq: topic },
      'Olay hata kuyruğuna aktarıldı',
    );
    await this.dlqProducer.send({
      topic,
      messages: [
        {
          key,
          value,
          headers: {
            eventType,
            sourceTopic: context.topic,
            sourcePartition: String(context.partition),
            sourceOffset: context.offset,
            error: describe(error).slice(0, 500),
            ...(context.traceparent ? { traceparent: context.traceparent } : {}),
          },
        },
      ],
    });
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
