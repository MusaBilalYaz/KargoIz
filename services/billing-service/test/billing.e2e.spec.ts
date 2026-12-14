import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { authProviders, configureApp, createEvent, EVENTS, OutboxMessage, TOKEN_ISSUER } from '@kargo/platform';
import jwt from 'jsonwebtoken';
import { DataType, newDb } from 'pg-mem';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { BILLING_ENTITIES, BILLING_MIGRATIONS } from '../src/app.module';
import { BillingModule } from '../src/billing.module';
import { AdditionalCharge, Payment } from '../src/entities';
import { AuthenticationRejectedError, CardDetails, ChargeResult, PAYMENT_PROVIDER, PaymentProvider, ProviderUnavailableError } from '../src/payments/payment-provider.client';
import { AdditionalChargesService } from '../src/payments/additional-charges.service';
import { PaymentsService } from '../src/payments/payments.service';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const tokenFor = (id: string, role: string) =>
  jwt.sign({ typ: 'access', email: `${role}@example.com`, role }, privateKey, {
    algorithm: 'RS256',
    issuer: TOKEN_ISSUER,
    subject: id,
    expiresIn: 900,
  });

/** Sağlayıcının davranışını kart numarasına göre belirleyen sahte uygulama. */
class FakeProvider implements PaymentProvider {
  charges = new Map<string, ChargeResult>();
  chargeCalls = 0;
  refunds: string[] = [];
  /** true iken tahsilat sağlayıcıda gerçekleşir ama yanıt gelmeden zaman aşımı olur. */
  timeoutAfterCharging = false;

  authentications = new Map<string, { code: string; attemptsLeft: number }>();

  async startAuthentication(card: CardDetails) {
    if (card.cardNumber.endsWith('0000')) throw new AuthenticationRejectedError(422, 'INVALID_CARD', 'Kart numarası geçersiz');
    const authenticationId = `3ds_${randomUUID()}`;
    this.authentications.set(authenticationId, { code: '482913', attemptsLeft: 3 });
    return { authenticationId, code: '482913', expiresAt: new Date(Date.now() + 300_000).toISOString() };
  }

  async verifyAuthentication(authenticationId: string, code: string): Promise<void> {
    const session = this.authentications.get(authenticationId);
    if (!session) throw new AuthenticationRejectedError(404, 'THREEDS_NOT_FOUND', 'yok');
    if (code !== session.code) {
      session.attemptsLeft -= 1;
      throw new AuthenticationRejectedError(422, 'THREEDS_CODE_INVALID', 'Doğrulama kodu hatalı', session.attemptsLeft);
    }
  }

  async charge(key: string, _amount: number, card: CardDetails, _authenticationId: string): Promise<ChargeResult> {
    this.chargeCalls += 1;
    const existing = this.charges.get(key);
    if (existing) return existing;
    const result: ChargeResult = card.cardNumber.endsWith('0002')
      ? { status: 'declined', code: 'INSUFFICIENT_FUNDS', message: 'Yetersiz bakiye' }
      : { status: 'approved', chargeId: `ch_${key}` };
    this.charges.set(key, result);
    if (this.timeoutAfterCharging) throw new ProviderUnavailableError(new Error('zaman aşımı'));
    return result;
  }

  async findCharge(key: string) {
    return this.charges.get(key) ?? null;
  }

  async refund(chargeId: string) {
    this.refunds.push(chargeId);
    return { refundId: `re_${chargeId}` };
  }
}

async function createInMemoryDataSource(): Promise<DataSource> {
  const db = newDb({ autoCreateForeignKeyIndices: true });
  db.public.registerFunction({ name: 'current_database', implementation: () => 'billing_test' });
  db.public.registerFunction({ name: 'version', implementation: () => 'PostgreSQL 17' });
  db.public.registerFunction({ name: 'now', returns: DataType.timestamptz, implementation: () => new Date(), impure: true });
  const dataSource: DataSource = await db.adapters.createTypeormDataSource({
    type: 'postgres',
    entities: BILLING_ENTITIES,
    migrations: BILLING_MIGRATIONS,
  });
  await dataSource.initialize();
  await dataSource.runMigrations();
  return dataSource;
}

const approvedCard = { cardNumber: '4111 1111 1111 1111', expiryMonth: 12, expiryYear: 2030, cvc: '123', cardHolder: 'AYSE YILMAZ' };
const declinedCard = { ...approvedCard, cardNumber: '4000 0000 0000 0002' };

describe('Fiyat ve Ödeme servisi (uçtan uca)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let payments: PaymentsService;
  let additionalCharges: AdditionalChargesService;
  const provider = new FakeProvider();
  const http = () => request(app.getHttpServer());
  const customerId = randomUUID();
  const customerToken = tokenFor(customerId, 'customer');

  /** Gönderi servisinin yayınlayacağı ShipmentRequested olayını taklit eder. */
  async function requestShipment(overrides: Partial<{ deadline: Date; amountKurus: number }> = {}) {
    const shipmentId = randomUUID();
    await payments.onShipmentRequested(
      createEvent(EVENTS.ShipmentRequested, shipmentId, {
        shipmentId,
        customerId,
        amountKurus: overrides.amountKurus ?? 19200,
        paymentDeadline: (overrides.deadline ?? new Date(Date.now() + 30 * 60_000)).toISOString(),
      }),
    );
    return shipmentId;
  }

  /** Ödemenin ilk adımı: 3D Secure kodunu üretir. */
  const authenticate = (shipmentId: string, card = approvedCard) =>
    http().post('/api/payments/authentications').set('Authorization', `Bearer ${customerToken}`).send({ shipmentId, ...card });

  /** İki adımlı ödeme: önce 3D Secure başlatılır, sonra kod ile ödeme yapılır. */
  const pay = (shipmentId: string, card = approvedCard, key = randomUUID()) => {
    const run = (async () => {
      const started = await authenticate(shipmentId, card);
      // Ödeme kapalıysa daha ilk adımda reddedilir; o yanıt aynen döner
      if (started.status !== 200) return started;
      return payWith(shipmentId, { authenticationId: started.body.authenticationId, code: started.body.code }, card, key);
    })();
    // supertest ile aynı kullanım: pay(...).expect(durum)
    return Object.assign(run, {
      expect: async (status: number) => {
        const response = await run;
        expect(response.status).toBe(status);
        return response;
      },
    });
  };

  const payWith = (shipmentId: string, authentication: { authenticationId: string; code: string }, card = approvedCard, key = randomUUID()) =>
    http()
      .post('/api/payments')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', key)
      .send({ shipmentId, ...card, ...authentication });

  const outbox = (eventType: string) =>
    dataSource.getRepository(OutboxMessage).find({ where: { eventType } });

  beforeAll(async () => {
    dataSource = await createInMemoryDataSource();
    const moduleRef = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRootAsync({
          useFactory: () => ({ type: 'postgres', entities: BILLING_ENTITIES }),
          dataSourceFactory: async () => dataSource,
        }),
        BillingModule,
      ],
      providers: [...authProviders(() => publicKey)],
    })
      .overrideProvider(PAYMENT_PROVIDER)
      .useValue(provider)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app, { serviceName: 'billing', description: 'test' });
    await app.init();
    payments = app.get(PaymentsService);
    additionalCharges = app.get(AdditionalChargesService);
  });

  afterAll(() => app.close());

  describe('ücret teklifi', () => {
    it('giriş yapmadan teklif verir ve kaydeder', async () => {
      const response = await http()
        .post('/api/quotes')
        .send({ originCity: 'İstanbul', destinationCity: 'Ankara', weightKg: 2.5, lengthCm: 30, widthCm: 20, heightCm: 10 })
        .expect(201);
      expect(response.body).toMatchObject({ zone: 'BOLGELER_ARASI', netAmount: 160, vatAmount: 32, totalAmount: 192, tariffVersion: 1, expired: false });
      const saved = await http().get(`/api/quotes/${response.body.quoteId}`).expect(200);
      expect(saved.body.totalAmount).toBe(192);
    });

    it('bilinmeyen ili reddeder', async () => {
      const response = await http()
        .post('/api/quotes')
        .send({ originCity: 'Atlantis', destinationCity: 'Ankara', weightKg: 1, lengthCm: 10, widthCm: 10, heightCm: 10 })
        .expect(400);
      expect(response.body.code).toBe('VALIDATION_FAILED');
    });

    it('81 ili listeler', async () => {
      const response = await http().get('/api/quotes/provinces').expect(200);
      expect(response.body).toHaveLength(81);
    });

    it('yeni tarife yalnızca yeni teklifleri etkiler', async () => {
      const parcel = { originCity: 'İzmir', destinationCity: 'İzmir', weightKg: 1, lengthCm: 10, widthCm: 10, heightCm: 10 };
      const before = await http().post('/api/quotes').send(parcel).expect(201);
      const admin = tokenFor(randomUUID(), 'admin');
      const current = await http().get('/api/tariffs').set('Authorization', `Bearer ${admin}`).expect(200);
      current.body.zones.SEHIR_ICI.brackets[0].price = 100;
      const updated = await http()
        .put('/api/tariffs')
        .set('Authorization', `Bearer ${admin}`)
        .send({ vatRatePercent: current.body.vatRatePercent, zones: current.body.zones })
        .expect(200);
      expect(updated.body.version).toBe(2);
      const after = await http().post('/api/quotes').send(parcel).expect(201);
      expect(after.body.netAmount).toBe(100);
      const old = await http().get(`/api/quotes/${before.body.quoteId}`).expect(200);
      expect(old.body).toMatchObject({ netAmount: 95, tariffVersion: 1 });
    });

    it('tarifeyi müşteri göremez', async () => {
      await http().get('/api/tariffs').set('Authorization', `Bearer ${customerToken}`).expect(403);
    });
  });

  describe('ödeme', () => {
    it('ShipmentRequested olayıyla bekleyen ödeme kaydı açar; olay tekrar gelirse ikinci kayıt açmaz', async () => {
      const shipmentId = randomUUID();
      const event = createEvent(EVENTS.ShipmentRequested, shipmentId, {
        shipmentId,
        customerId,
        amountKurus: 19200,
        paymentDeadline: new Date(Date.now() + 60_000).toISOString(),
      });
      await payments.onShipmentRequested(event);
      await payments.onShipmentRequested(event);
      const rows = await dataSource.getRepository(Payment).findBy({ shipmentId });
      expect(rows).toHaveLength(1);
      const view = await http().get(`/api/payments/${shipmentId}`).set('Authorization', `Bearer ${customerToken}`).expect(200);
      expect(view.body).toMatchObject({ status: 'PENDING', amount: 192, attemptsLeft: 3 });
    });

    it('onaylanan ödemede PaymentCompleted olayı yazar ve yalnızca son 4 haneyi saklar', async () => {
      const shipmentId = await requestShipment();
      const response = await pay(shipmentId).expect(200);
      expect(response.body).toMatchObject({ status: 'PAID', cardLast4: '1111' });
      const events = await outbox('PaymentCompleted');
      expect(events.some((e) => e.aggregateId === shipmentId)).toBe(true);
      const stored = JSON.stringify(await dataSource.query('SELECT * FROM payment_attempts'));
      expect(stored).not.toContain('4111111111111111');
    });

    it('aynı Idempotency-Key ile tekrar gelen istek ikinci kez tahsilat yapmaz', async () => {
      const shipmentId = await requestShipment();
      const key = randomUUID();
      const { authenticationId, code } = (await authenticate(shipmentId).expect(200)).body;
      await payWith(shipmentId, { authenticationId, code }, approvedCard, key).expect(200);
      const callsBefore = provider.chargeCalls;
      // Arayüz ağ hatasında aynı anahtar ve aynı doğrulamayla yeniden dener
      const replay = await payWith(shipmentId, { authenticationId, code }, approvedCard, key).expect(200);
      expect(replay.body.status).toBe('PAID');
      expect(provider.chargeCalls).toBe(callsBefore);
    });

    it('ödenmiş gönderiye yeni anahtarla ikinci ödeme yapılamaz', async () => {
      const shipmentId = await requestShipment();
      await pay(shipmentId).expect(200);
      const second = await pay(shipmentId).expect(409);
      expect(second.body.code).toBe('ALREADY_PAID');
    });

    it('reddedilen ödemede gönderi beklemede kalır; üçüncü retten sonra deneme hakkı biter', async () => {
      const shipmentId = await requestShipment();
      const first = await pay(shipmentId, declinedCard).expect(402);
      expect(first.body).toMatchObject({ code: 'PAYMENT_DECLINED', details: { reason: 'INSUFFICIENT_FUNDS', attemptsLeft: 2 } });
      await pay(shipmentId, declinedCard).expect(402);
      const third = await pay(shipmentId, declinedCard).expect(402);
      expect(third.body.details.attemptsLeft).toBe(0);
      const fourth = await pay(shipmentId, approvedCard).expect(409);
      expect(fourth.body.code).toBe('NO_ATTEMPTS_LEFT');
      const failures = (await outbox('PaymentFailed')).filter((e) => e.aggregateId === shipmentId);
      expect(failures.map((e) => (e.envelope.payload as { attemptsLeft: number }).attemptsLeft)).toEqual([2, 1, 0]);
    });

    it('reddedilen ödemeden sonra başka kartla ödeme yapılabilir', async () => {
      const shipmentId = await requestShipment();
      await pay(shipmentId, declinedCard).expect(402);
      await pay(shipmentId, approvedCard).expect(200);
    });

    it('ödeme süresi geçmişse ödeme kabul etmez', async () => {
      const shipmentId = await requestShipment({ deadline: new Date(Date.now() - 1000) });
      const response = await pay(shipmentId).expect(409);
      expect(response.body.code).toBe('PAYMENT_DEADLINE_PASSED');
    });

    it('sağlayıcı yanıt vermezse 503 döner; aynı anahtarla tekrar denendiğinde tekrar tahsil etmeden sonucu bulur', async () => {
      const shipmentId = await requestShipment();
      const key = randomUUID();
      provider.timeoutAfterCharging = true;
      const unknown = await pay(shipmentId, approvedCard, key).expect(503);
      expect(unknown.body.code).toBe('PAYMENT_RESULT_UNKNOWN');
      provider.timeoutAfterCharging = false;

      const callsBefore = provider.chargeCalls;
      const resolved = await pay(shipmentId, approvedCard, key).expect(200);
      expect(resolved.body.status).toBe('PAID');
      expect(provider.chargeCalls).toBe(callsBefore);
    });

    it('başka müşterinin ödemesini göstermez', async () => {
      const shipmentId = await requestShipment();
      const other = tokenFor(randomUUID(), 'customer');
      await http().get(`/api/payments/${shipmentId}`).set('Authorization', `Bearer ${other}`).expect(404);
    });

    it('Idempotency-Key başlığı olmadan ödeme almaz', async () => {
      const shipmentId = await requestShipment();
      const { authenticationId, code } = (await authenticate(shipmentId).expect(200)).body;
      const response = await http()
        .post('/api/payments')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ shipmentId, ...approvedCard, authenticationId, code })
        .expect(400);
      expect(response.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    });

    describe('3D Secure', () => {
      it('geçerli kart için 6 haneli kod üretir (simülasyon)', async () => {
        const shipmentId = await requestShipment();
        const response = await authenticate(shipmentId).expect(200);
        expect(response.body).toMatchObject({ simulated: true, code: '482913' });
        expect(response.body.authenticationId).toMatch(/^3ds_/);
      });

      it('geçersiz kart için kod üretmez', async () => {
        const shipmentId = await requestShipment();
        const response = await authenticate(shipmentId, { ...approvedCard, cardNumber: '4111 1111 1111 0000' }).expect(422);
        expect(response.body.code).toBe('INVALID_CARD');
      });

      it('hatalı kod ödemeyi kilitlemez ve deneme hakkından düşmez', async () => {
        const shipmentId = await requestShipment();
        const { authenticationId } = (await authenticate(shipmentId).expect(200)).body;
        const wrong = await payWith(shipmentId, { authenticationId, code: '000000' }).expect(422);
        expect(wrong.body).toMatchObject({ code: 'THREEDS_CODE_INVALID', details: { attemptsLeft: 2 } });
        const view = await http().get(`/api/payments/${shipmentId}`).set('Authorization', `Bearer ${customerToken}`).expect(200);
        expect(view.body).toMatchObject({ status: 'PENDING', attemptsLeft: 3 });
        // aynı oturumla doğru kod girilince ödeme tamamlanır
        await payWith(shipmentId, { authenticationId, code: '482913' }).expect(200);
      });

      it('6 haneli olmayan kodu doğrulama katmanı reddeder', async () => {
        const shipmentId = await requestShipment();
        const { authenticationId } = (await authenticate(shipmentId).expect(200)).body;
        await payWith(shipmentId, { authenticationId, code: '12ab' }).expect(400);
      });

      it('ödenmiş gönderi için yeni kod verilmez', async () => {
        const shipmentId = await requestShipment();
        await pay(shipmentId).expect(200);
        const response = await authenticate(shipmentId).expect(409);
        expect(response.body.code).toBe('ALREADY_PAID');
      });
    });

    describe('takılı kalan ödemeler', () => {
      it('müşteri sayfayı kapatsa da mutabakat görevi sonucu işler ve ödeme tamamlanır', async () => {
        const shipmentId = await requestShipment();
        provider.timeoutAfterCharging = true;
        await pay(shipmentId).expect(503);
        provider.timeoutAfterCharging = false;
        const stuck = await http().get(`/api/payments/${shipmentId}`).set('Authorization', `Bearer ${customerToken}`).expect(200);
        expect(stuck.body.status).toBe('PROCESSING');

        // Henüz eski değil: dokunulmaz
        expect(await payments.reconcileStuckPayments(3600)).toBe(0);
        // Yeterince eskidi: sağlayıcıdaki sonuç işlenir
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(await payments.reconcileStuckPayments(0)).toBeGreaterThanOrEqual(1);
        const done = await http().get(`/api/payments/${shipmentId}`).set('Authorization', `Bearer ${customerToken}`).expect(200);
        expect(done.body.status).toBe('PAID');
        expect((await outbox('PaymentCompleted')).some((e) => e.aggregateId === shipmentId)).toBe(true);
      });
    });
  });

  describe('iptal (saga telafi adımı)', () => {
    it('ödenmiş gönderi iptal edilince karta iade yapar ve RefundIssued yazar', async () => {
      const shipmentId = await requestShipment();
      await pay(shipmentId).expect(200);
      const cancelled = createEvent(EVENTS.ShipmentCancelled, shipmentId, { shipmentId, reason: 'CUSTOMER_REQUEST' });
      await payments.onShipmentCancelled(cancelled);
      await payments.onShipmentCancelled(cancelled);

      const payment = await dataSource.getRepository(Payment).findOneByOrFail({ shipmentId });
      expect(payment.status).toBe('REFUNDED');
      expect(provider.refunds.filter((id) => id === payment.providerChargeId)).toHaveLength(1);
      expect((await outbox('RefundIssued')).some((e) => e.aggregateId === shipmentId)).toBe(true);
    });

    it('ödenmemiş gönderi iptal edilince ödeme kapanır, iade yapılmaz', async () => {
      const shipmentId = await requestShipment();
      await payments.onShipmentCancelled(createEvent(EVENTS.ShipmentCancelled, shipmentId, { shipmentId, reason: 'PAYMENT_TIMEOUT' }));
      const payment = await dataSource.getRepository(Payment).findOneByOrFail({ shipmentId });
      expect(payment.status).toBe('CANCELLED');
      await pay(shipmentId).expect(409);
    });
  });
  describe('şube kabulünde fark ücreti', () => {
    /** Gerçek teklifle gönderi açar; ShipmentRequested artık quoteId taşır. */
    async function requestShipmentFromQuote(parcel: object) {
      const quote = (await http().post('/api/quotes').send({ originCity: 'İstanbul', destinationCity: 'Ankara', ...parcel }).expect(201)).body;
      const shipmentId = randomUUID();
      await payments.onShipmentRequested(
        createEvent(EVENTS.ShipmentRequested, shipmentId, {
          shipmentId,
          customerId,
          quoteId: quote.quoteId,
          amountKurus: Math.round(quote.totalAmount * 100),
          paymentDeadline: new Date(Date.now() + 30 * 60_000).toISOString(),
        }),
      );
      return { shipmentId, quote };
    }

    const accepted = (shipmentId: string, measured: object) =>
      createEvent(EVENTS.ShipmentAcceptedAtBranch, shipmentId, {
        shipmentId,
        trackingNumber: 'KT000000000001',
        measured: { ...measured, chargeableWeight: 0 },
      });

    it('ölçüm daha büyük dilime düşerse farkı hesaplar ve AdditionalChargeIssued yazar', async () => {
      const { shipmentId, quote } = await requestShipmentFromQuote({ weightKg: 1, lengthCm: 10, widthCm: 10, heightCm: 10 });
      const event = accepted(shipmentId, { weightKg: 1, lengthCm: 30, widthCm: 30, heightCm: 30 });
      await additionalCharges.onShipmentAccepted(event);
      await additionalCharges.onShipmentAccepted(event); // tekrar teslimat: tek kayıt

      const rows = await dataSource.getRepository(AdditionalCharge).findBy({ shipmentId });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ tariffVersion: quote.tariffVersion, measuredChargeable: 9, previousKurus: Math.round(quote.totalAmount * 100) });
      expect(rows[0].amountKurus).toBe(rows[0].newTotalKurus - rows[0].previousKurus);
      expect(rows[0].amountKurus).toBeGreaterThan(0);
      const issued = (await outbox('AdditionalChargeIssued')).filter((e) => e.aggregateId === shipmentId);
      expect(issued).toHaveLength(1);
      expect(issued[0].envelope.payload).toMatchObject({ amount: rows[0].amountKurus / 100, collectedAt: 'BRANCH' });
    });

    it('ölçüm aynı dilimde kalırsa ek ücret oluşmaz', async () => {
      const { shipmentId } = await requestShipmentFromQuote({ weightKg: 1, lengthCm: 10, widthCm: 10, heightCm: 10 });
      await additionalCharges.onShipmentAccepted(accepted(shipmentId, { weightKg: 0.9, lengthCm: 10, widthCm: 10, heightCm: 10 }));
      expect(await dataSource.getRepository(AdditionalCharge).countBy({ shipmentId })).toBe(0);
      expect((await outbox('AdditionalChargeIssued')).some((e) => e.aggregateId === shipmentId)).toBe(false);
    });

    it('tarife sonradan değişse de teklifin tarife sürümüyle hesaplar', async () => {
      const { shipmentId, quote } = await requestShipmentFromQuote({ weightKg: 1, lengthCm: 10, widthCm: 10, heightCm: 10 });
      const admin = `Bearer ${tokenFor(randomUUID(), 'admin')}`;
      const current = (await http().get('/api/tariffs').set('Authorization', admin).expect(200)).body;
      for (const zone of Object.values(current.zones) as { brackets: { price: number }[] }[]) {
        zone.brackets.forEach((bracket) => (bracket.price *= 2));
      }
      const updated = await http().put('/api/tariffs').set('Authorization', admin).send({ vatRatePercent: current.vatRatePercent, zones: current.zones }).expect(200);
      expect(updated.body.version).toBeGreaterThan(quote.tariffVersion);
      await additionalCharges.onShipmentAccepted(accepted(shipmentId, { weightKg: 1, lengthCm: 30, widthCm: 30, heightCm: 30 }));
      const row = await dataSource.getRepository(AdditionalCharge).findOneByOrFail({ shipmentId });
      expect(row.tariffVersion).toBe(quote.tariffVersion);
    });

    it('teklifi bilinmeyen (eski kayıt) ödemede hata vermeden atlar', async () => {
      const shipmentId = await requestShipment();
      await additionalCharges.onShipmentAccepted(accepted(shipmentId, { weightKg: 1, lengthCm: 30, widthCm: 30, heightCm: 30 }));
      expect(await dataSource.getRepository(AdditionalCharge).countBy({ shipmentId })).toBe(0);
    });
  });
  describe('yönetici istatistikleri', () => {
    it('tahsilat, iade ve deneme sonuçlarını toplar; yalnızca yönetici görür', async () => {
      const refunded = await requestShipment();
      await pay(refunded).expect(200);
      await payments.onShipmentCancelled(createEvent(EVENTS.ShipmentCancelled, refunded, { shipmentId: refunded, reason: 'CUSTOMER_REQUEST' }));
      const declined = await requestShipment();
      await pay(declined, declinedCard).expect(402);

      const admin = `Bearer ${tokenFor(randomUUID(), 'admin')}`;
      await http().get('/api/admin/stats/payments').set('Authorization', `Bearer ${tokenFor(randomUUID(), 'customer')}`).expect(403);
      const { body } = await http().get('/api/admin/stats/payments').set('Authorization', admin).expect(200);

      const paid = await dataSource.getRepository(Payment).count({ where: { status: 'PAID' } });
      const gone = await dataSource.getRepository(Payment).count({ where: { status: 'REFUNDED' } });
      expect(body.byStatus.find((row: { status: string }) => row.status === 'PAID').count).toBe(paid);
      expect(body.byStatus.find((row: { status: string }) => row.status === 'REFUNDED').count).toBe(gone);
      expect(body.collectedKurus).toBeGreaterThan(0);
      expect(body.refundedKurus).toBeGreaterThan(0);
      expect(body.netKurus).toBe(body.collectedKurus - body.refundedKurus);
      expect(body.attemptSuccessRate).toBeGreaterThan(0);
      expect(body.attemptSuccessRate).toBeLessThan(1);
      expect(body.declineReasons.length).toBeGreaterThan(0);
      expect(body.perDay).toHaveLength(14);
      expect(body.perDay[13].payments).toBeGreaterThan(0);
      expect(body.perDay[13].refundedKurus).toBe(body.refundedKurus);
    });
  });
});
