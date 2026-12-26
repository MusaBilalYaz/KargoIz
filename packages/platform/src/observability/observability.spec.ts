import { context, propagation, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { EventConsumer } from '../kafka/event-consumer';
import { EVENTS } from '../events/catalog';
import { createEvent } from '../events/envelope';
import { CircuitBreaker } from '../resilience/circuit-breaker';
import { activeTraceIds, currentTraceparent, withConsumerSpan } from './trace';
import { consumerEvents, httpMetricsMiddleware, registerGauge, registry } from './metrics';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

beforeAll(() => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  trace.setGlobalTracerProvider(provider);
});

beforeEach(() => exporter.reset());
afterAll(async () => {
  await provider.shutdown();
});

const metricValue = async (name: string, labels: Record<string, string> = {}): Promise<number> => {
  const metric = (await registry.getMetricsAsJSON()).find((m) => m.name === name);
  const entry = (metric?.values as { value: number; labels: Record<string, string> }[] | undefined)?.find((v) =>
    Object.entries(labels).every(([key, value]) => v.labels[key] === value),
  );
  return entry?.value ?? 0;
};

// Dağıtık izleme: iz bilgisi Kafka başlığıyla taşınır, tüketici üreticinin izini sürdürür.
describe('iz bağlamı', () => {
  it('etkin kesit yokken traceparent null, log alanları boştur', () => {
    expect(currentTraceparent()).toBeNull();
    expect(activeTraceIds()).toEqual({});
  });

  it('etkin kesitin traceparent değeri ve log alanları üretilir', () => {
    trace.getTracer('test').startActiveSpan('istek', (span) => {
      const header = currentTraceparent() as string;
      const ids = activeTraceIds();
      expect(header).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/);
      expect(header.split('-')[1]).toBe(span.spanContext().traceId);
      expect(ids.trace_id).toBe(span.spanContext().traceId);
      expect(ids.span_id).toBe(span.spanContext().spanId);
      span.end();
    });
  });

  it('tüketici kesiti, üreticinin izinin devamı olur ve içindeki yeni olaylar aynı izi taşır', async () => {
    let producerTrace = '';
    let producerHeader = '';
    trace.getTracer('test').startActiveSpan('POST /api/shipments', (span) => {
      producerHeader = currentTraceparent() as string;
      producerTrace = span.spanContext().traceId;
      span.end();
    });

    let nested: string | null = null;
    await withConsumerSpan('process ShipmentCreated', producerHeader, { 'kargo.event_id': 'e1' }, async () => {
      nested = currentTraceparent(); // işleyicinin outbox'a yazacağı traceparent
    });

    expect((nested as unknown as string).split('-')[1]).toBe(producerTrace);
    const consumerSpan = exporter.getFinishedSpans().find((s) => s.name === 'process ShipmentCreated');
    expect(consumerSpan?.spanContext().traceId).toBe(producerTrace);
    expect(consumerSpan?.parentSpanContext?.spanId).toBe(producerHeader.split('-')[2]);
  });

  it('traceparent yoksa kesit yeni iz başlatır; hata kesitte kaydedilir ve yeniden fırlatılır', async () => {
    await expect(withConsumerSpan('process X', undefined, {}, async () => Promise.reject(new Error('patladı')))).rejects.toThrow('patladı');
    const span = exporter.getFinishedSpans().find((s) => s.name === 'process X');
    expect(span?.status.code).toBe(2);
    expect(span?.events.some((e) => e.name === 'exception')).toBe(true);
  });
});

describe('metrikler', () => {
  it('devre kesici durumunu ve reddedilen çağrıları yansıtır', async () => {
    const breaker = new CircuitBreaker({ name: 'test-devre', failureThreshold: 2, resetTimeoutMs: 60_000 });
    expect(await metricValue('circuit_breaker_state', { name: 'test-devre' })).toBe(0);
    for (let i = 0; i < 2; i += 1) await expect(breaker.execute(async () => Promise.reject(new Error('x')))).rejects.toThrow();
    expect(await metricValue('circuit_breaker_state', { name: 'test-devre' })).toBe(2);
    await expect(breaker.execute(async () => 1)).rejects.toThrow(/devresi açık/);
    expect(await metricValue('circuit_breaker_rejected_total', { name: 'test-devre' })).toBe(1);
  });

  it('HTTP süresi yol şablonuna göre kaydedilir; sağlık uçları sayılmaz', async () => {
    const middleware = httpMetricsMiddleware();
    const run = (path: string, route?: string) => {
      let finish: () => void = () => undefined;
      middleware({ path, method: 'GET', baseUrl: '', route: route ? { path: route } : undefined }, { statusCode: 200, on: (_e, cb) => void (finish = cb) }, () => undefined);
      finish();
    };
    run('/api/shipments/abc-123', '/api/shipments/:id');
    run('/health/live', '/health/live');
    const metric = (await registry.getMetricsAsJSON()).find((m) => m.name === 'http_request_duration_seconds');
    const labels = (metric?.values as { labels: Record<string, string> }[]).map((v) => v.labels.route);
    expect(labels).toContain('/api/shipments/:id');
    expect(labels).not.toContain('/health/live');
  });

  it('hesaplanan gösterge her okunuşta güncellenir; hata verirse metrik bozulmaz', async () => {
    let value = 3;
    registerGauge('test_gauge', 'deneme', async () => value);
    expect(await metricValue('test_gauge')).toBe(3);
    value = 7;
    expect(await metricValue('test_gauge')).toBe(7);
    registerGauge('test_gauge', 'deneme', async () => Promise.reject(new Error('veritabanı yok')));
    await expect(registry.metrics()).resolves.toContain('test_gauge');
  });
});

describe('EventConsumer gözlemi', () => {
  const fakeKafka = { consumer: () => ({ connect: async () => undefined, subscribe: async () => undefined, run: async () => undefined, disconnect: async () => undefined }) };

  const message = (event: unknown, headers: Record<string, string> = {}) =>
    ({ topic: 'shipment.events', partition: 0, message: { key: Buffer.from('k'), value: Buffer.from(JSON.stringify(event)), offset: '1', headers } }) as never;

  it('işlenen, yeniden denenen ve hata kuyruğuna giden olayları sayar; işleyici üreticinin izinde çalışır', async () => {
    const sent: unknown[] = [];
    const consumer = new EventConsumer(fakeKafka as never, { send: async (m: unknown) => void sent.push(m) } as never, {
      serviceName: 'obs-test',
      topics: ['shipment.events'],
      retryDelaysMs: [1],
    });
    let seenTrace = '';
    consumer.on(EVENTS.PaymentCompleted, async () => {
      seenTrace = (currentTraceparent() as string).split('-')[1];
    });
    let calls = 0;
    consumer.on(EVENTS.ShipmentCancelled, async () => {
      calls += 1;
      throw new Error('hep başarısız');
    });

    const header = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';
    await consumer.handleMessage(message(createEvent(EVENTS.PaymentCompleted, 'a1', {}), { traceparent: header }));
    expect(seenTrace).toBe('0af7651916cd43dd8448eb211c80319c');
    expect(await metricValue('kafka_consumer_events_total', { event_type: EVENTS.PaymentCompleted, outcome: 'processed' })).toBe(1);

    await consumer.handleMessage(message(createEvent(EVENTS.ShipmentCancelled, 'a2', {})));
    expect(calls).toBe(2);
    expect(await metricValue('kafka_consumer_events_total', { event_type: EVENTS.ShipmentCancelled, outcome: 'retried' })).toBe(1);
    expect(await metricValue('kafka_consumer_events_total', { event_type: EVENTS.ShipmentCancelled, outcome: 'dlq' })).toBe(1);
    expect(sent).toHaveLength(1);
    void consumerEvents;
  });
});
