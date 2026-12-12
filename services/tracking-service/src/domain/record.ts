import { EVENTS } from '@kargo/platform';

/** Müşterinin gördüğü durumlar; Gönderi servisindeki durum adlarıyla aynıdır. */
export type TrackingStatus =
  | 'CREATED'
  | 'ACCEPTED_AT_BRANCH'
  | 'IN_TRANSIT'
  | 'AT_HUB'
  | 'AT_DESTINATION_BRANCH'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERY_FAILED'
  | 'RETURNING'
  | 'DELIVERED'
  | 'RETURNED_TO_SENDER'
  | 'CANCELLED';

export const STATUS_LABELS: Record<TrackingStatus, string> = {
  CREATED: 'Gönderi oluşturuldu, şubeye bekleniyor',
  ACCEPTED_AT_BRANCH: 'Şubede kabul edildi',
  IN_TRANSIT: 'Transferde',
  AT_HUB: 'Transfer merkezinde',
  AT_DESTINATION_BRANCH: 'Varış şubesinde',
  OUT_FOR_DELIVERY: 'Dağıtımda',
  DELIVERY_FAILED: 'Teslim edilemedi, şubede bekliyor',
  RETURNING: 'İade sürecinde',
  DELIVERED: 'Teslim edildi',
  RETURNED_TO_SENDER: 'Göndericiye iade edildi',
  CANCELLED: 'İptal edildi',
};

/** Belgede saklanan, müşteriye gösterilebilir tek bir hareket. Kişisel veri içermez. */
export interface TrackingEvent {
  eventId: string;
  type: string;
  occurredAt: string;
  title: string;
  description?: string;
  location?: string;
}

/** MongoDB belgesi (_id = takip numarası). version, iyimser eşzamanlılık denetimi içindir. */
export interface TrackingRecord {
  _id: string;
  shipmentId: string;
  originCity: string;
  destinationCity: string;
  status: TrackingStatus;
  senderMasked?: string;
  recipientMasked?: string;
  lastOccurredAt: string;
  createdAt: string;
  events: TrackingEvent[];
  version: number;
}

/** Olay zarfının takip için okunan alanları (tolerant reader). */
interface EnvelopeLike {
  eventId: string;
  eventType: string;
  occurredAt: string;
  aggregateId: string;
  payload: Record<string, unknown>;
}

const RELATIONSHIP_LABELS: Record<string, string> = {
  SELF: 'Alıcının kendisi',
  FAMILY_MEMBER: 'Aile bireyi',
  NEIGHBOR: 'Komşu',
  SITE_STAFF: 'Site veya bina görevlisi',
};

const CANCEL_REASON_LABELS: Record<string, string> = {
  CUSTOMER_REQUEST: 'Gönderi sahibi iptal etti',
  PAYMENT_TIMEOUT: 'Ödeme süresi doldu',
  PAYMENT_ATTEMPTS_EXHAUSTED: 'Ödeme deneme hakkı doldu',
  NOT_DROPPED_OFF: 'Paket süresi içinde şubeye getirilmedi',
};

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

/** "Ayşe Yılmaz" → "A*** Y***": takip sayfası herkese açık olduğu için adlar maskelenir. */
export function maskName(name: string | undefined): string | undefined {
  const parts = name?.trim().split(/\s+/).filter(Boolean);
  if (!parts?.length) return undefined;
  return parts
    .map((part) => `${[...part][0]}***`)
    .join(' ');
}

const partyName = (party: unknown): string | undefined =>
  party && typeof party === 'object' ? text((party as Record<string, unknown>).name) : undefined;

interface Mapped {
  status?: TrackingStatus;
  /** İade yolculuğunda durum RETURNING kalır; hareket yine zaman çizelgesine yazılır. */
  event: Omit<TrackingEvent, 'eventId' | 'type' | 'occurredAt'>;
}

/**
 * Olayı müşteri diline çevirir. Metinler yapısal alanlardan burada üretilir; başka servislerin
 * serbest metin "note" alanına güvenilmez, böylece takip sayfasına istemeden kişisel veri sızmaz.
 */
function describe(envelope: EnvelopeLike, current: TrackingStatus | undefined): Mapped | null {
  const p = envelope.payload;
  const location = text(p.branchName) ?? text(p.city);
  const returnLeg = p.leg === 'RETURN' || current === 'RETURNING';
  switch (envelope.eventType) {
    case EVENTS.ShipmentCreated:
      return { status: 'CREATED', event: { title: 'Gönderi oluşturuldu', description: 'Paketin şubeye teslim edilmesi bekleniyor' } };
    case EVENTS.ShipmentCancelled:
      return {
        status: 'CANCELLED',
        event: { title: 'Gönderi iptal edildi', description: CANCEL_REASON_LABELS[String(p.reason)] },
      };
    case EVENTS.ShipmentAcceptedAtBranch:
      return { status: 'ACCEPTED_AT_BRANCH', event: { title: 'Şubede kabul edildi', location } };
    case EVENTS.ShipmentDepartedToHub:
      return { status: returnLeg ? undefined : 'IN_TRANSIT', event: { title: returnLeg ? 'İade paketi transfere çıktı' : 'Transfere çıktı', location } };
    case EVENTS.ShipmentArrivedAtHub:
      return { status: returnLeg ? undefined : 'AT_HUB', event: { title: returnLeg ? 'İade paketi transfer merkezine ulaştı' : 'Transfer merkezine ulaştı', location } };
    case EVENTS.ShipmentArrivedAtDestination:
      return {
        status: returnLeg ? undefined : 'AT_DESTINATION_BRANCH',
        event: { title: returnLeg ? 'İade paketi gönderici şubesine ulaştı' : 'Varış şubesine ulaştı', location },
      };
    case EVENTS.ShipmentOutForDelivery:
      return { status: 'OUT_FOR_DELIVERY', event: { title: 'Dağıtıma çıktı', description: 'Paket kurye ile adresinize doğru yolda', location } };
    case EVENTS.ShipmentDelivered: {
      const byBranch = p.deliveryType === 'BRANCH';
      const receiver = maskName(text(p.receivedBy));
      const relationship = RELATIONSHIP_LABELS[String(p.relationship)];
      const description = receiver ? `Teslim alan: ${receiver}${!byBranch && relationship ? ` (${relationship})` : ''}` : undefined;
      return { status: 'DELIVERED', event: { title: byBranch ? 'Şubeden teslim alındı' : 'Adrese teslim edildi', description, location: byBranch ? location : undefined } };
    }
    case EVENTS.DeliveryFailed: {
      const left = typeof p.attemptsLeft === 'number' ? p.attemptsLeft : undefined;
      const tail = left === undefined ? '' : left > 0 ? ' Yeniden dağıtıma çıkarılacak.' : ' Paket şubede bekletilecek.';
      return {
        status: 'DELIVERY_FAILED',
        event: { title: 'Teslim edilemedi', description: `${text(p.reasonLabel) ?? 'Teslimat tamamlanamadı'}.${tail}`, location },
      };
    }
    case EVENTS.ShipmentReturnInitiated:
      return { status: 'RETURNING', event: { title: 'İade süreci başlatıldı', description: text(p.reasonLabel), location } };
    case EVENTS.ShipmentReturnedToSender:
      return { status: 'RETURNED_TO_SENDER', event: { title: 'Göndericiye iade edildi', location } };
    default:
      return null;
  }
}

export const TRACKED_EVENTS: readonly string[] = [
  EVENTS.ShipmentCreated,
  EVENTS.ShipmentCancelled,
  EVENTS.ShipmentAcceptedAtBranch,
  EVENTS.ShipmentDepartedToHub,
  EVENTS.ShipmentArrivedAtHub,
  EVENTS.ShipmentArrivedAtDestination,
  EVENTS.ShipmentOutForDelivery,
  EVENTS.ShipmentDelivered,
  EVENTS.DeliveryFailed,
  EVENTS.ShipmentReturnInitiated,
  EVENTS.ShipmentReturnedToSender,
];

/**
 * Olayı kayda uygular; saf fonksiyondur (veritabanı yok, test edilebilir). Değişmeyen kayıt için null döner:
 *  - aynı eventId ikinci kez gelirse (idempotency, inbox'ın karşılığı),
 *  - takip için anlamlı olmayan bir olay gelirse.
 * Durum yalnızca olay, kayıttaki en yeni olaydan eski değilse güncellenir; sıra dışı gelen eski olay
 * yalnızca zaman çizelgesine eklenir.
 */
export function applyEvent(record: TrackingRecord | null, envelope: EnvelopeLike): TrackingRecord | null {
  if (record?.events.some((existing) => existing.eventId === envelope.eventId)) return null;
  const mapped = describe(envelope, record?.status);
  if (!mapped) return null;
  const p = envelope.payload;
  const trackingNumber = text(p.trackingNumber);
  if (!trackingNumber) return null;

  const base: TrackingRecord = record ?? {
    _id: trackingNumber,
    shipmentId: envelope.aggregateId,
    originCity: text(p.originCity) ?? '',
    destinationCity: text(p.destinationCity) ?? '',
    status: mapped.status ?? 'CREATED',
    lastOccurredAt: envelope.occurredAt,
    createdAt: envelope.occurredAt,
    events: [],
    version: 0,
  };

  const events = [
    ...base.events,
    { eventId: envelope.eventId, type: envelope.eventType, occurredAt: envelope.occurredAt, ...mapped.event },
  ].sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));

  const newest = Date.parse(envelope.occurredAt) >= Date.parse(base.lastOccurredAt);
  const next: TrackingRecord = { ...base, events };
  if (envelope.eventType === EVENTS.ShipmentCreated) {
    next.senderMasked = maskName(partyName(p.sender));
    next.recipientMasked = maskName(partyName(p.recipient));
    next.originCity = text(p.originCity) ?? next.originCity;
    next.destinationCity = text(p.destinationCity) ?? next.destinationCity;
  }
  if (!next.originCity) next.originCity = text(p.originCity) ?? '';
  if (!next.destinationCity) next.destinationCity = text(p.destinationCity) ?? '';
  if (newest || !record) {
    if (mapped.status) next.status = mapped.status;
    next.lastOccurredAt = envelope.occurredAt;
  }
  return next;
}

export type PublicEvent = Omit<TrackingEvent, 'eventId' | 'type'>;

export interface PublicTracking {
  trackingNumber: string;
  status: TrackingStatus;
  statusLabel: string;
  originCity: string;
  destinationCity: string;
  senderMasked?: string;
  recipientMasked?: string;
  updatedAt: string;
  events: PublicEvent[];
}

/** API yanıtı: eventId ve iç alanlar dışarıya verilmez. */
export function toPublic(record: TrackingRecord): PublicTracking {
  return {
    trackingNumber: record._id,
    status: record.status,
    statusLabel: STATUS_LABELS[record.status],
    originCity: record.originCity,
    destinationCity: record.destinationCity,
    senderMasked: record.senderMasked,
    recipientMasked: record.recipientMasked,
    updatedAt: record.lastOccurredAt,
    events: record.events.map(({ eventId: _eventId, type: _type, ...rest }) => rest),
  };
}
