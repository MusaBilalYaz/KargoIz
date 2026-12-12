export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export interface RetryOptions {
  /** Her denemeden önce beklenecek süreler; uzunluğu kadar yeniden deneme yapılır. */
  delaysMs: number[];
  /** false dönerse hata beklemeden yukarı fırlatılır (örneğin 4xx yanıtlar). */
  shouldRetry?: (error: unknown) => boolean;
  onRetry?: (error: unknown, attempt: number) => void;
}

/**
 * İşlemi en fazla 1 + delaysMs.length kez dener. Artan bekleme süreleri
 * (ör. [200, 1000, 5000]) geçici hataların düzelmesine zaman tanır.
 */
export async function retry<T>(operation: () => Promise<T>, options: RetryOptions): Promise<T> {
  const { delaysMs, shouldRetry = () => true, onRetry } = options;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      const delay = delaysMs[attempt];
      if (delay === undefined || !shouldRetry(error)) throw error;
      onRetry?.(error, attempt + 1);
      await sleep(delay);
    }
  }
}
