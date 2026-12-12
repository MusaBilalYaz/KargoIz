export class TimeoutError extends Error {
  constructor(public readonly timeoutMs: number) {
    super(`İşlem ${timeoutMs} ms içinde tamamlanmadı`);
    this.name = 'TimeoutError';
  }
}

/**
 * İşlemi süre sınırıyla çalıştırır. İşleme bir AbortSignal verilir;
 * HTTP istemcisi bu sinyali kullanarak yarım kalan isteği iptal eder.
 */
export async function withTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new TimeoutError(timeoutMs));
    }, timeoutMs);
  });
  try {
    return await Promise.race([operation(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
