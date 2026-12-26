import { randomUUID } from 'node:crypto';

/**
 * Kafka'daki her mesajın taşıdığı ortak zarf (rapor 3.4).
 * eventId idempotent tüketim için, aggregateId bölümleme anahtarı için kullanılır.
 */
export interface EventEnvelope<P = Record<string, unknown>> {
  eventId: string;
  eventType: string;
  version: number;
  occurredAt: string;
  aggregateId: string;
  payload: P;
}

export class InvalidEventError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidEventError';
  }
}

export function createEvent<P>(
  eventType: string,
  aggregateId: string,
  payload: P,
  version = 1,
): EventEnvelope<P> {
  return {
    eventId: randomUUID(),
    eventType,
    version,
    occurredAt: new Date().toISOString(),
    aggregateId,
    payload,
  };
}

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

/** Kafka'dan gelen ham mesajı doğrular; bozuk mesajlar hata kuyruğuna gider. */
export function parseEnvelope(raw: Buffer | string | null | undefined): EventEnvelope {
  if (raw === null || raw === undefined) {
    throw new InvalidEventError('Mesaj gövdesi boş');
  }
  let data: unknown;
  try {
    data = JSON.parse(raw.toString());
  } catch {
    throw new InvalidEventError('Mesaj gövdesi geçerli JSON değil');
  }
  if (typeof data !== 'object' || data === null) {
    throw new InvalidEventError('Mesaj gövdesi bir nesne değil');
  }
  const candidate = data as Partial<EventEnvelope>;
  for (const field of ['eventId', 'eventType', 'occurredAt', 'aggregateId'] as const) {
    if (!isNonEmptyString(candidate[field])) {
      throw new InvalidEventError(`Zarf alanı eksik veya geçersiz: ${field}`);
    }
  }
  if (typeof candidate.version !== 'number') {
    throw new InvalidEventError('Zarf alanı eksik veya geçersiz: version');
  }
  if (typeof candidate.payload !== 'object' || candidate.payload === null) {
    throw new InvalidEventError('Zarf alanı eksik veya geçersiz: payload');
  }
  return candidate as EventEnvelope;
}
