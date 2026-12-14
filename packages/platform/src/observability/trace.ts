import { context, propagation, ROOT_CONTEXT, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';

/**
 * İz bağlamı yardımcıları. @opentelemetry/api, SDK başlatılmadığında hiçbir şey yapmaz (testlerde ve
 * OTEL_EXPORTER_OTLP_ENDPOINT verilmediğinde); bu nedenle çağrılar her yerde güvenle yapılabilir.
 */

/** Etkin isteğin W3C traceparent değeri; yoksa null. Outbox kaydına yazılır ve Kafka başlığıyla taşınır. */
export function currentTraceparent(): string | null {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  return carrier.traceparent ?? null;
}

/** Logların iz ile ilişkilendirilmesi için etkin iz ve kesit kimliği. */
export function activeTraceIds(): { trace_id?: string; span_id?: string } {
  const span = trace.getActiveSpan();
  if (!span) return {};
  const { traceId, spanId } = span.spanContext();
  return { trace_id: traceId, span_id: spanId };
}

/**
 * Kafka'dan gelen bir olayın işlenmesini, üreticinin izine bağlı bir "tüketici kesiti" içinde çalıştırır.
 * Olay, üreticinin HTTP isteğiyle aynı izde görünür; işleyicinin açtığı veritabanı sorguları ve yeni outbox
 * kayıtları da bu kesitin altında kalır, böylece zincir servisler arasında kopmadan sürer.
 */
export async function withConsumerSpan<T>(
  name: string,
  traceparent: string | undefined,
  attributes: Record<string, string | number>,
  work: () => Promise<T>,
): Promise<T> {
  const parent = traceparent ? propagation.extract(ROOT_CONTEXT, { traceparent }) : context.active();
  return trace.getTracer('kargo-platform').startActiveSpan(name, { kind: SpanKind.CONSUMER, attributes }, parent, async (span) => {
    try {
      return await work();
    } catch (error) {
      span.recordException(error as Error);
      span.setStatus({ code: SpanStatusCode.ERROR, message: (error as Error).message });
      throw error;
    } finally {
      span.end();
    }
  });
}
