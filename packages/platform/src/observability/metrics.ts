import { createServer, Server } from 'node:http';
import * as client from '@prometheus-io/client';

/**
 * Prometheus metrikleri (NFR-11). Her servis kendi sürecinde bu kayıt defterini kullanır ve ayrı bir iç portta
 * (varsayılan 9100) /metrics yayınlar; bu port Gateway'e açılmaz, yalnızca Prometheus ağdan okur.
 */
export const registry = new client.Registry();

const SECONDS_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

export const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP isteklerinin süresi (saniye)',
  labelNames: ['method', 'route', 'status'],
  buckets: SECONDS_BUCKETS,
  registers: [registry],
});

export const consumerEvents = new client.Counter({
  name: 'kafka_consumer_events_total',
  help: 'Tüketilen olaylar: processed (işlendi), retried (yeniden denendi), dlq (hata kuyruğuna gitti), invalid (bozuk mesaj)',
  labelNames: ['event_type', 'outcome'],
  registers: [registry],
});

export const consumerDuration = new client.Histogram({
  name: 'kafka_consumer_handler_duration_seconds',
  help: 'Olay işleyicisinin süresi (saniye, yeniden denemeler dahil)',
  labelNames: ['event_type'],
  buckets: SECONDS_BUCKETS,
  registers: [registry],
});

export const outboxPublished = new client.Counter({
  name: 'outbox_published_total',
  help: 'Outbox tablosundan Kafka\'ya yayınlanan olay sayısı',
  registers: [registry],
});

export const outboxFailures = new client.Counter({
  name: 'outbox_publish_failures_total',
  help: 'Başarısız outbox yayın turları (kayıtlar sonraki turda yeniden denenir)',
  registers: [registry],
});

export const circuitState = new client.Gauge({
  name: 'circuit_breaker_state',
  help: 'Devre kesici durumu: 0 kapalı (normal), 1 yarı açık (deneme), 2 açık (çağrı yapılmıyor)',
  labelNames: ['name'],
  registers: [registry],
});

export const circuitRejected = new client.Counter({
  name: 'circuit_breaker_rejected_total',
  help: 'Devre açık olduğu için hiç yapılmadan reddedilen çağrılar',
  labelNames: ['name'],
  registers: [registry],
});

/** Servislerin kendi iş metriklerini ortak kayıt defterine eklemesi için (aynı ad ikinci kez tanımlanırsa mevcut olan döner). */
export function counter(name: string, help: string, labelNames: string[] = []): client.Counter<string> {
  return (registry.getSingleMetric(name) as client.Counter<string> | undefined) ?? new client.Counter<string>({ name, help, labelNames, registers: [registry] });
}

let initialised = false;

/** Varsayılan süreç metriklerini (bellek, olay döngüsü gecikmesi, GC) başlatır ve servis adını etiket yapar. */
export function initMetrics(serviceName: string): void {
  if (initialised) return;
  initialised = true;
  registry.setDefaultLabels({ service: serviceName });
  client.collectDefaultMetrics({ register: registry });
}

/**
 * Değeri her okunuşta hesaplanan gösterge (ör. bekleyen outbox kaydı sayısı). Hesaplama hata verirse
 * metrik güncellenmez; /metrics yanıtı bozulmaz.
 */
export function registerGauge(name: string, help: string, read: () => Promise<number>, labelNames: string[] = []): client.Gauge<string> {
  registry.removeSingleMetric(name); // aynı süreçte birden fazla uygulama kurulursa (testler) en son kayıt geçerlidir
  return new client.Gauge({
    name,
    help,
    labelNames,
    registers: [registry],
    async collect() {
      try {
        this.set(await read());
      } catch {
        /* değer okunamadı: önceki değer kalır */
      }
    },
  });
}

interface MetricsRequest {
  path: string;
  method: string;
  baseUrl: string;
  route?: { path?: unknown };
}
interface MetricsResponse {
  statusCode: number;
  on(event: 'finish', listener: () => void): unknown;
}

/** Express ara katmanı: istek süresini yol şablonuna (/api/shipments/:id) göre kaydeder. Sağlık ve metrik uçları sayılmaz. */
export function httpMetricsMiddleware() {
  return (request: MetricsRequest, response: MetricsResponse, next: () => void): void => {
    if (request.path.startsWith('/health') || request.path === '/metrics') {
      next();
      return;
    }
    const stop = httpRequestDuration.startTimer();
    response.on('finish', () => {
      const route = request.route?.path ? `${request.baseUrl}${request.route.path as string}` : 'bilinmeyen';
      stop({ method: request.method, route, status: String(response.statusCode) });
    });
    next();
  };
}

let server: Server | undefined;

/** /metrics uç noktasını iç portta yayınlar. METRICS_ENABLED=false ise hiçbir şey yapmaz. */
export function startMetricsServer(serviceName: string, port = Number(process.env.METRICS_PORT ?? 9100)): void {
  if (process.env.METRICS_ENABLED === 'false' || server) return;
  initMetrics(serviceName);
  server = createServer((request, response) => {
    if (request.url !== '/metrics') {
      response.writeHead(404).end();
      return;
    }
    registry
      .metrics()
      .then((body) => response.writeHead(200, { 'Content-Type': registry.contentType }).end(body))
      .catch(() => response.writeHead(500).end());
  });
  server.on('error', () => {
    /* port dolu (ör. testlerde): metrikler yayınlanmaz, servis çalışmaya devam eder */
  });
  server.unref();
  server.listen(port);
}
