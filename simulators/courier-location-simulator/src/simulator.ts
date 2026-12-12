import { EVENTS, EventEnvelope } from '@kargo/platform';
import { randomUUID } from 'node:crypto';

export interface LatLng {
  lat: number;
  lng: number;
}

interface Stop {
  shipmentId: string;
  destination: LatLng;
  /** Rota sırası; yoksa geliş sırası kullanılır. */
  sequence: number | null;
  addedAt: number;
}

/** Kuryenin şu anki durağına giden yol: köşe noktaları ve bunlardan hangisine doğru gidildiği. */
interface Leg {
  shipmentId: string;
  points: LatLng[];
  next: number;
}

interface SimCourier {
  courierId: string;
  position: LatLng;
  stops: Stop[];
  leg: Leg | null;
  /** Durağa varıldı; kurye teslimat işlemini (teslim et / teslim edilemedi) yapana kadar bekler. */
  waiting: boolean;
}

export interface SimulatorOptions {
  /** Gerçek hız, km/sa. Konum olaylarında bu değer bildirilir. */
  speedKmh: number;
  /** Hareketi hızlandırır: 8 ise kurye 8 kat hızlı ilerler (gösterimde şehir içi rota birkaç dakikada biter). */
  speedFactor: number;
  /** İki konum bildirimi arası süre, saniye. */
  tickSeconds: number;
  /** Bundan eski dağıtım olayları yok sayılır (canlı bağlantının geçerlilik süresiyle aynı). */
  maxEventAgeHours: number;
}

export type Publish = (event: EventEnvelope) => Promise<void>;

/**
 * İki nokta arasındaki yolun köşe noktaları. Yol hesaplanamıyorsa null döner ve kurye düz çizgide ilerler.
 * Hata fırlatabilir; simülatör bunu da düz çizgiye çevirir.
 */
export type RoadPathProvider = (from: LatLng, to: LatLng) => Promise<LatLng[] | null>;

const EARTH_KM = 6371;
const rad = (deg: number): number => (deg * Math.PI) / 180;

export function distanceKm(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.sqrt(h));
}

const isPoint = (value: unknown): value is LatLng => {
  const v = value as Partial<LatLng> | null | undefined;
  return !!v && typeof v.lat === 'number' && typeof v.lng === 'number' && Number.isFinite(v.lat) && Number.isFinite(v.lng);
};

/**
 * Kurye hareketi simülasyonu (FR-28). Dağıtım olaylarından kuryeleri ve duraklarını öğrenir; her turda
 * kuryeyi sıradaki durağa giden yolda (yol alınamazsa düz çizgide) ilerletir ve konumunu yayımlar. Durakta, kurye teslimat işlemini
 * yapana kadar (ShipmentDelivered / DeliveryFailed) bekler, sonra sıradaki durağa geçer. Ağ ve zamandan bağımsızdır:
 * olaylar ve saat dışarıdan verilir, böylece birim testle sınanır.
 */
export class CourierSimulator {
  private readonly couriers = new Map<string, SimCourier>();
  /** shipmentId -> courierId */
  private readonly stopOwner = new Map<string, string>();

  constructor(
    private readonly publish: Publish,
    private readonly options: SimulatorOptions,
    private readonly now: () => number = Date.now,
    private readonly roadPath: RoadPathProvider = async () => null,
  ) {}

  get activeCouriers(): number {
    return this.couriers.size;
  }

  /** Dağıtım olaylarını işler. Hata fırlatmaz; tanınmayan veya eksik olaylar atlanır. */
  onEvent(event: EventEnvelope): void {
    const p = event.payload as Record<string, unknown>;
    const shipmentId = typeof p.shipmentId === 'string' ? p.shipmentId : undefined;
    if (!shipmentId) return;

    if (event.eventType === EVENTS.ShipmentOutForDelivery) {
      if (this.now() - Date.parse(event.occurredAt) > this.options.maxEventAgeHours * 3_600_000) return;
      const courierId = typeof p.courierId === 'string' ? p.courierId : undefined;
      if (!courierId || !isPoint(p.destination)) return;
      if (this.stopOwner.has(shipmentId)) return; // tekrar gelen olay
      let courier = this.couriers.get(courierId);
      if (!courier) {
        courier = { courierId, position: isPoint(p.depot) ? { ...p.depot } : { ...p.destination }, stops: [], leg: null, waiting: false };
        this.couriers.set(courierId, courier);
      }
      courier.stops.push({ shipmentId, destination: { ...p.destination }, sequence: typeof p.routeSequence === 'number' ? p.routeSequence : null, addedAt: this.now() });
      this.stopOwner.set(shipmentId, courierId);
      return;
    }

    if (event.eventType === EVENTS.ShipmentDelivered || event.eventType === EVENTS.DeliveryFailed || event.eventType === EVENTS.ShipmentReturnInitiated) {
      this.removeStop(shipmentId);
    }
  }

  private removeStop(shipmentId: string): void {
    const courierId = this.stopOwner.get(shipmentId);
    if (!courierId) return;
    this.stopOwner.delete(shipmentId);
    const courier = this.couriers.get(courierId);
    if (!courier) return;
    const [current] = this.orderedStops(courier);
    if (current?.shipmentId === shipmentId) courier.waiting = false;
    courier.stops = courier.stops.filter((stop) => stop.shipmentId !== shipmentId);
    if (courier.leg?.shipmentId === shipmentId) courier.leg = null;
  }

  private orderedStops(courier: SimCourier): Stop[] {
    return [...courier.stops].sort((a, b) => (a.sequence ?? Number.MAX_SAFE_INTEGER) - (b.sequence ?? Number.MAX_SAFE_INTEGER) || a.addedAt - b.addedAt);
  }

  /** Kurye durağa giderken izleyeceği yol; durak değişince yeniden istenir. Yol alınamazsa düz çizgidir. */
  private async legTo(courier: SimCourier, target: Stop): Promise<Leg> {
    if (courier.leg?.shipmentId === target.shipmentId) return courier.leg;
    let road: LatLng[] | null = null;
    try {
      road = await this.roadPath(courier.position, target.destination);
    } catch {
      road = null;
    }
    const valid = road && road.length >= 2 && road.every(isPoint) ? road : null;
    const points = valid ? [{ ...courier.position }, ...valid] : [{ ...courier.position }, { ...target.destination }];
    courier.leg = { shipmentId: target.shipmentId, points, next: 1 };
    return courier.leg;
  }

  /** Kuryeyi yol üzerinde stepKm kadar ilerletir; yolun sonuna vardıysa true döner. */
  private advance(courier: SimCourier, leg: Leg, stepKm: number): boolean {
    let budget = stepKm;
    while (leg.next < leg.points.length) {
      const point = leg.points[leg.next];
      const segment = distanceKm(courier.position, point);
      if (segment <= budget) {
        courier.position = { ...point };
        budget -= segment;
        leg.next += 1;
      } else {
        const ratio = budget / segment;
        courier.position = {
          lat: courier.position.lat + (point.lat - courier.position.lat) * ratio,
          lng: courier.position.lng + (point.lng - courier.position.lng) * ratio,
        };
        return false;
      }
    }
    return true;
  }

  /** Bir zaman adımı: her kurye ilerler ve konumunu yayımlar. Duraksız kalan kurye listeden çıkar. */
  async tick(): Promise<void> {
    const stepKm = (this.options.speedKmh * this.options.speedFactor * this.options.tickSeconds) / 3600;
    for (const courier of [...this.couriers.values()]) {
      const [target] = this.orderedStops(courier);
      if (!target) {
        this.couriers.delete(courier.courierId);
        continue;
      }
      let speed = this.options.speedKmh;
      if (courier.waiting) {
        speed = 0;
      } else {
        const leg = await this.legTo(courier, target);
        if (this.advance(courier, leg, stepKm)) {
          courier.waiting = true;
          speed = 0;
        }
      }
      await this.publish({
        eventId: randomUUID(),
        eventType: EVENTS.CourierLocationUpdated,
        version: 1,
        occurredAt: new Date(this.now()).toISOString(),
        aggregateId: courier.courierId,
        payload: {
          courierId: courier.courierId,
          lat: Math.round(courier.position.lat * 1e6) / 1e6,
          lng: Math.round(courier.position.lng * 1e6) / 1e6,
          speedKmh: speed,
          at: new Date(this.now()).toISOString(),
        },
      });
    }
  }
}
