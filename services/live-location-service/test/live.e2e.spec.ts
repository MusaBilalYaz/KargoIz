import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { AddressInfo } from 'node:net';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { authProviders, configureApp, createEvent, EVENTS, EventEnvelope, TOKEN_ISSUER } from '@kargo/platform';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import WebSocket from 'ws';
import { LIVE_CONFIG } from '../src/config';
import { derivedEventId, LiveService, maskCourierName } from '../src/live.service';
import { LiveGateway } from '../src/live.gateway';
import { LiveModule } from '../src/live.module';
import { EVENT_PUBLISHER, EventPublisher } from '../src/publisher';
import { InMemoryLiveStore, LIVE_STORE } from '../src/store/live-store';

class FakePublisher implements EventPublisher {
  events: EventEnvelope[] = [];
  failing = false;
  async publish(event: EventEnvelope): Promise<void> {
    if (this.failing) throw new Error('Kafka erişilemiyor');
    this.events.push(event);
  }
}

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const tokenFor = (id: string, role: string) =>
  jwt.sign({ typ: 'access', email: `${role}@example.com`, role }, privateKey, { algorithm: 'RS256', issuer: TOKEN_ISSUER, subject: id, expiresIn: 900 });

/** WebSocket'e bağlanır, ilk iletiyi gönderir ve gelen iletileri toplar. */
async function connect(port: number, hello?: object) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/live/ws`);
  const messages: any[] = [];
  const waiters: Array<() => void> = [];
  socket.on('message', (raw) => {
    messages.push(JSON.parse(raw.toString()));
    waiters.splice(0).forEach((resolve) => resolve());
  });
  const closed = new Promise<number>((resolve) => socket.on('close', (code) => resolve(code)));
  await new Promise<void>((resolve, reject) => {
    socket.on('open', () => resolve());
    socket.on('error', reject);
  });
  if (hello) socket.send(JSON.stringify(hello));
  const next = async (predicate: (m: any) => boolean = () => true, from = 0): Promise<any> => {
    for (let i = 0; i < 100; i += 1) {
      const found = messages.slice(from).find(predicate);
      if (found) return found;
      await new Promise<void>((resolve) => {
        waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
    throw new Error(`İleti gelmedi: ${JSON.stringify(messages)}`);
  };
  return { socket, messages, next, closed };
}

describe('Canlı Konum servisi (uçtan uca)', () => {
  let app: INestApplication;
  let port: number;
  let live: LiveService;
  const store = new InMemoryLiveStore();
  const publisher = new FakePublisher();
  const http = () => request(app.getHttpServer());

  const customerId = randomUUID();
  const otherCustomerId = randomUUID();
  const adminToken = tokenFor(randomUUID(), 'admin');
  const customerToken = tokenFor(customerId, 'customer');
  const otherCustomerToken = tokenFor(otherCustomerId, 'customer');
  const courierId = randomUUID();
  const shipmentId = randomUUID();
  const trackingNumber = 'KT000000000123';

  const outForDelivery = (overrides: Record<string, unknown> = {}, occurredAt?: string) => {
    const event = createEvent(EVENTS.ShipmentOutForDelivery, shipmentId, {
      shipmentId,
      trackingNumber,
      customerId,
      courierId,
      courierName: 'Kemal Yıldırım',
      branchName: 'Çankaya',
      attemptNumber: 1,
      destination: { lat: 39.9, lng: 32.8 },
      routeSequence: 1,
      ...overrides,
    });
    return occurredAt ? { ...event, occurredAt } : event;
  };
  const location = (overrides: Record<string, unknown> = {}) =>
    createEvent(EVENTS.CourierLocationUpdated, courierId, { courierId, lat: 39.92, lng: 32.85, speedKmh: 30, at: new Date().toISOString(), ...overrides });

  beforeAll(async () => {
    process.env.LIVE_LINK_SECRET = 'test-secret';
    process.env.LIVE_SUBSCRIBE_TIMEOUT_MS = '300';
    const moduleRef = await Test.createTestingModule({ imports: [LiveModule], providers: [...authProviders(() => publicKey), LiveGateway] })
      .overrideProvider(LIVE_STORE)
      .useValue(store)
      .overrideProvider(EVENT_PUBLISHER)
      .useValue(publisher)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app, { serviceName: 'live-location', description: 'test' });
    await app.init();
    await app.listen(0, '127.0.0.1');
    port = (app.getHttpServer().address() as AddressInfo).port;
    live = app.get(LiveService);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('bağlantı üretimi', () => {
    it('dağıtıma çıkışta bağlantı üretir ve LiveTrackingLinkCreated yayımlar', async () => {
      await live.onOutForDelivery(outForDelivery());
      expect(publisher.events).toHaveLength(1);
      const created = publisher.events[0];
      expect(created.eventType).toBe(EVENTS.LiveTrackingLinkCreated);
      const payload = created.payload as { token: string; shipmentId: string; expiresAt: string };
      expect(payload.token).toHaveLength(32);
      expect(payload.shipmentId).toBe(shipmentId);
      expect(Date.parse(payload.expiresAt)).toBeGreaterThan(Date.now());
    });

    it('aynı olay ikinci kez gelirse ikinci olay yayımlanmaz', async () => {
      const event = outForDelivery({ shipmentId: randomUUID() });
      await live.onOutForDelivery(event);
      const count = publisher.events.length;
      await live.onOutForDelivery(event);
      expect(publisher.events).toHaveLength(count);
    });

    it('yeniden işlenen olayda olay kimliği aynı kalır (alıcıya ikinci SMS gitmez)', () => {
      expect(derivedEventId('11111111-1111-1111-1111-111111111111', 'link')).toBe(derivedEventId('11111111-1111-1111-1111-111111111111', 'link'));
      expect(derivedEventId('a', 'link')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    });

    it('Kafka yayını başarısız olursa olay işlenmiş sayılmaz, tekrar denenince tamamlanır', async () => {
      const id = randomUUID();
      const event = outForDelivery({ shipmentId: id });
      publisher.failing = true;
      await expect(live.onOutForDelivery(event)).rejects.toThrow('Kafka');
      publisher.failing = false;
      const before = publisher.events.length;
      await live.onOutForDelivery(event);
      expect(publisher.events).toHaveLength(before + 1);
    });

    it('süresi geçmiş eski olay için bağlantı üretilmez', async () => {
      const old = outForDelivery({ shipmentId: randomUUID() }, new Date(Date.now() - 48 * 3_600_000).toISOString());
      const before = publisher.events.length;
      await live.onOutForDelivery(old);
      expect(publisher.events).toHaveLength(before);
    });
  });

  describe('GET /api/live/links/:token', () => {
    const token = () => (publisher.events[0].payload as { token: string }).token;

    it('giriş gerektirmeden görünümü verir; kurye adı kısaltılır', async () => {
      const response = await http().get(`/api/live/links/${token()}`).expect(200);
      expect(response.body.courierName).toBe('Kemal Y.');
      expect(response.body.trackingNumber).toBe(trackingNumber);
      expect(response.body.destination).toEqual({ lat: 39.9, lng: 32.8 });
      expect(JSON.stringify(response.body)).not.toContain('Yıldırım');
    });

    it('henüz konum yokken stale=true ve konum null döner', async () => {
      const response = await http().get(`/api/live/links/${token()}`).expect(200);
      expect(response.body.location).toBeNull();
      expect(response.body.stale).toBe(true);
    });

    it('konum gelince görünümde yer alır, stale=false olur', async () => {
      await live.onLocation(location());
      const response = await http().get(`/api/live/links/${token()}`).expect(200);
      expect(response.body.location.lat).toBeCloseTo(39.92);
      expect(response.body.stale).toBe(false);
    });

    it('60 saniyeden eski konum için stale=true ve son görülme zamanı döner', async () => {
      const staleShipment = randomUUID();
      const staleCourier = randomUUID();
      await live.onOutForDelivery(outForDelivery({ shipmentId: staleShipment, courierId: staleCourier }));
      const old = new Date(Date.now() - 90_000).toISOString();
      await store.setLocation(staleCourier, { lat: 39.5, lng: 32.5, speedKmh: 0, at: old });
      const response = await http().get(`/api/live/links/${live.tokenFor(staleShipment, 1)}`).expect(200);
      expect(response.body.stale).toBe(true);
      expect(response.body.lastSeenAt).toBe(old);
    });

    it('bilinmeyen bağlantı 404 döner', async () => {
      const response = await http().get('/api/live/links/yanlis-belirtec').expect(404);
      expect(response.body.code).toBe('LINK_NOT_FOUND');
    });
  });

  describe('sahiplik ve yetki', () => {
    it('gönderici kendi paketini canlı izleyebilir', async () => {
      const response = await http().get(`/api/live/shipments/${shipmentId}`).set('Authorization', `Bearer ${customerToken}`).expect(200);
      expect(response.body.trackingNumber).toBe(trackingNumber);
    });

    it('başka müşteri 403 alır', async () => {
      await http().get(`/api/live/shipments/${shipmentId}`).set('Authorization', `Bearer ${otherCustomerToken}`).expect(403);
    });

    it('dağıtımda olmayan gönderi 404 döner', async () => {
      await http().get(`/api/live/shipments/${randomUUID()}`).set('Authorization', `Bearer ${customerToken}`).expect(404);
    });

    it('takip numarasından canlı izlenebilir gönderi kimliği bulunur: gönderici ve yönetici bulur, başkası ve dağıtımda olmayan paket için aynı 404 döner', async () => {
      const ownShipmentId = randomUUID();
      await live.onOutForDelivery(outForDelivery({ shipmentId: ownShipmentId, trackingNumber: 'KT000000000777' }));
      const mine = await http().get('/api/live/lookup/KT000000000777').set('Authorization', `Bearer ${customerToken}`).expect(200);
      expect(mine.body).toEqual({ shipmentId: ownShipmentId });
      const formatted = await http().get('/api/live/lookup/KT-0000-0000-0777').set('Authorization', `Bearer ${adminToken}`).expect(200);
      expect(formatted.body).toEqual({ shipmentId: ownShipmentId });
      const others = await http().get('/api/live/lookup/KT000000000777').set('Authorization', `Bearer ${otherCustomerToken}`).expect(404);
      const absent = await http().get('/api/live/lookup/KT999999999999').set('Authorization', `Bearer ${customerToken}`).expect(404);
      expect(others.body.code).toBe(absent.body.code);
      await http().get('/api/live/lookup/KT000000000777').expect(401);
    });

    it('anonim istek 401 alır', async () => {
      await http().get(`/api/live/shipments/${shipmentId}`).expect(401);
      await http().get('/api/live/couriers').expect(401);
    });

    it('kurye listesi yalnızca yöneticiye açıktır', async () => {
      await http().get('/api/live/couriers').set('Authorization', `Bearer ${customerToken}`).expect(403);
      const response = await http().get('/api/live/couriers').set('Authorization', `Bearer ${adminToken}`).expect(200);
      const entry = response.body.find((c: { courierId: string }) => c.courierId === courierId);
      expect(entry.courierName).toBe('Kemal Yıldırım');
      expect(entry.stops.map((s: { trackingNumber: string }) => s.trackingNumber)).toContain(trackingNumber);
    });
  });

  describe('konum olayı', () => {
    it('geçersiz koordinat yok sayılır', async () => {
      const before = (await live.courierLocation(courierId))?.lat;
      await live.onLocation(location({ lat: 123 }));
      expect((await live.courierLocation(courierId))?.lat).toBe(before);
    });

    it('daha eski zaman damgalı konum mevcut konumu ezmez', async () => {
      await live.onLocation(location({ lat: 40.1, at: new Date().toISOString() }));
      await live.onLocation(location({ lat: 10, at: new Date(Date.now() - 5000).toISOString() }));
      expect((await live.courierLocation(courierId))?.lat).toBe(40.1);
    });

    it('kayıt ömründen eski konum atılır', async () => {
      const id = randomUUID();
      await live.onLocation(createEvent(EVENTS.CourierLocationUpdated, id, { courierId: id, lat: 1, lng: 1, at: new Date(Date.now() - 3_600_000).toISOString() }));
      expect(await live.courierLocation(id)).toBeNull();
    });
  });

  describe('WebSocket', () => {
    it('alıcı bağlantı belirteciyle abone olur ve yalnızca kendi kuryesinin konumunu alır', async () => {
      const token = (publisher.events[0].payload as { token: string }).token;
      const client = await connect(port, { type: 'subscribe', link: token });
      const snapshot = await client.next((m) => m.type === 'snapshot');
      expect(snapshot.trackingNumber).toBe(trackingNumber);

      const otherCourier = randomUUID();
      await store.publish({ kind: 'location', courierId: otherCourier, location: { lat: 1, lng: 1, speedKmh: 0, at: new Date().toISOString() } });
      await live.onLocation(location({ lat: 39.95, at: new Date(Date.now() + 1000).toISOString() }));
      const received = await client.next((m) => m.type === 'location');
      expect(received.lat).toBeCloseTo(39.95);
      expect(client.messages.filter((m) => m.type === 'location')).toHaveLength(1);
      client.socket.close();
    });

    it('geçersiz bağlantı belirteci reddedilir', async () => {
      const client = await connect(port, { type: 'subscribe', link: 'sahte' });
      expect((await client.next((m) => m.type === 'error')).code).toBe('LINK_INVALID');
      expect(await client.closed).toBe(4401);
    });

    it('abone olmayan bağlantı, ilk ileti gelmezse kapatılır', async () => {
      const client = await connect(port);
      expect(await client.closed).toBe(4408);
    });

    it('müşteri kendi paketine abone olabilir, başkasınınkine olamaz', async () => {
      const own = await connect(port, { type: 'subscribe', accessToken: customerToken, shipmentId });
      expect((await own.next((m) => m.type === 'snapshot')).trackingNumber).toBe(trackingNumber);
      own.socket.close();

      const other = await connect(port, { type: 'subscribe', accessToken: otherCustomerToken, shipmentId });
      expect((await other.next((m) => m.type === 'error')).code).toBe('FORBIDDEN');
    });

    it('yalnızca yönetici tüm kuryelere abone olabilir', async () => {
      const customer = await connect(port, { type: 'subscribe', accessToken: customerToken, scope: 'all' });
      expect((await customer.next((m) => m.type === 'error')).code).toBe('FORBIDDEN');

      const admin = await connect(port, { type: 'subscribe', accessToken: adminToken, scope: 'all' });
      const snapshot = await admin.next((m) => m.type === 'snapshot');
      expect(snapshot.couriers.length).toBeGreaterThan(0);
      await live.onLocation(location({ lat: 39.97, at: new Date(Date.now() + 2000).toISOString() }));
      const update = await admin.next((m) => m.type === 'location');
      expect(update.courierId).toBe(courierId);
      admin.socket.close();
    });

    it('sahte erişim belirteci reddedilir', async () => {
      const client = await connect(port, { type: 'subscribe', accessToken: 'abc.def.ghi', scope: 'all' });
      expect((await client.next((m) => m.type === 'error')).code).toBe('INVALID_TOKEN');
    });

    it('çözümlenemeyen ilk ileti reddedilir', async () => {
      const client = await connect(port);
      client.socket.send('bu json degil');
      expect((await client.next((m) => m.type === 'error')).code).toBe('BAD_REQUEST');
    });
  });

  describe('bağlantının kapanması', () => {
    it('teslimatta bağlantı kapanır, 410 döner, WebSocket abonelerine bildirilir ve paket kuryenin duraklarından düşer', async () => {
      const token = (publisher.events[0].payload as { token: string }).token;
      const client = await connect(port, { type: 'subscribe', link: token });
      await client.next((m) => m.type === 'snapshot');
      const admin = await connect(port, { type: 'subscribe', accessToken: adminToken, scope: 'all' });
      await admin.next((m) => m.type === 'snapshot');

      await live.onShipmentClosed(createEvent(EVENTS.ShipmentDelivered, shipmentId, { shipmentId, trackingNumber, deliveryType: 'ADDRESS' }), 'DELIVERED');

      expect((await client.next((m) => m.type === 'closed')).status).toBe('DELIVERED');
      expect(await client.closed).toBe(1000);
      expect((await admin.next((m) => m.type === 'link-closed')).shipmentId).toBe(shipmentId);
      admin.socket.close();

      const response = await http().get(`/api/live/links/${token}`).expect(410);
      expect(response.body.code).toBe('LINK_CLOSED');
      expect(response.body.details.status).toBe('DELIVERED');
      await http().get(`/api/live/shipments/${shipmentId}`).set('Authorization', `Bearer ${customerToken}`).expect(410);

      const couriers = (await http().get('/api/live/couriers').set('Authorization', `Bearer ${adminToken}`).expect(200)).body;
      const stops = couriers.find((c: { courierId: string }) => c.courierId === courierId)?.stops ?? [];
      expect(stops.map((stop: { shipmentId: string }) => stop.shipmentId)).not.toContain(shipmentId);
    });

    it('durak kaydı silinmiş (süresi dolmuş) kurye listede hayalet olarak görünmez ve temizlenir', async () => {
      const ghostId = randomUUID();
      const ghostStop = { shipmentId: randomUUID(), trackingNumber: 'KT000000000999', destination: null, sequence: null };
      await store.addActiveStop(ghostId, ghostStop);
      expect(await store.listActiveCourierIds()).toContain(ghostId);
      // Redis'te durak kaydı süre dolunca kaybolur, kurye kimliği aktif listede kalır: aynı durumu üretir
      await store.removeActiveStopRecordOnly(ghostId, ghostStop.shipmentId);
      const couriers = (await http().get('/api/live/couriers').set('Authorization', `Bearer ${adminToken}`).expect(200)).body;
      expect(couriers.map((c: { courierId: string }) => c.courierId)).not.toContain(ghostId);
      expect(await store.listActiveCourierIds()).not.toContain(ghostId);
    });

    it('kapanmış bağlantı tekrar gelen dağıtım olayıyla canlanmaz', async () => {
      const before = publisher.events.length;
      await live.onOutForDelivery(outForDelivery()); // aynı gönderi ve deneme, yeni olay kimliği
      expect(publisher.events).toHaveLength(before);
      const token = (publisher.events[0].payload as { token: string }).token;
      await http().get(`/api/live/links/${token}`).expect(410);
    });

    it('başarısız teslimat ve iade de bağlantıyı kapatır', async () => {
      for (const [type, status] of [
        [EVENTS.DeliveryFailed, 'FAILED'],
        [EVENTS.ShipmentReturnInitiated, 'RETURNING'],
      ] as const) {
        const id = randomUUID();
        await live.onOutForDelivery(outForDelivery({ shipmentId: id, trackingNumber: 'KT000000000999' }));
        await live.onShipmentClosed(createEvent(type, id, { shipmentId: id }), status);
        const token = live.tokenFor(id, 1);
        const response = await http().get(`/api/live/links/${token}`).expect(410);
        expect(response.body.details.status).toBe(status);
      }
    });

    it('Redis kapalıyken olay işlenemez (tüketici yeniden dener), servis çökmez', async () => {
      store.failing = true;
      await expect(live.onLocation(location())).rejects.toThrow('Redis');
      await http().get('/api/live/links/x').expect(500);
      store.failing = false;
      await http().get('/api/live/links/x').expect(404);
    });
  });
});

describe('maskCourierName', () => {
  it.each([
    ['Kemal Yıldırım', 'Kemal Y.'],
    ['Ali Veli Öztürk', 'Ali Ö.'],
    ['İlker', 'İlker'],
    ['  ', 'Kurye'],
  ])('%s -> %s', (input, expected) => {
    expect(maskCourierName(input)).toBe(expected);
  });
});
