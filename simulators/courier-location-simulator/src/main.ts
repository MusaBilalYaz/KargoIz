import { createKafka, createLogger, createProducer, EventConsumer, EVENTS, EventEnvelope, intEnv, optionalEnv, registerGauge, startMetricsServer, topicFor, TOPICS } from '@kargo/platform';
import { CourierSimulator, LatLng } from './simulator';

const logger = createLogger('courier-simulator', 'main');

/**
 * Rota servisinden iki nokta arasındaki karayolu çizgisini ister. Servis ya da yol sunucusu yanıt vermezse
 * null döner; kurye o ayakta düz çizgide ilerler (simülasyon durmaz).
 */
function roadPathFrom(baseUrl: string, timeoutMs: number) {
  return async (from: LatLng, to: LatLng): Promise<LatLng[] | null> => {
    const response = await fetch(`${baseUrl}/path`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ points: [from, to] }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { source: string; geometry: [number, number][] };
    return body.source === 'ROAD' ? body.geometry.map(([lat, lng]) => ({ lat, lng })) : null;
  };
}

async function main(): Promise<void> {
  startMetricsServer('courier-simulator');
  const kafka = createKafka('courier-simulator');
  const producer = createProducer(kafka);
  await producer.connect();

  const simulator = new CourierSimulator(
    async (event: EventEnvelope) => {
      await producer.send({ topic: topicFor(event.eventType), acks: -1, messages: [{ key: event.aggregateId, value: JSON.stringify(event), headers: { eventType: event.eventType } }] });
    },
    {
      speedKmh: intEnv('SIM_SPEED_KMH', 30),
      speedFactor: intEnv('SIM_SPEED_FACTOR', 8),
      tickSeconds: intEnv('SIM_TICK_SECONDS', 3),
      maxEventAgeHours: intEnv('SIM_MAX_EVENT_AGE_HOURS', 12),
    },
    Date.now,
    roadPathFrom(optionalEnv('ROUTE_SERVICE_URL', 'http://route-service:3000'), intEnv('ROUTE_TIMEOUT_MS', 4000)),
  );

  registerGauge('simulator_active_couriers', 'Simülatörün hareket ettirdiği kurye sayısı', async () => simulator.activeCouriers);

  // Geçmiş olaylar baştan okunur; kuryelerin güncel durumu çıkana kadar konum yayınlanmaz.
  const consumer = new EventConsumer(kafka, producer, { serviceName: 'courier-simulator', topics: [TOPICS.dispatch], logger });
  for (const type of [EVENTS.ShipmentOutForDelivery, EVENTS.ShipmentDelivered, EVENTS.DeliveryFailed, EVENTS.ShipmentReturnInitiated]) {
    consumer.on(type, async (event) => simulator.onEvent(event));
  }
  await consumer.start();

  const warmupMs = intEnv('SIM_WARMUP_SECONDS', 8) * 1000;
  const tickMs = intEnv('SIM_TICK_SECONDS', 3) * 1000;
  logger.info({ warmupMs, tickMs, mode: optionalEnv('NODE_ENV', 'development') }, 'Kurye simülatörü başladı');

  let running = false;
  setTimeout(() => {
    setInterval(() => {
      if (running) return;
      running = true;
      simulator
        .tick()
        .catch((error) => logger.warn({ err: String(error) }, 'Konum yayını başarısız, sonraki turda denenecek'))
        .finally(() => {
          running = false;
        });
    }, tickMs);
  }, warmupMs);

  const shutdown = async (): Promise<void> => {
    await consumer.stop();
    await producer.disconnect();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}

main().catch((error) => {
  logger.error({ err: String(error) }, 'Simülatör başlatılamadı');
  process.exit(1);
});
