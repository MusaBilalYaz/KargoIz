import { circuitRejected, circuitState } from '../observability/metrics';

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export class CircuitOpenError extends Error {
  constructor(public readonly circuitName: string) {
    super(`${circuitName} devresi açık; çağrı yapılmadı`);
    this.name = 'CircuitOpenError';
  }
}

export interface CircuitBreakerOptions {
  name: string;
  /** Art arda bu kadar hata olursa devre açılır. */
  failureThreshold?: number;
  /** Devre açıldıktan sonra deneme çağrısına izin verilmeden önce beklenen süre. */
  resetTimeoutMs?: number;
  onStateChange?: (from: CircuitState, to: CircuitState, name: string) => void;
  /** Test için saat enjeksiyonu. */
  now?: () => number;
}

/**
 * Devre kesici (rapor 5.4, NFR-04).
 * CLOSED: çağrılar normal geçer, art arda hatalar sayılır.
 * OPEN: çağrılar hiç yapılmadan CircuitOpenError ile reddedilir; çağıran geri dönüş yolunu kullanır.
 * HALF_OPEN: bekleme süresi dolunca tek bir deneme çağrısı geçer; başarılıysa devre kapanır.
 */
export class CircuitBreaker {
  private state: CircuitState = 'CLOSED';
  private consecutiveFailures = 0;
  private openedAt = 0;
  private trialInFlight = false;
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;
  private readonly now: () => number;

  constructor(private readonly options: CircuitBreakerOptions) {
    this.failureThreshold = options.failureThreshold ?? 5;
    this.resetTimeoutMs = options.resetTimeoutMs ?? 10_000;
    this.now = options.now ?? Date.now;
    circuitState.set({ name: options.name }, 0);
  }

  get currentState(): CircuitState {
    if (this.state === 'OPEN' && this.now() - this.openedAt >= this.resetTimeoutMs) {
      this.transition('HALF_OPEN');
    }
    return this.state;
  }

  // Devre açıkken çağrı hiç yapılmaz; yarı açıkken aynı anda yalnızca bir deneme isteği geçer.
  // Başarı devreyi kapatır, hata sayacı artırır.
  async execute<T>(operation: () => Promise<T>): Promise<T> {
    const state = this.currentState;
    if (state === 'OPEN' || (state === 'HALF_OPEN' && this.trialInFlight)) {
      circuitRejected.inc({ name: this.options.name });
      throw new CircuitOpenError(this.options.name);
    }
    if (state === 'HALF_OPEN') this.trialInFlight = true;
    try {
      const result = await operation();
      this.onSuccess();
      return result;
    } catch (error) {
      this.onFailure();
      throw error;
    } finally {
      this.trialInFlight = false;
    }
  }

  private onSuccess(): void {
    this.consecutiveFailures = 0;
    if (this.state !== 'CLOSED') this.transition('CLOSED');
  }

  private onFailure(): void {
    this.consecutiveFailures += 1;
    if (this.state === 'HALF_OPEN' || this.consecutiveFailures >= this.failureThreshold) {
      this.openedAt = this.now();
      this.transition('OPEN');
    }
  }

  private transition(to: CircuitState): void {
    if (this.state === to) return;
    const from = this.state;
    this.state = to;
    circuitState.set({ name: this.options.name }, to === 'CLOSED' ? 0 : to === 'HALF_OPEN' ? 1 : 2);
    this.options.onStateChange?.(from, to, this.options.name);
  }
}
