import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppError, authProviders, configureApp, createEvent, EVENTS, OutboxMessage, TOKEN_ISSUER } from '@kargo/platform';
import jwt from 'jsonwebtoken';
import { DataType, newDb } from 'pg-mem';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { SHIPMENT_ENTITIES, SHIPMENT_MIGRATIONS } from '../src/app.module';
import { BILLING_CLIENT, BillingClient, QuoteSnapshot } from '../src/billing/billing.client';
import { Shipment } from '../src/domain/shipment.entity';
import { ShipmentModule } from '../src/shipment.module';
import { ShipmentsService } from '../src/shipments/shipments.service';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const tokenFor = (id: string, role = 'customer') =>
  jwt.sign({ typ: 'access', email: 'musteri@example.com', role }, privateKey, {
    algorithm: 'RS256',
    issuer: TOKEN_ISSUER,
    subject: id,
    expiresIn: 900,
  });

class FakeBilling implements BillingClient {
  quotes = new Map<string, QuoteSnapshot>();
  unavailable = false;

  add(overrides: Partial<QuoteSnapshot> = {}): string {
    const quoteId = randomUUID();
    this.quotes.set(quoteId, {
      quoteId,
      originCity: 'İstanbul',
      destinationCity: 'Ankara',
      weightKg: 2.5,
      lengthCm: 30,
      widthCm: 20,
      heightCm: 10,
      desi: 2,
      netAmount: 160,
      vatAmount: 32,
      totalAmount: 192,
      expired: false,
      ...overrides,
    });
    return quoteId;
  }

  async getQuote(quoteId: string): Promise<QuoteSnapshot> {
    if (this.unavailable) throw AppError.unavailable('BILLING_UNAVAILABLE', 'Ücret teklifi şu an doğrulanamıyor');
    const quote = this.quotes.get(quoteId);
    if (!quote) throw AppError.badRequest('QUOTE_NOT_FOUND', 'Ücret teklifi bulunamadı');
    return quote;
  }
}

async function createInMemoryDataSource(): Promise<DataSource> {
  const db = newDb({ autoCreateForeignKeyIndices: true });
  db.public.registerFunction({ name: 'current_database', implementation: () => 'shipment_test' });
  db.public.registerFunction({ name: 'version', implementation: () => 'PostgreSQL 17' });
  db.public.registerFunction({ name: 'now', returns: DataType.timestamptz, implementation: () => new Date(), impure: true });
  const dataSource: DataSource = await db.adapters.createTypeormDataSource({
    type: 'postgres',
    entities: SHIPMENT_ENTITIES,
    migrations: SHIPMENT_MIGRATIONS,
  });
  await dataSource.initialize();
  await dataSource.runMigrations();
  return dataSource;
}

const party = (city: string, name: string) => ({
  name,
  phone: '+905551112233',
  email: 'kisi@example.com',
  city,
  district: 'Merkez',
  addressLine: 'Atatürk Cad. No: 1',
});

describe('Gönderi servisi (uçtan uca)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let shipments: ShipmentsService;
  const billing = new FakeBilling();
  const http = () => request(app.getHttpServer());
  const customerId = randomUUID();
  const token = tokenFor(customerId);

  const create = (quoteId = billing.add(), overrides: object = {}) =>
    http()
      .post('/api/shipments')
      .set('Authorization', `Bearer ${token}`)
      .send({ quoteId, sender: party('İstanbul', 'Ayşe Yılmaz'), recipient: party('Ankara', 'Mehmet Demir'), ...overrides });

  const outboxFor = async (shipmentId: string) =>
    (await dataSource.getRepository(OutboxMessage).find({ where: { aggregateId: shipmentId }, order: { createdAt: 'ASC' } })).map(
      (row) => row.eventType,
    );

  const paymentCompleted = (shipmentId: string) =>
    createEvent(EVENTS.PaymentCompleted, shipmentId, { shipmentId, paymentId: randomUUID(), amount: 192, cardLast4: '1111' });

  const paymentFailed = (shipmentId: string, attemptsUsed: number, attemptsLeft: number) =>
    createEvent(EVENTS.PaymentFailed, shipmentId, { shipmentId, attemptsUsed, attemptsLeft, reasonCode: 'INSUFFICIENT_FUNDS' });

  beforeAll(async () => {
    process.env.TIMEOUT_CHECK_INTERVAL_SECONDS = '3600';
    process.env.TIMEOUT_JOB_SKIP_LOCKED = 'false'; // pg-mem SKIP LOCKED desteklemiyor
    dataSource = await createInMemoryDataSource();
    const moduleRef = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRootAsync({
          useFactory: () => ({ type: 'postgres', entities: SHIPMENT_ENTITIES }),
          dataSourceFactory: async () => dataSource,
        }),
        ShipmentModule,
      ],
      providers: [...authProviders(() => publicKey)],
    })
      .overrideProvider(BILLING_CLIENT)
      .useValue(billing)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app, { serviceName: 'shipment', description: 'test' });
    await app.init();
    shipments = app.get(ShipmentsService);
  });

  afterAll(() => app.close());

  it('teklifteki tutarı sabitleyerek ödeme bekleyen gönderi oluşturur ve ShipmentRequested yazar', async () => {
    const response = await create().expect(201);
    expect(response.body).toMatchObject({
      status: 'PENDING_PAYMENT',
      statusLabel: 'Ödeme Bekliyor',
      trackingNumber: null,
      price: { net: 160, vat: 32, total: 192 },
      parcel: { weightKg: 2.5, desi: 2 },
    });
    expect(await outboxFor(response.body.id)).toEqual(['ShipmentRequested']);
    const [event] = await dataSource.getRepository(OutboxMessage).find({ where: { aggregateId: response.body.id } });
    expect(event.envelope.payload).toMatchObject({ customerId, amountKurus: 19200 });
  });

  it('süresi dolmuş, kullanılmış veya bulunamayan teklifi reddeder', async () => {
    expect((await create(billing.add({ expired: true })).expect(409)).body.code).toBe('QUOTE_EXPIRED');
    const quoteId = billing.add();
    await create(quoteId).expect(201);
    expect((await create(quoteId).expect(409)).body.code).toBe('QUOTE_ALREADY_USED');
    expect((await create(randomUUID()).expect(400)).body.code).toBe('QUOTE_NOT_FOUND');
  });

  it('teklifle uyuşmayan ili reddeder', async () => {
    const response = await create(billing.add(), { recipient: party('İzmir', 'Mehmet Demir') }).expect(400);
    expect(response.body.code).toBe('CITY_MISMATCH');
  });

  it('Fiyat ve Ödeme servisi yanıt vermezse 503 döner ve gönderi oluşturmaz', async () => {
    billing.unavailable = true;
    const before = await dataSource.getRepository(Shipment).count();
    const response = await create().expect(503);
    billing.unavailable = false;
    expect(response.body.code).toBe('BILLING_UNAVAILABLE');
    expect(await dataSource.getRepository(Shipment).count()).toBe(before);
  });

  it('PaymentCompleted ile oluşur, takip numarasını paylaşır ve ShipmentCreated yazar; olay tekrar gelirse etkisizdir', async () => {
    const { body } = await create().expect(201);
    const event = paymentCompleted(body.id);
    await shipments.onPaymentCompleted(event);
    await shipments.onPaymentCompleted(event);
    const view = await http().get(`/api/shipments/${body.id}`).set('Authorization', `Bearer ${token}`).expect(200);
    expect(view.body.status).toBe('CREATED');
    expect(view.body.trackingNumber).toMatch(/^KT[0-9]{12}$/);
    expect(view.body.dropOffDeadline).not.toBeNull();
    expect(await outboxFor(body.id)).toEqual(['ShipmentRequested', 'ShipmentCreated']);
  });

  it('reddedilen ödemede beklemede kalır, deneme hakkı bitince iptal eder', async () => {
    const { body } = await create().expect(201);
    await shipments.onPaymentFailed(paymentFailed(body.id, 1, 2));
    let view = await http().get(`/api/shipments/${body.id}`).set('Authorization', `Bearer ${token}`).expect(200);
    expect(view.body).toMatchObject({ status: 'PENDING_PAYMENT', paymentAttemptsUsed: 1 });

    await shipments.onPaymentFailed(paymentFailed(body.id, 3, 0));
    view = await http().get(`/api/shipments/${body.id}`).set('Authorization', `Bearer ${token}`).expect(200);
    expect(view.body).toMatchObject({ status: 'CANCELLED', cancelReason: 'Ödeme deneme hakkı doldu' });
    expect(await outboxFor(body.id)).toEqual(['ShipmentRequested', 'ShipmentCancelled']);
  });

  it('müşteri şubeye teslimden önce iptal edebilir; sonra edemez', async () => {
    const { body } = await create().expect(201);
    await shipments.onPaymentCompleted(paymentCompleted(body.id));
    const cancelled = await http().post(`/api/shipments/${body.id}/cancel`).set('Authorization', `Bearer ${token}`).expect(200);
    expect(cancelled.body.status).toBe('CANCELLED');
    const [, , event] = await dataSource
      .getRepository(OutboxMessage)
      .find({ where: { aggregateId: body.id }, order: { createdAt: 'ASC' } });
    expect(event.envelope.payload).toMatchObject({ reason: 'CUSTOMER_REQUEST', previousStatus: 'CREATED' });

    const second = await create().expect(201);
    await shipments.onPaymentCompleted(paymentCompleted(second.body.id));
    await shipments.onDispatchEvent(
      createEvent(EVENTS.ShipmentAcceptedAtBranch, second.body.id, { shipmentId: second.body.id, branchName: 'Kadıköy Şubesi' }),
    );
    const refused = await http().post(`/api/shipments/${second.body.id}/cancel`).set('Authorization', `Bearer ${token}`).expect(409);
    expect(refused.body.code).toBe('CANNOT_CANCEL');
  });

  it('iptal edilmiş gönderiye geç gelen ödeme durumu değiştirmez', async () => {
    const { body } = await create().expect(201);
    await http().post(`/api/shipments/${body.id}/cancel`).set('Authorization', `Bearer ${token}`).expect(200);
    await shipments.onPaymentCompleted(paymentCompleted(body.id));
    const view = await http().get(`/api/shipments/${body.id}`).set('Authorization', `Bearer ${token}`).expect(200);
    expect(view.body.status).toBe('CANCELLED');
  });

  it('süresi geçen ödemeyi ve şubeye getirilmeyen paketi zaman aşımıyla iptal eder', async () => {
    const unpaid = (await create().expect(201)).body;
    const notDropped = (await create().expect(201)).body;
    await shipments.onPaymentCompleted(paymentCompleted(notDropped.id));

    const future = new Date(Date.now() + 8 * 24 * 60 * 60 * 1000);
    expect(await shipments.expireOverdue(future)).toBeGreaterThanOrEqual(2);

    const repo = dataSource.getRepository(Shipment);
    expect(await repo.findOneByOrFail({ id: unpaid.id })).toMatchObject({ status: 'CANCELLED', cancelReason: 'PAYMENT_TIMEOUT' });
    expect(await repo.findOneByOrFail({ id: notDropped.id })).toMatchObject({ status: 'CANCELLED', cancelReason: 'NOT_DROPPED_OFF' });
  });

  it('şube olaylarıyla durum geçmişini oluşturur, tanımsız geçişi atlar', async () => {
    const { body } = await create().expect(201);
    await shipments.onPaymentCompleted(paymentCompleted(body.id));
    const dispatch = (type: string, extra: object = {}) =>
      shipments.onDispatchEvent(createEvent(type, body.id, { shipmentId: body.id, ...extra }));
    await dispatch(EVENTS.ShipmentAcceptedAtBranch, { branchName: 'Kadıköy Şubesi' });
    await dispatch(EVENTS.ShipmentDelivered); // Kabul edilmiş gönderi doğrudan teslim edilemez: atlanır
    await dispatch(EVENTS.ShipmentDepartedToHub);
    const view = await http().get(`/api/shipments/${body.id}`).set('Authorization', `Bearer ${token}`).expect(200);
    expect(view.body.status).toBe('IN_TRANSIT');
    expect(view.body.history.map((h: { label: string }) => h.label)).toEqual([
      'Ödeme Bekliyor',
      'Oluşturuldu',
      'Şubede Kabul Edildi',
      'Transferde',
    ]);
    expect(view.body.history[2].note).toBe('Kadıköy Şubesi');
  });

  it('müşteri yalnızca kendi gönderilerini görür ve duruma göre filtreler', async () => {
    const other = tokenFor(randomUUID());
    const { body } = await create().expect(201);
    await http().get(`/api/shipments/${body.id}`).set('Authorization', `Bearer ${other}`).expect(404);
    const mine = await http().get('/api/shipments?status=PENDING_PAYMENT').set('Authorization', `Bearer ${token}`).expect(200);
    expect(mine.body.length).toBeGreaterThan(0);
    expect(mine.body.every((s: { status: string }) => s.status === 'PENDING_PAYMENT')).toBe(true);
    const theirs = await http().get('/api/shipments').set('Authorization', `Bearer ${other}`).expect(200);
    expect(theirs.body).toEqual([]);
  });

  it('kurye rolü gönderi oluşturamaz', async () => {
    await http()
      .post('/api/shipments')
      .set('Authorization', `Bearer ${tokenFor(randomUUID(), 'courier')}`)
      .send({ quoteId: billing.add(), sender: party('İstanbul', 'A B'), recipient: party('Ankara', 'C D') })
      .expect(403);
  });
  it('yönetici istatistikleri durum dağılımını, hatları ve günlük sayıyı verir; yalnızca yönetici görür', async () => {
    const { body } = await create().expect(201);
    await http().post(`/api/shipments/${body.id}/cancel`).set('Authorization', `Bearer ${token}`).expect(200);
    const admin = tokenFor(randomUUID(), 'admin');

    await http().get('/api/admin/stats/shipments').set('Authorization', `Bearer ${token}`).expect(403);
    const { body: stats } = await http().get('/api/admin/stats/shipments').set('Authorization', `Bearer ${admin}`).expect(200);

    const total = await dataSource.getRepository(Shipment).count();
    expect(stats.total).toBe(total);
    expect(stats.byStatus).toHaveLength(12);
    expect(stats.byStatus.reduce((sum: number, row: { count: number }) => sum + row.count, 0)).toBe(total);
    expect(stats.byStatus.find((row: { status: string }) => row.status === 'CANCELLED').count).toBeGreaterThan(0);
    expect(stats.cancelReasons[0]).toEqual({ reason: 'CUSTOMER_REQUEST', label: 'Müşteri iptal etti', count: expect.any(Number) });
    expect(stats.topRoutes[0]).toMatchObject({ originCity: 'İstanbul', destinationCity: 'Ankara' });
    expect(stats.perDay).toHaveLength(14);
    expect(stats.perDay[13].created).toBe(total);
    expect(stats.active).toBeLessThanOrEqual(total);
  });
});
