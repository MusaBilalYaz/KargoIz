import { EVENTS } from '@kargo/platform';

/** Gönderinin 12 durumu (rapor 5.3). Durumun tek sahibi Gönderi servisidir. */
export const SHIPMENT_STATUSES = [
  'PENDING_PAYMENT',
  'CREATED',
  'ACCEPTED_AT_BRANCH',
  'IN_TRANSIT',
  'AT_HUB',
  'AT_DESTINATION_BRANCH',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'DELIVERY_FAILED',
  'RETURNING',
  'RETURNED_TO_SENDER',
  'CANCELLED',
] as const;

export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

export const STATUS_LABELS: Record<ShipmentStatus, string> = {
  PENDING_PAYMENT: 'Ödeme Bekliyor',
  CREATED: 'Oluşturuldu',
  ACCEPTED_AT_BRANCH: 'Şubede Kabul Edildi',
  IN_TRANSIT: 'Transferde',
  AT_HUB: 'Transfer Merkezinde',
  AT_DESTINATION_BRANCH: 'Varış Şubesinde',
  OUT_FOR_DELIVERY: 'Dağıtımda',
  DELIVERED: 'Teslim Edildi',
  DELIVERY_FAILED: 'Teslim Edilemedi',
  RETURNING: 'İade Sürecinde',
  RETURNED_TO_SENDER: 'Göndericiye İade Edildi',
  CANCELLED: 'İptal Edildi',
};

/**
 * İzin verilen geçişler. Tabloda olmayan her geçiş reddedilir
 * (örneğin Teslim Edildi'den Transferde'ye).
 */
export const TRANSITIONS: Record<ShipmentStatus, readonly ShipmentStatus[]> = {
  PENDING_PAYMENT: ['CREATED', 'CANCELLED'],
  CREATED: ['ACCEPTED_AT_BRANCH', 'CANCELLED'],
  ACCEPTED_AT_BRANCH: ['IN_TRANSIT'],
  IN_TRANSIT: ['AT_HUB', 'AT_DESTINATION_BRANCH'],
  AT_HUB: ['IN_TRANSIT', 'AT_DESTINATION_BRANCH'],
  AT_DESTINATION_BRANCH: ['OUT_FOR_DELIVERY', 'DELIVERED'],
  OUT_FOR_DELIVERY: ['DELIVERED', 'DELIVERY_FAILED'],
  DELIVERY_FAILED: ['OUT_FOR_DELIVERY', 'DELIVERED', 'RETURNING'],
  RETURNING: ['RETURNED_TO_SENDER'],
  DELIVERED: [],
  RETURNED_TO_SENDER: [],
  CANCELLED: [],
};

export const canTransition = (from: ShipmentStatus, to: ShipmentStatus): boolean => TRANSITIONS[from].includes(to);

/** Müşterinin iptal edebileceği durumlar: paket şubeye teslim edilmeden önce (FR-07). */
export const CANCELLABLE: readonly ShipmentStatus[] = ['PENDING_PAYMENT', 'CREATED'];

/** Şube ve Kurye servisinin olaylarının gönderi durumuna karşılığı. */
export const DISPATCH_EVENT_STATUS: Record<string, ShipmentStatus> = {
  [EVENTS.ShipmentAcceptedAtBranch]: 'ACCEPTED_AT_BRANCH',
  [EVENTS.ShipmentDepartedToHub]: 'IN_TRANSIT',
  [EVENTS.ShipmentArrivedAtHub]: 'AT_HUB',
  [EVENTS.ShipmentArrivedAtDestination]: 'AT_DESTINATION_BRANCH',
  [EVENTS.ShipmentOutForDelivery]: 'OUT_FOR_DELIVERY',
  [EVENTS.ShipmentDelivered]: 'DELIVERED',
  [EVENTS.DeliveryFailed]: 'DELIVERY_FAILED',
  [EVENTS.ShipmentReturnInitiated]: 'RETURNING',
  [EVENTS.ShipmentReturnedToSender]: 'RETURNED_TO_SENDER',
};

export type CancelReason = 'CUSTOMER_REQUEST' | 'PAYMENT_TIMEOUT' | 'PAYMENT_ATTEMPTS_EXHAUSTED' | 'NOT_DROPPED_OFF';

export const CANCEL_REASON_LABELS: Record<CancelReason, string> = {
  CUSTOMER_REQUEST: 'Müşteri iptal etti',
  PAYMENT_TIMEOUT: 'Ödeme süresi doldu',
  PAYMENT_ATTEMPTS_EXHAUSTED: 'Ödeme deneme hakkı doldu',
  NOT_DROPPED_OFF: 'Paket süresi içinde şubeye getirilmedi',
};
