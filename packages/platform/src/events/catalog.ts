/**
 * Olay adları ve konu (topic) eşlemesi (rapor 5.4 ve 7.5).
 * Burada yalnızca adlar ve konular paylaşılır; olayların içerik şemalarını her tüketici
 * kendi ihtiyacı kadar tanımlar (tolerant reader), böylece servisler alan modeli paylaşmaz.
 */
export const TOPICS = {
  identity: 'identity.events',
  shipment: 'shipment.events',
  billing: 'billing.events',
  dispatch: 'dispatch.events',
  location: 'location.events',
  courierLocations: 'courier.locations',
} as const;

export type Topic = (typeof TOPICS)[keyof typeof TOPICS];

export const EVENTS = {
  UserRegistered: 'UserRegistered',
  ShipmentRequested: 'ShipmentRequested',
  ShipmentCreated: 'ShipmentCreated',
  ShipmentCancelled: 'ShipmentCancelled',
  PaymentCompleted: 'PaymentCompleted',
  PaymentFailed: 'PaymentFailed',
  RefundIssued: 'RefundIssued',
  AdditionalChargeIssued: 'AdditionalChargeIssued',
  ShipmentAcceptedAtBranch: 'ShipmentAcceptedAtBranch',
  ShipmentDepartedToHub: 'ShipmentDepartedToHub',
  ShipmentArrivedAtHub: 'ShipmentArrivedAtHub',
  ShipmentArrivedAtDestination: 'ShipmentArrivedAtDestination',
  ShipmentOutForDelivery: 'ShipmentOutForDelivery',
  ShipmentDelivered: 'ShipmentDelivered',
  DeliveryFailed: 'DeliveryFailed',
  ShipmentReturnInitiated: 'ShipmentReturnInitiated',
  ShipmentReturnedToSender: 'ShipmentReturnedToSender',
  LiveTrackingLinkCreated: 'LiveTrackingLinkCreated',
  CourierLocationUpdated: 'CourierLocationUpdated',
} as const;

export type EventType = (typeof EVENTS)[keyof typeof EVENTS];

const EVENT_TOPICS: Record<EventType, Topic> = {
  UserRegistered: TOPICS.identity,
  ShipmentRequested: TOPICS.shipment,
  ShipmentCreated: TOPICS.shipment,
  ShipmentCancelled: TOPICS.shipment,
  PaymentCompleted: TOPICS.billing,
  PaymentFailed: TOPICS.billing,
  RefundIssued: TOPICS.billing,
  AdditionalChargeIssued: TOPICS.billing,
  ShipmentAcceptedAtBranch: TOPICS.dispatch,
  ShipmentDepartedToHub: TOPICS.dispatch,
  ShipmentArrivedAtHub: TOPICS.dispatch,
  ShipmentArrivedAtDestination: TOPICS.dispatch,
  ShipmentOutForDelivery: TOPICS.dispatch,
  ShipmentDelivered: TOPICS.dispatch,
  DeliveryFailed: TOPICS.dispatch,
  ShipmentReturnInitiated: TOPICS.dispatch,
  ShipmentReturnedToSender: TOPICS.dispatch,
  LiveTrackingLinkCreated: TOPICS.location,
  CourierLocationUpdated: TOPICS.courierLocations,
};

export function topicFor(eventType: string): Topic {
  const topic = EVENT_TOPICS[eventType as EventType];
  if (!topic) {
    throw new Error(`Katalogda olmayan olay türü: ${eventType}`);
  }
  return topic;
}

/** Bir tüketici servisin 3 denemede işleyemediği mesajların gittiği hata kuyruğu. */
export const dlqTopic = (serviceName: string): string => `${serviceName}.dlq`;
