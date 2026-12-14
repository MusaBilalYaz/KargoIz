import {
  DynamicModule,
  Global,
  Inject,
  Injectable,
  Logger,
  Module,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  Provider,
} from '@nestjs/common';
import type { Kafka, Producer } from 'kafkajs';
import { DataSource, IsNull } from 'typeorm';
import { createKafka, createProducer } from '../kafka/kafka';
import { registerGauge } from '../observability/metrics';
import { OutboxMessage } from '../outbox/outbox-message.entity';
import { OutboxPublisher } from '../outbox/outbox';

export const KAFKA = Symbol('KAFKA');
export const KAFKA_PRODUCER = Symbol('KAFKA_PRODUCER');
export const SERVICE_NAME = Symbol('SERVICE_NAME');

/** Uygulama ayağa kalkınca outbox yayıncısını başlatır, kapanırken durdurur. */
@Injectable()
class OutboxRunner implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('OutboxPublisher');
  private publisher: OutboxPublisher | undefined;

  constructor(
    private readonly dataSource: DataSource,
    @Inject(KAFKA_PRODUCER) private readonly producer: Producer,
  ) {}

  onApplicationBootstrap(): void {
    // Yayınlanmayı bekleyen olay sayısı: sürekli artıyorsa Kafka'ya ulaşılamıyor demektir.
    registerGauge('outbox_pending_messages', 'Outbox tablosunda yayınlanmayı bekleyen olay sayısı', () =>
      this.dataSource.getRepository(OutboxMessage).count({ where: { sentAt: IsNull() } }),
    );
    this.publisher = new OutboxPublisher(this.dataSource, this.producer, {
      onError: (error) => this.logger.warn({ err: error }, 'Outbox yayını başarısız, yeniden denenecek'),
    });
    this.publisher.start();
  }

  onApplicationShutdown(): void {
    this.publisher?.stop();
  }
}

@Injectable()
class ProducerLifecycle implements OnApplicationShutdown {
  constructor(@Inject(KAFKA_PRODUCER) private readonly producer: Producer) {}

  async onApplicationShutdown(): Promise<void> {
    await this.producer.disconnect();
  }
}

export interface MessagingOptions {
  serviceName: string;
  /** Servis ilişkisel veritabanı ve outbox tablosu kullanıyorsa true (varsayılan). */
  outbox?: boolean;
}

/**
 * Kafka istemcisini, idempotent üreticiyi ve (isteğe bağlı) outbox yayıncısını sağlayan
 * global modül. Servisler yalnızca MessagingModule.forRoot({ serviceName }) ekler.
 */
@Global()
@Module({})
export class MessagingModule {
  static forRoot(options: MessagingOptions): DynamicModule {
    const providers: Provider[] = [
      { provide: SERVICE_NAME, useValue: options.serviceName },
      { provide: KAFKA, useFactory: (): Kafka => createKafka(`${options.serviceName}-service`) },
      {
        provide: KAFKA_PRODUCER,
        inject: [KAFKA],
        useFactory: async (kafka: Kafka): Promise<Producer> => {
          const producer = createProducer(kafka);
          await producer.connect();
          return producer;
        },
      },
      ProducerLifecycle,
    ];
    if (options.outbox !== false) providers.push(OutboxRunner);
    return {
      module: MessagingModule,
      providers,
      exports: [KAFKA, KAFKA_PRODUCER, SERVICE_NAME],
    };
  }
}
