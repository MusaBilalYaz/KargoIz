import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { authProviders, configureApp, createEvent, EVENTS, OutboxMessage, TOKEN_ISSUER } from '@kargo/platform';
import jwt from 'jsonwebtoken';
import { DataType, newDb } from 'pg-mem';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { DISPATCH_ENTITIES, DISPATCH_MIGRATIONS } from '../src/app.module';
import { DispatchModule } from '../src/dispatch.module';
import { Parcel } from '../src/domain/parcel.entity';
import { OperationsService } from '../src/operations/operations.service';
import { distanceKm } from '../src/domain/geo';
import { ROUTE_PLANNER, RoadPath, RoutePlanner, RouteRequest, RouteResult } from '../src/route/route.client';

/** Rota servisinin yerine geçen sahte: en yakın komşu sırası verir, kapasiteyi aşanları dışarıda bırakır. */
class FakeRoutePlanner implements RoutePlanner {
  failing = false;
  /** Yol servisi: 'ROAD' her ayağı 1,5 km sayar ve araya bir ara nokta ekler; 'STRAIGHT' düz çizgi döner. */
  roads: 'ROAD' | 'STRAIGHT' | 'FAILING' = 'ROAD';
  calls: RouteRequest[] = [];
  pathCalls: { lat: number; lng: number }[][] = [];

  async path(points: { lat: number; lng: number }[]): Promise<RoadPath> {
    this.pathCalls.push(points);
    if (this.failing || this.roads === 'FAILING') throw new Error('Rota servisi kapalı');
    const legs = points.slice(1).map((point, index) =>
      this.roads === 'ROAD' ? { distanceKm: 1.5 } : { distanceKm: Math.round(distanceKm(points[index], point) * 100) / 100 },
    );
    const geometry: [number, number][] = [];
    points.forEach((point, index) => {
      if (this.roads === 'ROAD' && index > 0) geometry.push([points[index - 1].lat, point.lng]); // yol köşesi
      geometry.push([point.lat, point.lng]);
    });
    return { source: this.roads === 'ROAD' ? 'ROAD' : 'STRAIGHT', geometry, distanceKm: legs.reduce((sum, leg) => sum + leg.distanceKm, 0), durationMinutes: null, legs };
  }

  async optimize(request: RouteRequest): Promise<RouteResult> {
    this.calls.push(request);
    if (this.failing) throw new Error('Rota servisi kapalı');
    const remaining = [...request.stops];
    const ordered: string[] = [];
    const dropped: string[] = [];
    const legs: RouteResult['legs'] = [];
    let current: { lat: number; lng: number } = request.depot;
    let load = 0;
    let total = 0;
    while (remaining.length > 0) {
      remaining.sort((a, b) => distanceKm(current, a) - distanceKm(current, b));
      const next = remaining.shift() as RouteRequest['stops'][number];
      if (load + next.demand > request.vehicleCapacity) {
        dropped.push(next.id);
        continue;
      }
      load += next.demand;
      const km = Math.round(distanceKm(current, next) * 100) / 100;
      legs.push({ stopId: next.id, distanceKm: km });
      total += km;
      ordered.push(next.id);
      current = next;
    }
    const back = Math.round(distanceKm(current, request.depot) * 100) / 100;
    return { orderedStopIds: ordered, droppedStopIds: dropped, totalDistanceKm: Math.round((total + back) * 100) / 100, legs, returnDistanceKm: back, solver: 'FAKE' };
  }
}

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

async function createInMemoryDataSource(): Promise<DataSource> {
  const db = newDb({ autoCreateForeignKeyIndices: true });
  db.public.registerFunction({ name: 'current_database', implementation: () => 'dispatch_test' });
  db.public.registerFunction({ name: 'version', implementation: () => 'PostgreSQL 17' });
  db.public.registerFunction({ name: 'now', returns: DataType.timestamptz, implementation: () => new Date(), impure: true });
  const dataSource: DataSource = await db.adapters.createTypeormDataSource({
    type: 'postgres',
    entities: DISPATCH_ENTITIES,
    migrations: DISPATCH_MIGRATIONS,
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

let counter = 0;
const nextTracking = () => `KT${String(++counter).padStart(12, '0')}`;

describe('Şube ve Kurye servisi (uçtan uca)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let operations: OperationsService;
  const http = () => request(app.getHttpServer());

  const planner = new FakeRoutePlanner();
  const adminToken = tokenFor(randomUUID(), 'admin');
  const customerToken = tokenFor(randomUUID(), 'customer');
  const istStaffId = randomUUID();
  const ankStaffId = randomUUID();
  const hubStaffId = randomUUID();
  const courierUserId = randomUUID();
  const otherCourierUserId = randomUUID();
  const ist = tokenFor(istStaffId, 'staff');
  const ank = tokenFor(ankStaffId, 'staff');
  const hub = tokenFor(hubStaffId, 'staff');
  const courier = tokenFor(courierUserId, 'courier');
  const otherCourier = tokenFor(otherCourierUserId, 'courier');
  let courierId: string;
  let ankBranchId: string;

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const post = (path: string, token: string, body: object = {}) => http().post(path).set(auth(token)).send(body);
  const get = (path: string, token: string) => http().get(path).set(auth(token));

  /** Kafka'dan gelmiş gibi ShipmentCreated işler ve paket kaydını açar. */
  const newParcel = async (overrides: Partial<{ trackingNumber: string; originCity: string; destinationCity: string; lengthCm: number }> = {}) => {
    const shipmentId = randomUUID();
    const trackingNumber = overrides.trackingNumber ?? nextTracking();
    const event = createEvent(EVENTS.ShipmentCreated, shipmentId, {
      shipmentId,
      trackingNumber,
      customerId: randomUUID(),
      sender: party('İstanbul', 'Ayşe Yılmaz'),
      recipient: party('Ankara', 'Mehmet Demir'),
      originCity: overrides.originCity ?? 'İstanbul',
      destinationCity: overrides.destinationCity ?? 'Ankara',
      weightKg: 2,
      lengthCm: overrides.lengthCm ?? 30,
      widthCm: 20,
      heightCm: 10,
      desi: 2,
      totalAmount: 192,
      dropOffDeadline: new Date(Date.now() + 86_400_000).toISOString(),
    });
    await operations.onShipmentCreated(event);
    return { shipmentId, trackingNumber, event };
  };

  const measurement = { weightKg: 2, lengthCm: 30, widthCm: 20, heightCm: 10 };

  const acceptAtIstanbul = (trackingNumber: string, extra: object = {}) =>
    post('/api/dispatch/acceptances', ist, { trackingNumber, ...measurement, ...extra });

  /** Paketi kabulden Ankara şubesine kadar getirir. */
  const deliverToAnkara = async (trackingNumber: string) => {
    await acceptAtIstanbul(trackingNumber).expect(200);
    await post('/api/dispatch/movements', ist, { trackingNumber, type: 'DEPART' }).expect(200);
    await post('/api/dispatch/movements', hub, { trackingNumber, type: 'ARRIVE' }).expect(200);
    await post('/api/dispatch/movements', hub, { trackingNumber, type: 'DEPART' }).expect(200);
    await post('/api/dispatch/movements', ank, { trackingNumber, type: 'ARRIVE' }).expect(200);
  };

  const assignAndStart = async (trackingNumber: string) => {
    const assigned = await post('/api/dispatch/assignments', ank, { courierId, trackingNumbers: [trackingNumber] }).expect(200);
    expect(assigned.body.skipped).toEqual([]);
    await post('/api/courier/tasks/start', courier).expect(200);
    return assigned.body.assigned[0].id as string;
  };

  const eventTypes = async (shipmentId: string) =>
    (await dataSource.getRepository(OutboxMessage).find({ where: { aggregateId: shipmentId }, order: { createdAt: 'ASC' } })).map(
      (row) => row.eventType,
    );

  const parcelOf = (trackingNumber: string) => dataSource.getRepository(Parcel).findOneByOrFail({ trackingNumber });

  beforeAll(async () => {
    process.env.HOLD_JOB_SKIP_LOCKED = 'false'; // pg-mem SKIP LOCKED desteklemiyor
    process.env.HOLD_CHECK_INTERVAL_SECONDS = '3600';
    dataSource = await createInMemoryDataSource();
    const moduleRef = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRootAsync({
          useFactory: () => ({ type: 'postgres', entities: DISPATCH_ENTITIES }),
          dataSourceFactory: async () => dataSource,
        }),
        DispatchModule,
      ],
      providers: [...authProviders(() => publicKey)],
    })
      .overrideProvider(ROUTE_PLANNER)
      .useValue(planner)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app, { serviceName: 'dispatch', description: 'test' });
    await app.init();
    operations = app.get(OperationsService);

    // Yönetici şube, merkez, personel ve kurye tanımlar.
    const istBranch = (await post('/api/branches', adminToken, { code: 'ist-kdk', name: 'Kadıköy', type: 'BRANCH', city: 'İstanbul', address: 'Moda Cad. No: 1' }).expect(201)).body;
    const ankBranch = (await post('/api/branches', adminToken, { code: 'ANK-CNK', name: 'Çankaya', type: 'BRANCH', city: 'Ankara', address: 'Tunalı Hilmi Cad. No: 5' }).expect(201)).body;
    const hubBranch = (await post('/api/branches', adminToken, { code: 'HUB-ESK', name: 'Eskişehir Aktarma', type: 'HUB', city: 'Eskişehir', address: 'Organize Sanayi' }).expect(201)).body;
    ankBranchId = ankBranch.id;
    expect(istBranch.code).toBe('IST-KDK');
    await post('/api/staff-members', adminToken, { userId: istStaffId, fullName: 'Deniz Kaya', branchId: istBranch.id }).expect(201);
    await post('/api/staff-members', adminToken, { userId: ankStaffId, fullName: 'Ece Arslan', branchId: ankBranch.id }).expect(201);
    await post('/api/staff-members', adminToken, { userId: hubStaffId, fullName: 'Murat Aktarma', branchId: hubBranch.id }).expect(201);
    courierId = (await post('/api/couriers', adminToken, { userId: courierUserId, fullName: 'Kemal Kurye', branchId: ankBranch.id, capacityDesi: 20 }).expect(201)).body.id;
    await post('/api/couriers', adminToken, { userId: otherCourierUserId, fullName: 'Selin Kurye', branchId: istBranch.id }).expect(201);
  });

  afterAll(() => app.close());

  describe('yetkilendirme ve tanımlar', () => {
    it('müşteri ve kimliksiz istekler operasyon uçlarına erişemez', async () => {
      await get('/api/dispatch/parcels', customerToken).expect(403);
      await http().get('/api/dispatch/parcels').expect(401);
      await post('/api/branches', ist, {}).expect(403);
    });

    it('şube kodu benzersizdir ve transfer merkezine kurye bağlanamaz', async () => {
      await post('/api/branches', adminToken, { code: 'IST-KDK', name: 'Başka', type: 'BRANCH', city: 'İstanbul', address: 'Bir adres 1' }).expect(409);
      const hubs = (await get('/api/branches', adminToken).expect(200)).body.filter((b: { type: string }) => b.type === 'HUB');
      await post('/api/couriers', adminToken, { userId: randomUUID(), fullName: 'Biri Biri', branchId: hubs[0].id }).expect(400);
    });

    it('şubeye bağlanmamış personel işlem yapamaz', async () => {
      const response = await get('/api/dispatch/me', tokenFor(randomUUID(), 'staff')).expect(403);
      expect(response.body.code).toBe('NOT_ASSIGNED');
    });

    it('personel ve kurye kendi şubesini görür', async () => {
      expect((await get('/api/dispatch/me', ist).expect(200)).body).toMatchObject({ role: 'staff', branch: { code: 'IST-KDK' } });
      expect((await get('/api/dispatch/me', courier).expect(200)).body).toMatchObject({ role: 'courier', capacityDesi: 20 });
    });
  });

  describe('olay girişleri', () => {
    it('ShipmentCreated tekrar gelse de tek paket açılır (inbox)', async () => {
      const { event, trackingNumber } = await newParcel();
      await operations.onShipmentCreated(event);
      expect(await dataSource.getRepository(Parcel).countBy({ trackingNumber })).toBe(1);
    });

    it('şubeye gelmeden iptal edilen gönderi kabul edilemez', async () => {
      const { shipmentId, trackingNumber } = await newParcel();
      await operations.onShipmentCancelled(createEvent(EVENTS.ShipmentCancelled, shipmentId, { shipmentId, reason: 'CUSTOMER_REQUEST' }));
      const response = await acceptAtIstanbul(trackingNumber).expect(409);
      expect(response.body.code).toBe('PARCEL_CANCELLED');
    });
  });

  describe('kabul', () => {
    it('ölçüler beyanla aynıysa kabul eder ve ShipmentAcceptedAtBranch yazar', async () => {
      const { shipmentId, trackingNumber } = await newParcel();
      const response = await acceptAtIstanbul(trackingNumber).expect(200);
      expect(response.body).toMatchObject({
        additionalChargeRequired: false,
        parcel: { status: 'ACCEPTED_AT_BRANCH', currentBranchName: 'Kadıköy', actions: ['DEPART'] },
      });
      expect(await eventTypes(shipmentId)).toEqual([EVENTS.ShipmentAcceptedAtBranch]);
    });

    it('ölçüm beyandan büyükse fark ücreti tahsil edilmeden kabul etmez', async () => {
      const { trackingNumber } = await newParcel();
      const big = { ...measurement, lengthCm: 60 };
      const rejected = await post('/api/dispatch/acceptances', ist, { trackingNumber, ...big }).expect(409);
      expect(rejected.body.code).toBe('ADDITIONAL_CHARGE_REQUIRED');
      expect((await parcelOf(trackingNumber)).status).toBe('CREATED');
      const accepted = await post('/api/dispatch/acceptances', ist, { trackingNumber, ...big, additionalChargeCollected: true }).expect(200);
      expect(accepted.body.additionalChargeRequired).toBe(true);
      expect(accepted.body.parcel.measured).toMatchObject({ desi: 4, chargeableWeight: 4 });
    });

    it('paket yalnızca gönderici şehrindeki şubede kabul edilir', async () => {
      const { trackingNumber } = await newParcel();
      const response = await post('/api/dispatch/acceptances', ank, { trackingNumber, ...measurement }).expect(409);
      expect(response.body.code).toBe('WRONG_BRANCH');
    });

    it('geçersiz takip numarası ve ölçü doğrulanır, bilinmeyen paket 404 verir', async () => {
      await post('/api/dispatch/acceptances', ist, { trackingNumber: 'ABC', ...measurement }).expect(400);
      await post('/api/dispatch/acceptances', ist, { trackingNumber: 'KT999999999999', ...measurement }).expect(404);
      const { trackingNumber } = await newParcel();
      await post('/api/dispatch/acceptances', ist, { trackingNumber, ...measurement, weightKg: -1 }).expect(400);
    });

    it('takip numarası boşluk ve küçük harfle de bulunur', async () => {
      const { trackingNumber } = await newParcel();
      const spaced = `${trackingNumber.slice(0, 2).toLowerCase()} ${trackingNumber.slice(2, 8)}-${trackingNumber.slice(8)}`;
      expect((await get(`/api/dispatch/parcels/${encodeURIComponent(spaced)}`, ist).expect(200)).body.trackingNumber).toBe(trackingNumber);
    });
  });

  describe('transfer ve dağıtım', () => {
    it('kabulden adreste tesline kadar tüm olayları sırayla üretir', async () => {
      const { shipmentId, trackingNumber } = await newParcel();
      await deliverToAnkara(trackingNumber);
      const taskId = await assignAndStart(trackingNumber);

      const tasks = (await get('/api/courier/tasks', courier).expect(200)).body;
      expect(tasks).toHaveLength(1);
      expect(tasks[0]).toMatchObject({ id: taskId, status: 'OUT_FOR_DELIVERY', trackingNumber, recipient: { name: 'Mehmet Demir' } });

      const delivered = await post(`/api/courier/tasks/${taskId}/deliver`, courier, { receivedBy: 'Fatma Demir', relationship: 'FAMILY_MEMBER' }).expect(200);
      expect(delivered.body.status).toBe('DELIVERED');
      expect((await parcelOf(trackingNumber)).status).toBe('DELIVERED');
      expect(await eventTypes(shipmentId)).toEqual([
        EVENTS.ShipmentAcceptedAtBranch,
        EVENTS.ShipmentDepartedToHub,
        EVENTS.ShipmentArrivedAtHub,
        EVENTS.ShipmentDepartedToHub,
        EVENTS.ShipmentArrivedAtDestination,
        EVENTS.ShipmentOutForDelivery,
        EVENTS.ShipmentDelivered,
      ]);
      expect((await get('/api/courier/tasks', courier).expect(200)).body).toEqual([]);
    });

    it('çıkış kaydı yalnızca paketin bulunduğu konumda girilebilir', async () => {
      const { trackingNumber } = await newParcel();
      await acceptAtIstanbul(trackingNumber).expect(200);
      const response = await post('/api/dispatch/movements', ank, { trackingNumber, type: 'DEPART' }).expect(409);
      expect(response.body.code).toBe('NOT_AT_THIS_BRANCH');
      await post('/api/dispatch/movements', ist, { trackingNumber, type: 'ARRIVE' }).expect(409);
    });

    it('varış kaydı yanlış şehirdeki şubede reddedilir', async () => {
      const { trackingNumber } = await newParcel();
      await acceptAtIstanbul(trackingNumber).expect(200);
      await post('/api/dispatch/movements', ist, { trackingNumber, type: 'DEPART' }).expect(200);
      const response = await post('/api/dispatch/movements', ist, { trackingNumber, type: 'ARRIVE' }).expect(409);
      expect(response.body.code).toBe('WRONG_BRANCH');
    });

    it('yoldaki pakette "ulaştı" işlemi yalnızca gidilen yerde sunulur, gönderen şubede sunulmaz', async () => {
      const { trackingNumber } = await newParcel();
      await acceptAtIstanbul(trackingNumber).expect(200);
      await post('/api/dispatch/movements', ist, { trackingNumber, type: 'DEPART' }).expect(200);
      const actionsAt = async (staff: string) => (await get(`/api/dispatch/parcels/${trackingNumber}`, staff).expect(200)).body.actions;
      expect(await actionsAt(ist)).toEqual([]);
      expect(await actionsAt(hub)).toEqual(['ARRIVE']);
      expect(await actionsAt(ank)).toEqual(['ARRIVE']);
    });

    it('kuryeye atanan paket şube listesinde ve paket görünümünde kurye adıyla gelir', async () => {
      const { trackingNumber } = await newParcel();
      await deliverToAnkara(trackingNumber);
      const before = (await get(`/api/dispatch/parcels/${trackingNumber}`, ank).expect(200)).body;
      expect(before.assignment).toBeNull();
      await post('/api/dispatch/assignments', ank, { courierId, trackingNumbers: [trackingNumber] }).expect(200);
      const view = (await get(`/api/dispatch/parcels/${trackingNumber}`, ank).expect(200)).body;
      expect(view.assignment).toMatchObject({ courierId, taskStatus: 'ASSIGNED' });
      expect(typeof view.assignment.courierName).toBe('string');
      const listed = (await get('/api/dispatch/parcels', ank).expect(200)).body.find((p: { trackingNumber: string }) => p.trackingNumber === trackingNumber);
      expect(listed.assignment.courierId).toBe(courierId);
    });

    it('listeler: şubedekiler ve şubeye doğru yoldakiler', async () => {
      const { trackingNumber } = await newParcel();
      await acceptAtIstanbul(trackingNumber).expect(200);
      expect((await get('/api/dispatch/parcels', ist).expect(200)).body.map((p: { trackingNumber: string }) => p.trackingNumber)).toContain(trackingNumber);
      await post('/api/dispatch/movements', ist, { trackingNumber, type: 'DEPART' }).expect(200);
      const incomingHub = (await get('/api/dispatch/parcels?scope=incoming', hub).expect(200)).body;
      expect(incomingHub.map((p: { trackingNumber: string }) => p.trackingNumber)).toContain(trackingNumber);
      const incomingAnk = (await get('/api/dispatch/parcels?scope=incoming', ank).expect(200)).body;
      expect(incomingAnk.map((p: { trackingNumber: string }) => p.trackingNumber)).toContain(trackingNumber);
      expect((await get('/api/dispatch/parcels?scope=incoming', ist).expect(200)).body.map((p: { trackingNumber: string }) => p.trackingNumber)).not.toContain(trackingNumber);
    });
  });

  describe('kurye ataması', () => {
    it('paket varış şubesinde değilse atanamaz; liste nedenleriyle döner', async () => {
      const { trackingNumber } = await newParcel();
      await acceptAtIstanbul(trackingNumber).expect(200);
      const response = await post('/api/dispatch/assignments', ank, { courierId, trackingNumbers: [trackingNumber, 'KT999999999999'] }).expect(200);
      expect(response.body.assigned).toEqual([]);
      expect(response.body.skipped.map((s: { code: string }) => s.code)).toEqual(['INVALID_PARCEL_STATE', 'PARCEL_NOT_FOUND']);
    });

    it('başka şubenin kuryesine atama yapılamaz', async () => {
      const { trackingNumber } = await newParcel();
      await deliverToAnkara(trackingNumber);
      const otherCourierRow = (await get(`/api/couriers?branchId=${ankBranchId}`, ank).expect(200)).body;
      expect(otherCourierRow).toHaveLength(1);
      const istCourierId = (await get('/api/couriers', ank).expect(200)).body.find((c: { userId: string }) => c.userId === otherCourierUserId).id;
      const response = await post('/api/dispatch/assignments', ank, { courierId: istCourierId, trackingNumbers: [trackingNumber] }).expect(409);
      expect(response.body.code).toBe('COURIER_OTHER_BRANCH');
    });

    it('araç kapasitesini (desi) aşan atamayı reddeder', async () => {
      const parcels = [] as string[];
      for (let i = 0; i < 2; i += 1) {
        // 2 paket x 12 desi: kapasite 20
        const { trackingNumber } = await newParcel({ lengthCm: 60 });
        await post('/api/dispatch/acceptances', ist, { trackingNumber, weightKg: 2, lengthCm: 60, widthCm: 20, heightCm: 30, additionalChargeCollected: true }).expect(200);
        await post('/api/dispatch/movements', ist, { trackingNumber, type: 'DEPART' }).expect(200);
        await post('/api/dispatch/movements', ank, { trackingNumber, type: 'ARRIVE' }).expect(200);
        parcels.push(trackingNumber);
      }
      const first = await post('/api/dispatch/assignments', ank, { courierId, trackingNumbers: [parcels[0]] }).expect(200);
      expect(first.body.assigned).toHaveLength(1);
      const second = await post('/api/dispatch/assignments', ank, { courierId, trackingNumbers: [parcels[1]] }).expect(200);
      expect(second.body.skipped[0].code).toBe('COURIER_CAPACITY_EXCEEDED');
      // Görevi sonlandırarak sonraki testleri etkilememesini sağla.
      await dataSource.query("UPDATE delivery_tasks SET status = 'CANCELLED' WHERE status = 'ASSIGNED'");
    });

    it('başka kuryenin görevine sonuç girilemez', async () => {
      const { trackingNumber } = await newParcel();
      await deliverToAnkara(trackingNumber);
      const taskId = await assignAndStart(trackingNumber);
      await post(`/api/courier/tasks/${taskId}/deliver`, otherCourier, { receivedBy: 'Birisi Soyad', relationship: 'SELF' }).expect(404);
      await post(`/api/courier/tasks/${taskId}/deliver`, courier, { receivedBy: 'Mehmet Demir', relationship: 'SELF' }).expect(200);
      // Bitmiş göreve ikinci sonuç girilemez.
      await post(`/api/courier/tasks/${taskId}/fail`, courier, { reason: 'RECIPIENT_ABSENT' }).expect(409);
    });
  });

  describe('teslim edilemeyen paketler', () => {
    it('ilk denemede şubeye döner ve yeniden atanabilir; ikinci başarısızlıkta iade başlar', async () => {
      const { shipmentId, trackingNumber } = await newParcel();
      await deliverToAnkara(trackingNumber);
      let taskId = await assignAndStart(trackingNumber);
      await post(`/api/courier/tasks/${taskId}/fail`, courier, { reason: 'RECIPIENT_ABSENT' }).expect(200);
      expect(await parcelOf(trackingNumber)).toMatchObject({ status: 'DELIVERY_FAILED', deliveryAttempts: 1, currentBranchId: ankBranchId });

      taskId = await assignAndStart(trackingNumber);
      const second = await post(`/api/courier/tasks/${taskId}/fail`, courier, { reason: 'ADDRESS_NOT_FOUND' }).expect(200);
      expect(second.body.attemptNumber).toBe(2);
      expect(await parcelOf(trackingNumber)).toMatchObject({ status: 'RETURNING', deliveryAttempts: 2 });
      const types = await eventTypes(shipmentId);
      expect(types.slice(-4)).toEqual([EVENTS.DeliveryFailed, EVENTS.ShipmentOutForDelivery, EVENTS.DeliveryFailed, EVENTS.ShipmentReturnInitiated]);

      // Hak bittiği için yeniden atama olmaz.
      const view = (await get(`/api/dispatch/parcels/${trackingNumber}`, ank).expect(200)).body;
      expect(view.actions).toEqual(['DEPART']);
    });

    it('alıcı reddederse tek denemede iade başlar; iade göndericiye kimlik kontrolüyle verilir', async () => {
      const { shipmentId, trackingNumber } = await newParcel();
      await deliverToAnkara(trackingNumber);
      const taskId = await assignAndStart(trackingNumber);
      await post(`/api/courier/tasks/${taskId}/fail`, courier, { reason: 'REFUSED' }).expect(200);
      expect((await parcelOf(trackingNumber)).status).toBe('RETURNING');

      // İade yolculuğu: Ankara → merkez → İstanbul
      await post('/api/dispatch/movements', ank, { trackingNumber, type: 'DEPART' }).expect(200);
      await post('/api/dispatch/movements', hub, { trackingNumber, type: 'ARRIVE' }).expect(200);
      await post('/api/dispatch/movements', hub, { trackingNumber, type: 'DEPART' }).expect(200);
      await post('/api/dispatch/movements', ist, { trackingNumber, type: 'ARRIVE' }).expect(200);
      expect((await parcelOf(trackingNumber)).status).toBe('RETURNING');

      const mismatch = await post('/api/dispatch/handovers', ist, { trackingNumber, idName: 'Mehmet Demir' }).expect(422);
      expect(mismatch.body.code).toBe('IDENTITY_MISMATCH');
      const done = await post('/api/dispatch/handovers', ist, { trackingNumber, idName: 'AYŞE  yılmaz' }).expect(200);
      expect(done.body.status).toBe('RETURNED_TO_SENDER');
      expect((await eventTypes(shipmentId)).pop()).toBe(EVENTS.ShipmentReturnedToSender);
    });

    it('3 gün içinde alınmayan paket zamanlayıcıyla iadeye alınır', async () => {
      const { shipmentId, trackingNumber } = await newParcel();
      await deliverToAnkara(trackingNumber);
      const taskId = await assignAndStart(trackingNumber);
      await post(`/api/courier/tasks/${taskId}/fail`, courier, { reason: 'RECIPIENT_ABSENT' }).expect(200);

      expect(await operations.returnExpiredHolds()).toBe(0);
      await dataSource.query("UPDATE parcels SET held_since = $1 WHERE tracking_number = $2", [new Date(Date.now() - 4 * 86_400_000), trackingNumber]);
      expect(await operations.returnExpiredHolds()).toBe(1);
      expect((await parcelOf(trackingNumber)).status).toBe('RETURNING');
      const outbox = await dataSource.getRepository(OutboxMessage).find({ where: { aggregateId: shipmentId }, order: { createdAt: 'ASC' } });
      const last = outbox[outbox.length - 1];
      expect(last.eventType).toBe(EVENTS.ShipmentReturnInitiated);
      expect(JSON.stringify(last.envelope.payload)).toContain('HOLD_EXPIRED');
      expect(await operations.returnExpiredHolds()).toBe(0);
    });
  });

  describe('şubeden teslim', () => {
    it('alıcı kimliğiyle gelince paket şubeden teslim edilir; kimlik uyuşmazsa 422', async () => {
      const { shipmentId, trackingNumber } = await newParcel();
      await deliverToAnkara(trackingNumber);
      await post('/api/dispatch/handovers', ank, { trackingNumber, idName: 'Ayşe Yılmaz' }).expect(422);
      const done = await post('/api/dispatch/handovers', ank, { trackingNumber, idName: 'mehmet demir' }).expect(200);
      expect(done.body.status).toBe('DELIVERED');
      const events = await dataSource.getRepository(OutboxMessage).find({ where: { aggregateId: shipmentId }, order: { createdAt: 'ASC' } });
      const payload = events[events.length - 1].envelope.payload as Record<string, unknown>;
      expect(events[events.length - 1].eventType).toBe(EVENTS.ShipmentDelivered);
      expect(payload).toMatchObject({ deliveryType: 'BRANCH', trackingNumber });
    });

    it('başka şubenin paketini teslim edemez', async () => {
      const { trackingNumber } = await newParcel();
      await deliverToAnkara(trackingNumber);
      const response = await post('/api/dispatch/handovers', ist, { trackingNumber, idName: 'Mehmet Demir' }).expect(409);
      expect(response.body.code).toBe('NOT_AT_THIS_BRANCH');
    });
  });

  describe('rota optimizasyonu', () => {
    const readyForRoute = async (district: string, addressLine: string) => {
      const { shipmentId, trackingNumber } = await newParcel();
      await dataSource
        .getRepository(Parcel)
        .update({ trackingNumber }, { recipient: { ...party('Ankara', 'Mehmet Demir'), district, addressLine } });
      await deliverToAnkara(trackingNumber);
      const assigned = await post('/api/dispatch/assignments', ank, { courierId, trackingNumbers: [trackingNumber] }).expect(200);
      expect(assigned.body.skipped).toEqual([]);
      return { shipmentId, trackingNumber, taskId: assigned.body.assigned[0].id as string };
    };

    const finishAll = async () => {
      const tasks = (await get('/api/courier/tasks', courier).expect(200)).body as { id: string; status: string }[];
      if (tasks.some((task) => task.status === 'ASSIGNED')) await post('/api/courier/tasks/start', courier).expect(200);
      for (const task of tasks) {
        await post(`/api/courier/tasks/${task.id}/deliver`, courier, { receivedBy: 'Fatma Demir', relationship: 'FAMILY_MEMBER' }).expect(200);
      }
    };

    beforeEach(async () => {
      planner.failing = false;
      planner.roads = 'ROAD';
      planner.calls = [];
      planner.pathCalls = [];
      await finishAll();
    });

    it('görevleri Rota servisinin sırasıyla kaydeder; liste ve dağıtım olayı bu sırayı taşır', async () => {
      const first = await readyForRoute('Çankaya', 'Tunalı Hilmi Cad. No: 10');
      const second = await readyForRoute('Keçiören', 'Fatih Cad. No: 4');
      const third = await readyForRoute('Yenimahalle', 'İstasyon Sok. No: 7');

      const route = (await post('/api/courier/tasks/route', courier).expect(200)).body;
      expect(route.optimized).toBe(true);
      expect(route.solver).toBe('FAKE');
      expect(route.stops.map((stop: { sequence: number }) => stop.sequence)).toEqual([1, 2, 3]);
      expect(new Set(route.stops.map((stop: { taskId: string }) => stop.taskId))).toEqual(new Set([first.taskId, second.taskId, third.taskId]));
      expect(route.totalDistanceKm).toBeGreaterThan(0);
      expect(route.depot).toMatchObject({ name: 'Çankaya' });
      for (const stop of route.stops) {
        expect(stop.lat).toBeGreaterThan(39);
        expect(stop.lat).toBeLessThan(41);
      }
      // Rota servisine şubenin konumu, araç kapasitesi ve her durağın hacmi gönderilir.
      expect(planner.calls).toHaveLength(1);
      expect(planner.calls[0].vehicleCapacity).toBe(20);
      expect(planner.calls[0].stops).toHaveLength(3);

      const tasks = (await get('/api/courier/tasks', courier).expect(200)).body as { id: string; routeSequence: number }[];
      expect(tasks.map((task) => task.routeSequence)).toEqual([1, 2, 3]);
      expect(tasks.map((task) => task.id)).toEqual(route.stops.map((stop: { taskId: string }) => stop.taskId));

      await post('/api/courier/tasks/start', courier).expect(200);
      const events = await dataSource.getRepository(OutboxMessage).find({ where: { eventType: EVENTS.ShipmentOutForDelivery }, order: { createdAt: 'DESC' }, take: 3 });
      const payloads = events.map((row) => row.envelope.payload as Record<string, any>);
      expect(payloads.map((payload) => payload.routeSequence).sort()).toEqual([1, 2, 3]);
      for (const payload of payloads) {
        expect(payload.customerId).toEqual(expect.any(String));
        expect(payload.destination.lat).toEqual(expect.any(Number));
        expect(payload.depot.lat).toEqual(expect.any(Number));
        expect(payload.courierId).toBe(courierId);
      }
    });

    it('yol çizgisini ve karayoluna göre mesafeleri döner', async () => {
      await readyForRoute('Çankaya', 'Yol Sok. No: 1');
      await readyForRoute('Keçiören', 'Yol Sok. No: 2');
      const route = (await post('/api/courier/tasks/route', courier).expect(200)).body;
      // Yol servisine iki istek gider: depodan duraklara (gidiş) ve son duraktan depoya (dönüş).
      expect(planner.pathCalls).toHaveLength(2);
      expect(planner.pathCalls[0]).toHaveLength(3);
      expect(planner.pathCalls[1]).toHaveLength(2);
      expect(planner.pathCalls[1][1]).toEqual(planner.pathCalls[0][0]);
      expect(planner.pathCalls[1][0]).toEqual(planner.pathCalls[0][2]);
      expect(route.pathSource).toBe('ROAD');
      expect(route.geometry.length).toBeGreaterThan(3);
      expect(route.geometry[0]).toEqual([route.depot.lat, route.depot.lng]);
      expect(route.returnGeometry.at(-1)).toEqual([route.depot.lat, route.depot.lng]);
      expect(route.stops.map((stop: { distanceFromPreviousKm: number }) => stop.distanceFromPreviousKm)).toEqual([1.5, 1.5]);
      expect(route.returnDistanceKm).toBe(1.5);
      expect(route.totalDistanceKm).toBe(4.5);
    });

    it('yol servisi düz çizgi dönerse optimizasyon mesafeleri korunur ve kaynak bildirilir', async () => {
      await readyForRoute('Çankaya', 'Düz Sok. No: 1');
      planner.roads = 'STRAIGHT';
      const route = (await post('/api/courier/tasks/route', courier).expect(200)).body;
      expect(route.optimized).toBe(true);
      expect(route.pathSource).toBe('STRAIGHT');
      expect(route.geometry).toHaveLength(2);
      expect(route.returnGeometry).toHaveLength(2);
      expect(route.totalDistanceKm).toBeGreaterThan(0);
    });

    it('yol çizgisi alınamazsa sıralama yine de döner, çizgi boştur', async () => {
      await readyForRoute('Çankaya', 'Kopuk Sok. No: 1');
      planner.roads = 'FAILING';
      const route = (await post('/api/courier/tasks/route', courier).expect(200)).body;
      expect(route.optimized).toBe(true);
      expect(route.geometry).toBeNull();
      expect(route.returnGeometry).toBeNull();
      expect(route.pathSource).toBeNull();
      expect(route.stops).toHaveLength(1);
    });

    it('Rota servisi yanıt vermezse liste atama sırasıyla gelir ve dağıtım engellenmez', async () => {
      const first = await readyForRoute('Çankaya', 'Kızılay Mah. No: 1');
      const second = await readyForRoute('Çankaya', 'Kızılay Mah. No: 2');
      planner.failing = true;
      const route = (await post('/api/courier/tasks/route', courier).expect(200)).body;
      expect(route.optimized).toBe(false);
      expect(route.solver).toBeNull();
      expect(route.message).toContain('Rota hesaplanamadı');
      expect(route.stops.map((stop: { taskId: string }) => stop.taskId)).toEqual([first.taskId, second.taskId]);
      expect(route.totalDistanceKm).toBeGreaterThan(0);

      const started = await post('/api/courier/tasks/start', courier).expect(200);
      expect(started.body).toHaveLength(2);
      expect(started.body.every((task: { routeSequence: number | null }) => task.routeSequence === null)).toBe(true);
    });

    it('rota hesaplanmadan dağıtıma çıkılırsa çıkış sırasında hesaplanır ve paketler durak numarası alır', async () => {
      await readyForRoute('Çankaya', 'Tunalı Hilmi Cad. No: 10');
      await readyForRoute('Keçiören', 'Fatih Cad. No: 4');
      planner.calls = [];
      const started = await post('/api/courier/tasks/start', courier).expect(200);
      expect(planner.calls).toHaveLength(1);
      expect(started.body.map((task: { routeSequence: number | null }) => task.routeSequence).sort()).toEqual([1, 2]);
      const events = await dataSource.getRepository(OutboxMessage).find({ where: { eventType: EVENTS.ShipmentOutForDelivery }, order: { createdAt: 'DESC' }, take: 2 });
      expect(events.map((row) => (row.envelope.payload as { routeSequence: number }).routeSequence).sort()).toEqual([1, 2]);
    });

    it('kapasiteye sığmayan görev sıraya alınmaz ve ayrıca bildirilir', async () => {
      await readyForRoute('Çankaya', 'Bir Sok. No: 1');
      await readyForRoute('Çankaya', 'İki Sok. No: 2');
      // Araç kapasitesini Rota servisinin gördüğü kadar daraltmak için sahte yalnızca isteği değiştirir.
      const original = planner.optimize.bind(planner);
      planner.optimize = (request) => original({ ...request, vehicleCapacity: 2 });
      try {
        const route = (await post('/api/courier/tasks/route', courier).expect(200)).body;
        expect(route.stops).toHaveLength(1);
        expect(route.unscheduled).toHaveLength(1);
        expect(route.message).toContain('kapasitesine sığmadığı');
      } finally {
        planner.optimize = original;
      }
    });

    it('bir paket teslim edilince yeniden hesaplanan rota kalan duraklara göre kısalır', async () => {
      await readyForRoute('Çankaya', 'Birinci Sok. No: 1');
      await readyForRoute('Keçiören', 'İkinci Sok. No: 2');
      await readyForRoute('Yenimahalle', 'Üçüncü Sok. No: 3');
      const before = (await post('/api/courier/tasks/route', courier).expect(200)).body;
      expect(before.stops).toHaveLength(3);
      await post('/api/courier/tasks/start', courier).expect(200);

      await post(`/api/courier/tasks/${before.stops[0].taskId}/deliver`, courier, { receivedBy: 'Fatma Demir', relationship: 'SELF' }).expect(200);
      const after = (await post('/api/courier/tasks/route', courier).expect(200)).body;
      expect(after.stops).toHaveLength(2);
      expect(after.stops.map((stop: { sequence: number }) => stop.sequence)).toEqual([1, 2]);
      expect(after.stops.some((stop: { taskId: string }) => stop.taskId === before.stops[0].taskId)).toBe(false);
      expect(after.totalDistanceKm).toBeLessThan(before.totalDistanceKm);
      // Teslim edilen görevin sırası dağıtım listesinden de kalkar; kalanlar 1..2 yeniden numaralanır
      const tasks = (await get('/api/courier/tasks', courier).expect(200)).body as { routeSequence: number }[];
      expect(tasks.map((task) => task.routeSequence)).toEqual([1, 2]);
    });

    it('aynı adresteki duraklardan biri teslim edilince toplam mesafe değişmez (yalnızca durak sayısı azalır)', async () => {
      planner.roads = 'STRAIGHT';
      await readyForRoute('Çankaya', 'Aynı Sok. No: 9');
      await readyForRoute('Çankaya', 'Aynı Sok. No: 9');
      await readyForRoute('Keçiören', 'Başka Sok. No: 4');
      const before = (await post('/api/courier/tasks/route', courier).expect(200)).body;
      await post('/api/courier/tasks/start', courier).expect(200);
      const sameAddress = before.stops.filter((stop: { addressLine: string }) => stop.addressLine === 'Aynı Sok. No: 9');
      await post(`/api/courier/tasks/${sameAddress[0].taskId}/deliver`, courier, { receivedBy: 'Fatma Demir', relationship: 'SELF' }).expect(200);
      const after = (await post('/api/courier/tasks/route', courier).expect(200)).body;
      expect(after.stops).toHaveLength(2);
      expect(after.totalDistanceKm).toBe(before.totalDistanceKm);
    });

    it('görevi olmayan kurye için boş rota döner; başka roller erişemez', async () => {
      const route = (await post('/api/courier/tasks/route', courier).expect(200)).body;
      expect(route.stops).toEqual([]);
      expect(route.optimized).toBe(true);
      await post('/api/courier/tasks/route', ank).expect(403);
      await post('/api/courier/tasks/route', customerToken).expect(403);
    });
  });
});
