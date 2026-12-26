import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { appendToOutbox, AppError, createEvent, EventEnvelope, EVENTS, processOnce } from '@kargo/platform';
import { DataSource, EntityManager } from 'typeorm';
import { BILLING_CONFIG, BillingConfig } from '../config';
import { Payment, PaymentAttempt, Refund } from '../entities';
import { toLira } from '../pricing/pricing';
import {
  AuthenticationRejectedError,
  CardDetails,
  ChargeResult,
  PAYMENT_PROVIDER,
  PaymentProvider,
  ProviderUnavailableError,
} from './payment-provider.client';

/** Tüketilen olayların bu servisin ihtiyaç duyduğu alanları (tolerant reader). */
export interface ShipmentRequestedPayload {
  shipmentId: string;
  customerId: string;
  quoteId?: string;
  amountKurus: number;
  paymentDeadline: string;
}

export interface ShipmentCancelledPayload {
  shipmentId: string;
  reason: string;
}

export interface AuthenticationView {
  authenticationId: string;
  /** Gerçekte yalnızca SMS ile gider; simülasyonda arayüz göstersin diye döner. */
  code: string;
  expiresAt: string;
  simulated: true;
}

export interface PaymentView {
  shipmentId: string;
  status: Payment['status'];
  amount: number;
  attemptsUsed: number;
  attemptsLeft: number;
  deadline: string;
  cardLast4: string | null;
}

export const toPaymentView = (payment: Payment): PaymentView => ({
  shipmentId: payment.shipmentId,
  status: payment.status,
  amount: toLira(payment.amountKurus),
  attemptsUsed: payment.attemptsUsed,
  attemptsLeft: Math.max(0, payment.maxAttempts - payment.attemptsUsed),
  deadline: payment.deadline.toISOString(),
  cardLast4: payment.cardLast4,
});

type ChargeOutcome = { kind: 'paid'; view: PaymentView } | { kind: 'declined'; error: AppError };

@Injectable()
export class PaymentsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    @Inject(BILLING_CONFIG) private readonly config: BillingConfig,
  ) {}

  async getForCustomer(shipmentId: string, customerId: string): Promise<PaymentView> {
    return toPaymentView(await this.findOwned(shipmentId, customerId));
  }

  /**
   * Kartla ödeme (FR-11, FR-12, NFR-06).
   * - Aynı Idempotency-Key ile gelen tekrar istek yeni tahsilat yapmaz, ilk sonucu döner.
   * - Ödeme işlenirken durum PROCESSING'e alınır; aynı anda ikinci bir tahsilat başlatılamaz.
   * - Sağlayıcı yanıt vermezse ödeme tekrar gönderilmez; sonucu aynı anahtarla sorgulanır.
   * - Ağ çağrısı sırasında veritabanı işlemi açık tutulmaz.
   */
  /**
   * Ödemenin ilk adımı: kart biçimsel olarak doğrulanır ve 3D Secure kodu üretilir.
   * Henüz deneme hakkı tüketilmez, para çekilmez. Kod normalde kart sahibine SMS ile gider;
   * simülasyonda arayüzün gösterebilmesi için yanıtta döndürülür.
   */
  async startAuthentication(customerId: string, shipmentId: string, card: CardDetails): Promise<AuthenticationView> {
    const payment = await this.findOwned(shipmentId, customerId);
    this.assertPayable(payment);
    try {
      const authentication = await this.provider.startAuthentication(card);
      return { ...authentication, simulated: true };
    } catch (error) {
      throw this.authenticationError(error);
    }
  }

  async pay(
    customerId: string,
    shipmentId: string,
    idempotencyKey: string,
    card: CardDetails,
    authentication: { authenticationId: string; code: string },
  ): Promise<PaymentView> {
    let payment = await this.findOwned(shipmentId, customerId);
    const attempts = this.dataSource.getRepository(PaymentAttempt);

    const previous = await attempts.findOneBy({ idempotencyKey });
    if (previous) {
      if (previous.paymentId !== payment.id) {
        throw AppError.conflict('IDEMPOTENCY_KEY_REUSED', 'Bu Idempotency-Key başka bir ödemede kullanılmış');
      }
      return this.replay(payment, previous, card, authentication.authenticationId);
    }

    if (payment.status === 'PROCESSING') {
      await this.recoverInFlightAttempt(payment);
      payment = await this.findOwned(shipmentId, customerId);
    }
    this.assertPayable(payment);

    // Yanlış kod deneme hakkından düşmez; kod doğrulanmadan ödeme kaydı kilitlenmez
    try {
      await this.provider.verifyAuthentication(authentication.authenticationId, authentication.code);
    } catch (error) {
      throw this.authenticationError(error);
    }

    const attempt = attempts.create({
      id: randomUUID(),
      paymentId: payment.id,
      idempotencyKey,
      status: 'PENDING',
      cardLast4: card.cardNumber.slice(-4),
      declineCode: null,
      declineMessage: null,
    });
    await this.dataSource.transaction(async (manager) => {
      const locked = await manager
        .createQueryBuilder()
        .update(Payment)
        .set({ status: 'PROCESSING' })
        .where('id = :id AND status = :status', { id: payment.id, status: 'PENDING' })
        .execute();
      if (!locked.affected) {
        throw AppError.conflict('PAYMENT_IN_PROGRESS', 'Bu gönderi için başka bir ödeme işleniyor');
      }
      await manager.getRepository(PaymentAttempt).insert(attempt);
    });

    return this.charge(payment, attempt, card, authentication.authenticationId);
  }

  /**
   * Yarım kalmış ödemeleri toparlar: istemci sayfayı kapatmış ya da yanıt zaman aşımına uğramış olabilir.
   * Sağlayıcıya aynı anahtarla sorulur, sonuç kesinleşmişse ödeme kaydına işlenir (saga ilerler).
   */
  async reconcileStuckPayments(olderThanSeconds: number): Promise<number> {
    const cutoff = new Date(Date.now() - olderThanSeconds * 1000);
    const stuck = await this.dataSource
      .getRepository(PaymentAttempt)
      .createQueryBuilder('attempt')
      .where('attempt.status IN (:...statuses)', { statuses: ['PENDING', 'UNKNOWN'] })
      .andWhere('attempt.created_at < :cutoff', { cutoff })
      .getMany();
    let recovered = 0;
    for (const attempt of stuck) {
      const payment = await this.dataSource.getRepository(Payment).findOneBy({ id: attempt.paymentId });
      if (!payment || payment.status !== 'PROCESSING') continue;
      try {
        await this.recoverInFlightAttempt(payment);
        recovered += 1;
      } catch {
        // Sağlayıcıya ulaşılamıyor: bir sonraki turda yeniden denenir
      }
    }
    return recovered;
  }

  // 3D Secure sağlayıcısının hata kodlarını kullanıcıya gösterilecek HTTP yanıtına çevirir.
  // Süre dolması ve kilitlenme 409, diğer doğrulama hataları 422 döner.
  private authenticationError(error: unknown): Error {
    if (error instanceof AuthenticationRejectedError) {
      const messages: Record<string, string> = {
        THREEDS_EXPIRED: 'Doğrulama kodunun süresi doldu; yeni kod isteyin',
        THREEDS_LOCKED: 'Çok fazla hatalı kod girildi; yeni kod isteyin',
        THREEDS_NOT_FOUND: 'Doğrulama oturumu bulunamadı; yeni kod isteyin',
        THREEDS_REQUIRED: '3D Secure doğrulaması tamamlanmamış',
      };
      return new AppError(
        error.status === 410 || error.status === 423 ? 409 : 422,
        error.code,
        messages[error.code] ?? error.message,
        error.attemptsLeft === undefined ? undefined : { attemptsLeft: error.attemptsLeft },
      );
    }
    if (error instanceof ProviderUnavailableError) {
      return AppError.unavailable('PAYMENT_PROVIDER_UNAVAILABLE', 'Ödeme sağlayıcısına şu an ulaşılamıyor; biraz sonra tekrar deneyin.');
    }
    return error as Error;
  }

  /** ShipmentRequested: gönderi "Ödeme Bekliyor" durumunda açıldı, bekleyen ödeme kaydı oluşturulur. */
  async onShipmentRequested(event: EventEnvelope): Promise<void> {
    const payload = event.payload as unknown as ShipmentRequestedPayload;
    await processOnce(this.dataSource, event, async (manager) => {
      const repository = manager.getRepository(Payment);
      if (await repository.existsBy({ shipmentId: payload.shipmentId })) return;
      await repository.insert({
        id: randomUUID(),
        shipmentId: payload.shipmentId,
        customerId: payload.customerId,
        quoteId: payload.quoteId ?? null,
        amountKurus: payload.amountKurus,
        status: 'PENDING',
        attemptsUsed: 0,
        maxAttempts: this.config.paymentMaxAttempts,
        deadline: new Date(payload.paymentDeadline),
        cardLast4: null,
        providerChargeId: null,
        paidAt: null,
      });
    });
  }

  /** ShipmentCancelled: ödeme alınmışsa aynı karta iade edilir (saga telafi adımı, FR-13). */
  async onShipmentCancelled(event: EventEnvelope): Promise<void> {
    const payload = event.payload as unknown as ShipmentCancelledPayload;
    await processOnce(this.dataSource, event, async (manager) => {
      const payment = await manager.getRepository(Payment).findOneBy({ shipmentId: payload.shipmentId });
      if (!payment) return;
      switch (payment.status) {
        case 'PENDING':
          await manager.update(Payment, payment.id, { status: 'CANCELLED' });
          return;
        case 'PROCESSING':
          // Tahsilat sürerken iptal geldi: olay yeniden denenir, ödeme sonuçlanınca iade yapılır.
          throw new Error('Ödeme işlenirken iptal geldi; daha sonra yeniden denenecek');
        case 'PAID':
          await this.refund(manager, payment, payload.reason);
          return;
        default:
          return;
      }
    });
  }

  private async refund(manager: EntityManager, payment: Payment, reason: string): Promise<void> {
    // İade anahtarı ödemeye bağlıdır; olay tekrar işlense bile sağlayıcı ikinci kez iade yapmaz.
    const { refundId } = await this.provider.refund(payment.providerChargeId!, payment.amountKurus, `refund-${payment.id}`);
    await manager.getRepository(Refund).insert({
      id: randomUUID(),
      paymentId: payment.id,
      amountKurus: payment.amountKurus,
      providerRefundId: refundId,
      reason,
    });
    await manager.update(Payment, payment.id, { status: 'REFUNDED' });
    await appendToOutbox(manager, [
      createEvent(EVENTS.RefundIssued, payment.shipmentId, {
        shipmentId: payment.shipmentId,
        paymentId: payment.id,
        amount: toLira(payment.amountKurus),
        cardLast4: payment.cardLast4,
        reason,
      }),
    ]);
  }

  private async findOwned(shipmentId: string, customerId: string): Promise<Payment> {
    const payment = await this.dataSource.getRepository(Payment).findOneBy({ shipmentId });
    if (!payment || payment.customerId !== customerId) {
      throw AppError.notFound('PAYMENT_NOT_FOUND', 'Bu gönderi için ödeme kaydı bulunamadı; birkaç saniye sonra tekrar deneyin');
    }
    return payment;
  }

  // Ödeme alınabilir mi: kapanmış durum, süre ve deneme hakkı sırayla denetlenir.
  private assertPayable(payment: Payment): void {
    const closed: Partial<Record<Payment['status'], [string, string]>> = {
      PAID: ['ALREADY_PAID', 'Bu gönderinin ödemesi zaten alındı'],
      FAILED: ['NO_ATTEMPTS_LEFT', 'Ödeme deneme hakkınız doldu'],
      CANCELLED: ['PAYMENT_CLOSED', 'Gönderi iptal edildiği için ödeme alınamaz'],
      REFUNDED: ['PAYMENT_CLOSED', 'Gönderi iptal edildiği için ödeme alınamaz'],
    };
    const reason = closed[payment.status];
    if (reason) throw AppError.conflict(reason[0], reason[1]);
    if (payment.deadline.getTime() <= Date.now()) {
      throw AppError.conflict('PAYMENT_DEADLINE_PASSED', 'Ödeme süresi doldu');
    }
    if (payment.attemptsUsed >= payment.maxAttempts) {
      throw AppError.conflict('NO_ATTEMPTS_LEFT', 'Ödeme deneme hakkınız doldu');
    }
  }

  /** Aynı anahtarla gelen tekrar istek: kaydedilmiş sonucu döner ya da yarım kalan işlemi tamamlar. */
  private async replay(payment: Payment, attempt: PaymentAttempt, card: CardDetails, authenticationId: string): Promise<PaymentView> {
    if (attempt.status === 'SUCCEEDED') return toPaymentView(payment);
    if (attempt.status === 'DECLINED') throw this.declinedError(payment, attempt.declineCode!, attempt.declineMessage!);
    const known = await this.lookup(attempt.idempotencyKey);
    if (known) return this.finish(await this.applyResult(payment.id, attempt.id, known));
    return this.charge(payment, attempt, card, authenticationId);
  }

  /** Başka bir anahtarla yarım kalmış deneme: sağlayıcıya sorulur, hiç ulaşmadıysa kilit açılır. */
  private async recoverInFlightAttempt(payment: Payment): Promise<void> {
    const attempt = await this.dataSource.getRepository(PaymentAttempt).findOne({
      where: { paymentId: payment.id },
      order: { createdAt: 'DESC' },
    });
    if (!attempt || (attempt.status !== 'PENDING' && attempt.status !== 'UNKNOWN')) return;
    const known = await this.lookup(attempt.idempotencyKey);
    if (known) {
      await this.applyResult(payment.id, attempt.id, known);
      return;
    }
    await this.dataSource.transaction(async (manager) => {
      await manager.update(PaymentAttempt, attempt.id, {
        status: 'DECLINED',
        declineCode: 'NOT_PROCESSED',
        declineMessage: 'Sağlayıcıya ulaşmadı; deneme hakkından düşülmedi',
      });
      await manager
        .createQueryBuilder()
        .update(Payment)
        .set({ status: 'PENDING' })
        .where('id = :id AND status = :status', { id: payment.id, status: 'PROCESSING' })
        .execute();
    });
  }

  private async charge(payment: Payment, attempt: PaymentAttempt, card: CardDetails, authenticationId: string): Promise<PaymentView> {
    let result: ChargeResult;
    try {
      result = await this.provider.charge(attempt.idempotencyKey, payment.amountKurus, card, authenticationId);
    } catch (error) {
      if (error instanceof AuthenticationRejectedError) {
        // Sağlayıcı kartı hiç işlemedi: kilit açılır, deneme hakkı korunur
        await this.dataSource.transaction(async (manager) => {
          await manager.update(PaymentAttempt, attempt.id, { status: 'DECLINED', declineCode: error.code, declineMessage: error.message });
          await manager.update(Payment, payment.id, { status: 'PENDING' });
        });
        throw this.authenticationError(error);
      }
      if (!(error instanceof ProviderUnavailableError)) throw error;
      await this.dataSource.getRepository(PaymentAttempt).update(attempt.id, { status: 'UNKNOWN' });
      throw new AppError(
        503,
        'PAYMENT_RESULT_UNKNOWN',
        'Ödeme sonucu henüz alınamadı. Aynı işlemi tekrar deneyin; kartınızdan iki kez çekim yapılmaz.',
      );
    }
    return this.finish(await this.applyResult(payment.id, attempt.id, result));
  }

  private async lookup(idempotencyKey: string): Promise<ChargeResult | null> {
    try {
      return await this.provider.findCharge(idempotencyKey);
    } catch (error) {
      if (!(error instanceof ProviderUnavailableError)) throw error;
      throw new AppError(503, 'PAYMENT_RESULT_UNKNOWN', 'Ödeme sağlayıcısına şu an ulaşılamıyor; biraz sonra tekrar deneyin.');
    }
  }

  private finish(outcome: ChargeOutcome): PaymentView {
    if (outcome.kind === 'declined') throw outcome.error;
    return outcome.view;
  }

  /** Sağlayıcı sonucunu ödeme kaydına ve olaylara tek bir veritabanı işleminde yansıtır. */
  private async applyResult(paymentId: string, attemptId: string, result: ChargeResult): Promise<ChargeOutcome> {
    return this.dataSource.transaction(async (manager): Promise<ChargeOutcome> => {
      const payment = await manager.getRepository(Payment).findOneByOrFail({ id: paymentId });
      const attempt = await manager.getRepository(PaymentAttempt).findOneByOrFail({ id: attemptId });

      if (result.status === 'approved') {
        await manager.update(PaymentAttempt, attempt.id, { status: 'SUCCEEDED' });
        Object.assign(payment, {
          status: 'PAID',
          cardLast4: attempt.cardLast4,
          providerChargeId: result.chargeId,
          paidAt: new Date(),
        });
        await manager.getRepository(Payment).save(payment);
        await appendToOutbox(manager, [
          createEvent(EVENTS.PaymentCompleted, payment.shipmentId, {
            shipmentId: payment.shipmentId,
            paymentId: payment.id,
            amount: toLira(payment.amountKurus),
            cardLast4: payment.cardLast4,
          }),
        ]);
        return { kind: 'paid', view: toPaymentView(payment) };
      }

      await manager.update(PaymentAttempt, attempt.id, {
        status: 'DECLINED',
        declineCode: result.code,
        declineMessage: result.message,
      });
      payment.attemptsUsed += 1;
      payment.status = payment.attemptsUsed >= payment.maxAttempts ? 'FAILED' : 'PENDING';
      await manager.getRepository(Payment).save(payment);
      const attemptsLeft = payment.maxAttempts - payment.attemptsUsed;
      await appendToOutbox(manager, [
        createEvent(EVENTS.PaymentFailed, payment.shipmentId, {
          shipmentId: payment.shipmentId,
          paymentId: payment.id,
          reasonCode: result.code,
          reasonMessage: result.message,
          attemptsUsed: payment.attemptsUsed,
          attemptsLeft,
        }),
      ]);
      return { kind: 'declined', error: this.declinedError(payment, result.code, result.message) };
    });
  }

  private declinedError(payment: Payment, code: string, message: string): AppError {
    return AppError.paymentRequired('PAYMENT_DECLINED', message, {
      reason: code,
      attemptsLeft: Math.max(0, payment.maxAttempts - payment.attemptsUsed),
    });
  }
}
