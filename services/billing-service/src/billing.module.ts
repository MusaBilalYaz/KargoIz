import { Module } from '@nestjs/common';
import { BILLING_CONFIG, loadBillingConfig } from './config';
import { AdditionalChargesService } from './payments/additional-charges.service';
import { HttpPaymentProvider, PAYMENT_PROVIDER } from './payments/payment-provider.client';
import { PaymentReconciliationJob } from './payments/reconciliation.job';
import { PaymentsController } from './payments/payments.controller';
import { PaymentsService } from './payments/payments.service';
import { PaymentStatsController } from './payments/stats.controller';
import { PaymentStatsService } from './payments/stats.service';
import { QuotesController, TariffsController } from './pricing/pricing.controller';
import { PricingService } from './pricing/pricing.service';

/** Servisin iş mantığı. Kafka tüketicisi ve altyapı AppModule'de bağlanır. */
@Module({
  controllers: [QuotesController, TariffsController, PaymentsController, PaymentStatsController],
  providers: [
    { provide: BILLING_CONFIG, useFactory: loadBillingConfig },
    { provide: PAYMENT_PROVIDER, useClass: HttpPaymentProvider },
    PricingService,
    PaymentsService,
    PaymentStatsService,
    AdditionalChargesService,
    PaymentReconciliationJob,
  ],
  exports: [PaymentsService, AdditionalChargesService],
})
export class BillingModule {}
