import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppError, CircuitBreaker, CircuitOpenError, retry, withTimeout } from '@kargo/platform';
import { SHIPMENT_CONFIG, ShipmentConfig } from '../config';

/** Fiyat ve Ödeme servisinin teklif yanıtından bu servisin kullandığı alanlar. */
export interface QuoteSnapshot {
  quoteId: string;
  originCity: string;
  destinationCity: string;
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  desi: number;
  netAmount: number;
  vatAmount: number;
  totalAmount: number;
  expired: boolean;
}

export const BILLING_CLIENT = Symbol('BILLING_CLIENT');

export interface BillingClient {
  getQuote(quoteId: string): Promise<QuoteSnapshot>;
}

class RetryableError extends Error {}

/**
 * Servisler arası iki senkron çağrıdan biri (rapor 5.3): gönderi oluşturulurken teklif doğrulanır.
 * 2 sn zaman aşımı, 2 yeniden deneme ve devre kesici kullanılır (NFR-04). Fiyat ve Ödeme servisi
 * yanıt vermezse gönderi oluşturulmaz; çağıran 503 alır ve tekrar dener.
 */
@Injectable()
export class HttpBillingClient implements BillingClient {
  private readonly logger = new Logger('BillingClient');
  private readonly breaker = new CircuitBreaker({
    name: 'billing-service',
    failureThreshold: 5,
    resetTimeoutMs: 15_000,
    onStateChange: (from, to) => this.logger.warn(`Devre kesici durumu: ${from} -> ${to}`),
  });

  constructor(@Inject(SHIPMENT_CONFIG) private readonly config: ShipmentConfig) {}

  async getQuote(quoteId: string): Promise<QuoteSnapshot> {
    try {
      // İş kuralı hataları (ör. teklif yok) servisin sağlıklı olduğunu gösterir; devre kesici
      // yalnızca zaman aşımı ve ağ hatalarını saysın diye bunlar değer olarak taşınır.
      const outcome = await this.breaker.execute(async () => {
        try {
          return { quote: await retry(() => this.fetchQuote(quoteId), { delaysMs: [200, 500], shouldRetry: (e) => !(e instanceof AppError) }) };
        } catch (error) {
          if (error instanceof AppError) return { error };
          throw error;
        }
      });
      if ('error' in outcome) throw outcome.error;
      return outcome.quote;
    } catch (error) {
      if (error instanceof AppError) throw error;
      const reason = error instanceof CircuitOpenError ? 'devre açık' : String((error as Error).message);
      this.logger.warn(`Fiyat ve Ödeme servisine ulaşılamadı (${reason})`);
      throw AppError.unavailable('BILLING_UNAVAILABLE', 'Ücret teklifi şu an doğrulanamıyor; lütfen biraz sonra tekrar deneyin');
    }
  }

  private fetchQuote(quoteId: string): Promise<QuoteSnapshot> {
    return withTimeout(async (signal) => {
      const response = await fetch(`${this.config.billingUrl}/api/quotes/${encodeURIComponent(quoteId)}`, { signal });
      if (response.status === 404 || response.status === 400) {
        throw AppError.badRequest('QUOTE_NOT_FOUND', 'Ücret teklifi bulunamadı');
      }
      if (!response.ok) throw new RetryableError(`HTTP ${response.status}`);
      return (await response.json()) as QuoteSnapshot;
    }, this.config.billingTimeoutMs);
  }
}
