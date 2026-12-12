import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { intEnv } from '@kargo/platform';
import { PaymentsService } from './payments.service';

/**
 * Yanıtı alınamamış ödemeleri düzenli aralıklarla sağlayıcıya sorar (NFR-06).
 * Müşteri sayfayı kapatsa ya da servis yeniden başlasa bile "işleniyor" durumunda takılı kalan ödeme sonuçlanır.
 */
@Injectable()
export class PaymentReconciliationJob implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(PaymentReconciliationJob.name);
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(private readonly payments: PaymentsService) {}

  onApplicationBootstrap(): void {
    if (process.env.RECONCILIATION_DISABLED === 'true') return;
    const intervalMs = intEnv('RECONCILIATION_INTERVAL_SECONDS', 10) * 1000;
    this.timer = setInterval(() => void this.run(), intervalMs);
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      // Normal bir ödeme isteği en fazla sağlayıcı zaman aşımı kadar sürer; ondan eskiler takılmış sayılır
      const recovered = await this.payments.reconcileStuckPayments(intEnv('RECONCILIATION_AFTER_SECONDS', 15));
      if (recovered > 0) this.logger.log(`${recovered} yarım kalan ödeme sonuçlandırıldı`);
    } catch (error) {
      this.logger.error({ err: error }, 'Ödeme mutabakat görevi başarısız');
    } finally {
      this.running = false;
    }
  }
}
