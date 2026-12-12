import { Kafka, logLevel, Partitioners } from 'kafkajs';
import type { Producer } from 'kafkajs';

export function createKafka(clientId: string, brokers = process.env.KAFKA_BROKERS ?? 'kafka:9092'): Kafka {
  return new Kafka({
    clientId,
    brokers: brokers.split(',').map((broker) => broker.trim()),
    logLevel: logLevel.WARN,
    retry: { initialRetryTime: 300, retries: 10 },
  });
}

/**
 * Idempotent üretici: ağ hatasından sonra yeniden gönderilen mesaj, broker tarafından
 * ikinci kez yazılmaz. Aynı anahtarlı mesajlar aynı bölüme gider (sıra korunur).
 */
export function createProducer(kafka: Kafka): Producer {
  return kafka.producer({
    idempotent: true,
    maxInFlightRequests: 1,
    createPartitioner: Partitioners.DefaultPartitioner,
  });
}
