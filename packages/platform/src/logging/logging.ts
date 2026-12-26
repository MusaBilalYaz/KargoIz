import { randomUUID } from 'node:crypto';
import type { DynamicModule } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import pino from 'pino';
import { activeTraceIds } from '../observability/trace';

/** Loglara asla yazılmaması gereken alanlar (rapor 5.5: kart verisi, belirteçler, şifreler). */
export const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.body.password',
  'req.body.cardNumber',
  'req.body.cvc',
  'password',
  'cardNumber',
  'cvc',
  'refreshToken',
];

const level = () => process.env.LOG_LEVEL ?? 'info';

/**
 * HTTP istekleri için yapılandırılmış JSON log modülü. Her log satırı servis adını ve
 * iz kimliğini taşır; Loki'de servis ve iz kimliğine göre aranabilir (NFR-11).
 */
export function loggingModule(serviceName: string): DynamicModule {
  return LoggerModule.forRoot({
    pinoHttp: {
      name: serviceName,
      level: level(),
      // Seviye sayı yerine ad olarak yazılır (info, warn, error); Loki'de etiket olarak okunur.
      formatters: { level: (label: string) => ({ level: label }) },
      redact: { paths: REDACTED_PATHS, censor: '[gizlendi]' },
      genReqId: (req) => (req.headers['x-request-id'] as string | undefined) ?? randomUUID(),
      // Etkin iz varsa trace_id ve span_id her log satırına eklenir; Grafana'da log ile iz birbirine bağlanır.
      mixin: () => activeTraceIds(),
      customProps: (req) => {
        const traceparent = req.headers['traceparent'];
        const traceId = typeof traceparent === 'string' ? traceparent.split('-')[1] : undefined;
        return traceId ? { traceId } : {};
      },
      autoLogging: { ignore: (req) => req.url?.startsWith('/health') ?? false },
    },
  });
}

/** HTTP bağlamı dışındaki işler (Kafka tüketicisi, zamanlayıcı, outbox) için logger. */
export function createLogger(serviceName: string, component?: string): pino.Logger {
  return pino({
    name: serviceName,
    level: level(),
    formatters: { level: (label: string) => ({ level: label }) },
    redact: { paths: REDACTED_PATHS, censor: '[gizlendi]' },
    base: component ? { component } : undefined,
    mixin: () => activeTraceIds(),
  });
}
