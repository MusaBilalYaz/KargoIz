import { createEvent, EVENTS, EventEnvelope } from '@kargo/platform';
import { CourierSimulator, distanceKm } from './simulator';

const depot = { lat: 39.92, lng: 32.85 };
const near = { lat: 39.93, lng: 32.85 }; // ~1,1 km
const far = { lat: 39.99, lng: 32.85 }; // ~7,8 km

const options = { speedKmh: 30, speedFactor: 8, tickSeconds: 3, maxEventAgeHours: 12 }; // tur başına 0,2 km

const out = (shipmentId: string, destination: { lat: number; lng: number }, extra: Record<string, unknown> = {}) =>
  createEvent(EVENTS.ShipmentOutForDelivery, shipmentId, { shipmentId, courierId: 'c1', depot, destination, ...extra });

describe('CourierSimulator', () => {
  let published: EventEnvelope[];
  let clock: number;
  let sim: CourierSimulator;

  beforeEach(() => {
    published = [];
    clock = Date.now();
    sim = new CourierSimulator(async (event) => void published.push(event), options, () => clock);
  });

  const positions = () => published.map((e) => e.payload as { lat: number; lng: number; speedKmh: number; courierId: string });

  it('dağıtım olmadan konum yayımlamaz', async () => {
    await sim.tick();
    expect(published).toHaveLength(0);
  });

  it('kuryeyi depodan hedefe doğru her turda yaklaştırır', async () => {
    sim.onEvent(out('s1', near));
    await sim.tick();
    await sim.tick();
    const [a, b] = positions();
    expect(distanceKm(depot, a)).toBeCloseTo(0.2, 1);
    expect(distanceKm(depot, b)).toBeCloseTo(0.4, 1);
    expect(a.speedKmh).toBe(30);
    expect(published[0].eventType).toBe(EVENTS.CourierLocationUpdated);
    expect(published[0].aggregateId).toBe('c1');
  });

  it('durağa varınca durur ve teslimat olayını bekler', async () => {
    sim.onEvent(out('s1', near));
    for (let i = 0; i < 8; i += 1) await sim.tick(); // 1,1 km / 0,2 km => 6. turda varır
    const last = positions().slice(-3);
    expect(last.every((p) => p.speedKmh === 0)).toBe(true);
    expect(last[0].lat).toBeCloseTo(near.lat, 5);
    expect(last[0].lat).toBe(last[2].lat);
  });

  it('teslimattan sonra sıradaki durağa geçer; rota sırasına uyar', async () => {
    sim.onEvent(out('far', far, { routeSequence: 2 }));
    sim.onEvent(out('near', near, { routeSequence: 1 })); // sonra gelse de önce gidilir
    for (let i = 0; i < 8; i += 1) await sim.tick();
    expect(positions().at(-1)).toMatchObject({ lat: near.lat, speedKmh: 0 });

    sim.onEvent(createEvent(EVENTS.ShipmentDelivered, 'near', { shipmentId: 'near' }));
    await sim.tick();
    expect(positions().at(-1)?.speedKmh).toBe(30);
    expect(positions().at(-1)?.lat).toBeGreaterThan(near.lat);
  });

  it('başarısız teslimat da kuryeyi serbest bırakır', async () => {
    sim.onEvent(out('s1', near));
    sim.onEvent(out('s2', far, { routeSequence: 2 }));
    for (let i = 0; i < 8; i += 1) await sim.tick();
    sim.onEvent(createEvent(EVENTS.DeliveryFailed, 's1', { shipmentId: 's1' }));
    await sim.tick();
    expect(positions().at(-1)?.speedKmh).toBe(30);
  });

  it('tüm duraklar bitince kurye listeden çıkar ve konum yayını durur', async () => {
    sim.onEvent(out('s1', near));
    for (let i = 0; i < 8; i += 1) await sim.tick();
    sim.onEvent(createEvent(EVENTS.ShipmentDelivered, 's1', { shipmentId: 's1' }));
    await sim.tick();
    expect(sim.activeCouriers).toBe(0);
    const count = published.length;
    await sim.tick();
    expect(published).toHaveLength(count);
  });

  it('aynı olay iki kez gelirse tek durak oluşur', async () => {
    const event = out('s1', near);
    sim.onEvent(event);
    sim.onEvent(event);
    expect(sim.activeCouriers).toBe(1);
    sim.onEvent(createEvent(EVENTS.ShipmentDelivered, 's1', { shipmentId: 's1' }));
    await sim.tick();
    expect(sim.activeCouriers).toBe(0);
  });

  it('çok eski dağıtım olayını ve eksik alanlı olayı yok sayar', () => {
    sim.onEvent({ ...out('old', near), occurredAt: new Date(clock - 13 * 3_600_000).toISOString() });
    sim.onEvent(createEvent(EVENTS.ShipmentOutForDelivery, 'x', { shipmentId: 'x' }));
    expect(sim.activeCouriers).toBe(0);
  });

  it('iki kurye birbirinden bağımsız ilerler', async () => {
    sim.onEvent(out('a', near, { courierId: 'c1' }));
    sim.onEvent(out('b', far, { courierId: 'c2' }));
    await sim.tick();
    expect(positions().map((p) => p.courierId).sort()).toEqual(['c1', 'c2']);
  });

  describe('karayolu çizgisi', () => {
    // Depodan önce batıya, sonra kuzeye giden L biçiminde yol; düz çizgi bu köşeyi kesecekti.
    const corner = { lat: depot.lat, lng: 32.835 };
    const target = { lat: 39.935, lng: 32.835 };
    const lShape = [corner, target];

    it('yol köşe noktalarından geçer ve düz çizgiyi kesmez', async () => {
      const calls: unknown[] = [];
      const withRoad = new CourierSimulator(
        async (event) => void published.push(event),
        options,
        () => clock,
        async (from, to) => {
          calls.push([from, to]);
          return lShape;
        },
      );
      withRoad.onEvent(out('s1', target));
      for (let i = 0; i < 12; i += 1) await withRoad.tick();
      const track = positions();
      // 1. ayak ~1,3 km (6-7 tur), sonra kuzeye. Hiçbir konum düz çizgi üstünde (enlem ve boylam birlikte değişirken) olmaz.
      const cornerVisit = track.findIndex((p) => Math.abs(p.lat - depot.lat) < 1e-6 && Math.abs(p.lng - corner.lng) < 1e-3);
      expect(cornerVisit).toBeGreaterThanOrEqual(0);
      for (const p of track) {
        const onFirstLeg = Math.abs(p.lat - depot.lat) < 1e-6;
        const onSecondLeg = Math.abs(p.lng - target.lng) < 1e-6;
        expect(onFirstLeg || onSecondLeg).toBe(true);
      }
      expect(calls).toHaveLength(1); // yol bir kez istenir, her turda değil
    });

    it('yolun sonunda durur ve bekler', async () => {
      const withRoad = new CourierSimulator(async (event) => void published.push(event), options, () => clock, async () => lShape);
      withRoad.onEvent(out('s1', target));
      for (let i = 0; i < 20; i += 1) await withRoad.tick();
      const last = positions().slice(-2);
      expect(last.every((p) => p.speedKmh === 0)).toBe(true);
      expect(last[1]).toMatchObject({ lat: target.lat, lng: target.lng });
    });

    it('yol servisi hata verir ya da boş dönerse düz çizgiyle devam eder', async () => {
      for (const provider of [async () => null, async () => { throw new Error('kapalı'); }, async () => [{ lat: 1, lng: 2 }]]) {
        published = [];
        const fallback = new CourierSimulator(async (event) => void published.push(event), options, () => clock, provider);
        fallback.onEvent(out('s1', near));
        await fallback.tick();
        expect(distanceKm(depot, positions()[0])).toBeCloseTo(0.2, 1);
        expect(positions()[0].lng).toBeCloseTo(depot.lng, 5);
      }
    });

    it('sıradaki durağa geçince o durak için yeni yol ister', async () => {
      const requested: { lat: number; lng: number }[] = [];
      const withRoad = new CourierSimulator(
        async (event) => void published.push(event),
        options,
        () => clock,
        async (_from, to) => {
          requested.push(to);
          return [to];
        },
      );
      withRoad.onEvent(out('near', near, { routeSequence: 1 }));
      withRoad.onEvent(out('far', far, { routeSequence: 2 }));
      for (let i = 0; i < 8; i += 1) await withRoad.tick();
      withRoad.onEvent(createEvent(EVENTS.ShipmentDelivered, 'near', { shipmentId: 'near' }));
      await withRoad.tick();
      expect(requested).toEqual([near, far]);
    });
  });
});
