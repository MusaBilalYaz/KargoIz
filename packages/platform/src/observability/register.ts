/**
 * OpenTelemetry başlatıcısı. Servisler `node --require @kargo/platform/dist/observability/register.js dist/main.js`
 * ile (Dockerfile'daki NODE_OPTIONS) çalışır; böylece http, pg, mongodb ve ioredis kütüphaneleri yüklenmeden
 * önce izleme takılır. OTEL_EXPORTER_OTLP_ENDPOINT verilmezse hiçbir şey yapılmaz.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { IORedisInstrumentation } from '@opentelemetry/instrumentation-ioredis';
import { MongoDBInstrumentation } from '@opentelemetry/instrumentation-mongodb';
import { NestInstrumentation } from '@opentelemetry/instrumentation-nestjs-core';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { NodeSDK } from '@opentelemetry/sdk-node';

function serviceName(): string {
  if (process.env.OTEL_SERVICE_NAME) return process.env.OTEL_SERVICE_NAME;
  try {
    const name = (JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { name?: string }).name;
    if (name) return name.replace(/^@kargo\//, '');
  } catch {
    /* package.json okunamadı */
  }
  return 'kargo-servis';
}

if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT && process.env.OTEL_SDK_DISABLED !== 'true') {
  const sdk = new NodeSDK({
    resource: resourceFromAttributes({ 'service.name': serviceName(), 'service.namespace': 'kargoiz' }),
    traceExporter: new OTLPTraceExporter(),
    instrumentations: [
      new HttpInstrumentation({
        // Sağlık ve metrik çağrıları iz kalabalığı yaratır; izlenmez.
        ignoreIncomingRequestHook: (request) => /^\/(health|metrics)/.test(request.url ?? ''),
      }),
      new ExpressInstrumentation(),
      new NestInstrumentation(),
      // Veritabanı ve önbellek çağrıları yalnızca bir istek ya da olay işlemenin içinde izlenir. Böylece arka plandaki
      // outbox yoklaması, bağlantı havuzu ve sağlık denetimi sorguları Jaeger'ı tek kesitlik izlerle doldurmaz.
      new PgInstrumentation({ requireParentSpan: true }),
      new MongoDBInstrumentation({ requireParentSpan: true }),
      new IORedisInstrumentation({ requireParentSpan: true }),
      new UndiciInstrumentation(),
    ],
  });
  sdk.start();
  const stop = (): void => {
    void sdk.shutdown().catch(() => undefined);
  };
  process.once('SIGTERM', stop);
}
