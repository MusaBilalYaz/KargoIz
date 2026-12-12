import { generateKeyPairSync } from 'node:crypto';
import { Global, INestApplication, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { authProviders, configureApp, createEvent, EVENTS } from '@kargo/platform';
import request from 'supertest';
import { applyEvent } from '../src/domain/record';
import { InMemoryTrackingCache, TRACKING_CACHE } from '../src/store/tracking-cache';
import { InMemoryTrackingStore, TRACKING_STORE, VersionConflictError } from '../src/store/tracking-store';
import { TrackingModule } from '../src/tracking.module';
import { TrackingService } from '../src/tracking.service';

const { publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const NUMBER = 'KT000000000042';
const common = { shipmentId: 'ship-42', trackingNumber: NUMBER, originCity: 'İstanbul', destinationCity: 'Ankara' };
let clock = Date.UTC(2026, 11, 20, 9, 0);
const event = (type: string, payload: object = {}) => ({
  ...createEvent(type, 'ship-42', { ...common, ...payload }),
  occurredAt: new Date((clock += 60_000)).toISOString(),
});

/** Gerçek MongoDB/Redis yerine bellek içi sahteleri sağlayan genel modül. */
function fakeStorage(store: InMemoryTrackingStore, cache: InMemoryTrackingCache) {
  @Global()
  @Module({
    providers: [
      { provide: TRACKING_STORE, useValue: store },
      { provide: TRACKING_CACHE, useValue: cache },
    ],
    exports: [TRACKING_STORE, TRACKING_CACHE],
  })
  class FakeStorageModule {}
  return FakeStorageModule;
}

describe('Takip servisi (uçtan uca)', () => {
  let app: INestApplication;
  let store: InMemoryTrackingStore;
  let cache: InMemoryTrackingCache;
  let service: TrackingService;
  const http = () => request(app.getHttpServer());

  beforeEach(async () => {
    store = new InMemoryTrackingStore();
    cache = new InMemoryTrackingCache();
    const moduleRef = await Test.createTestingModule({
      imports: [fakeStorage(store, cache), TrackingModule],
      providers: [...authProviders(() => publicKey)],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app, { serviceName: 'tracking', description: 'test' });
    await app.init();
    service = app.get(TrackingService);
  });

  afterEach(() => app.close());

  const create = () =>
    service.onEvent(
      event(EVENTS.ShipmentCreated, {
        sender: { name: 'Ayşe Yılmaz', phone: '1', city: 'İstanbul', district: 'x', addressLine: 'y' },
        recipient: { name: 'Mehmet Demir', phone: '2', city: 'Ankara', district: 'x', addressLine: 'y' },
      }),
    );

  it('giriş yapmadan sorgulanır; zaman çizelgesi ve maskeli adlar döner', async () => {
    await create();
    await service.onEvent(event(EVENTS.ShipmentAcceptedAtBranch, { branchName: 'Kadıköy' }));
    const response = await http().get(`/api/tracking/${NUMBER}`).expect(200);
    expect(response.body).toMatchObject({
      trackingNumber: NUMBER,
      status: 'ACCEPTED_AT_BRANCH',
      statusLabel: 'Şubede kabul edildi',
      recipientMasked: 'M*** D***',
    });
    expect(response.body.events.map((e: { title: string }) => e.title)).toEqual(['Gönderi oluşturuldu', 'Şubede kabul edildi']);
    expect(JSON.stringify(response.body)).not.toMatch(/Mehmet|Yılmaz/);
  });

  it('numarayı boşluk, tire ve küçük harfle de kabul eder; geçersizi 400, bilinmeyeni 404 yapar', async () => {
    await create();
    await http().get(`/api/tracking/${encodeURIComponent('kt 0000-0000-0042')}`).expect(200);
    expect((await http().get('/api/tracking/ABC').expect(400)).body.code).toBe('INVALID_TRACKING_NUMBER');
    expect((await http().get('/api/tracking/KT999999999999').expect(404)).body.code).toBe('TRACKING_NOT_FOUND');
  });

  it('aynı olay tekrar gelse de zaman çizelgesine bir kez yazılır', async () => {
    const accepted = event(EVENTS.ShipmentAcceptedAtBranch, { branchName: 'Kadıköy' });
    await create();
    await service.onEvent(accepted);
    await service.onEvent(accepted);
    expect((await store.find(NUMBER))?.events).toHaveLength(2);
  });

  describe('önbellek', () => {
    it('ilk sorgu veritabanından, ikincisi önbellekten yanıtlanır', async () => {
      await create();
      await http().get(`/api/tracking/${NUMBER}`).expect(200);
      expect(cache.entries.has(NUMBER)).toBe(true);
      const findSpy = jest.spyOn(store, 'find');
      await http().get(`/api/tracking/${NUMBER}`).expect(200);
      expect(findSpy).not.toHaveBeenCalled();
      expect(cache.hits).toBe(1);
    });

    it('yeni olay önbelleği temizler; sonraki sorgu güncel durumu görür', async () => {
      await create();
      await http().get(`/api/tracking/${NUMBER}`).expect(200);
      await service.onEvent(event(EVENTS.ShipmentAcceptedAtBranch, { branchName: 'Kadıköy' }));
      expect(cache.entries.has(NUMBER)).toBe(false);
      expect((await http().get(`/api/tracking/${NUMBER}`).expect(200)).body.status).toBe('ACCEPTED_AT_BRANCH');
    });

    it('Redis çökmüşken sorgu veritabanından yanıtlanır, olay işleme de sürer', async () => {
      await create();
      cache.failing = true;
      expect((await http().get(`/api/tracking/${NUMBER}`).expect(200)).body.status).toBe('CREATED');
      await service.onEvent(event(EVENTS.ShipmentAcceptedAtBranch, { branchName: 'Kadıköy' }));
      expect((await http().get(`/api/tracking/${NUMBER}`).expect(200)).body.status).toBe('ACCEPTED_AT_BRANCH');
    });
  });

  describe('eşzamanlı yazma', () => {
    it('sürüm çakışmasında kaydı yeniden okuyup uygular; hiçbir olay kaybolmaz', async () => {
      await create();
      const original = store.save.bind(store);
      let injected = false;
      jest.spyOn(store, 'save').mockImplementation(async (record, expectedVersion) => {
        if (!injected) {
          injected = true;
          // Araya başka bir tüketici girer ve aynı belgeyi günceller.
          const current = (await store.find(NUMBER))!;
          const other = applyEvent(current, event(EVENTS.ShipmentDepartedToHub, { branchName: 'Kadıköy' }))!;
          await original(other, current.version);
        }
        return original(record, expectedVersion);
      });
      await service.onEvent(event(EVENTS.ShipmentAcceptedAtBranch, { branchName: 'Kadıköy' }));
      const record = (await store.find(NUMBER))!;
      // Zaman çizelgesi olayların gerçekleşme zamanına göre sıralanır; ikisi de kayıtlıdır.
      expect(record.events.map((e) => e.type)).toEqual([EVENTS.ShipmentCreated, EVENTS.ShipmentAcceptedAtBranch, EVENTS.ShipmentDepartedToHub]);
    });

    it('sürekli çakışma beklenmedik bir hata olarak yükselir (tüketici yeniden dener, sonra DLQ)', async () => {
      await create();
      jest.spyOn(store, 'save').mockRejectedValue(new VersionConflictError());
      await expect(service.onEvent(event(EVENTS.ShipmentAcceptedAtBranch, {}))).rejects.toThrow('güncellenemedi');
    });

    it('aynı anda gelen farklı olaylar birbirini ezmez', async () => {
      await create();
      await Promise.all([
        service.onEvent(event(EVENTS.ShipmentAcceptedAtBranch, { branchName: 'Kadıköy' })),
        service.onEvent(event(EVENTS.ShipmentDepartedToHub, { branchName: 'Kadıköy' })),
        service.onEvent(event(EVENTS.ShipmentArrivedAtHub, { branchName: 'Eskişehir Aktarma' })),
      ]);
      expect((await store.find(NUMBER))?.events).toHaveLength(4);
    });
  });
});
