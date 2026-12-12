import { dlqTopic, EVENTS, TOPICS, topicFor } from './catalog';
import { createEvent, InvalidEventError, parseEnvelope } from './envelope';

describe('olay zarfı', () => {
  it('her olaya benzersiz kimlik, zaman ve sürüm verir', () => {
    const a = createEvent(EVENTS.ShipmentCreated, 'shp-1', { trackingNumber: 'KT123' });
    const b = createEvent(EVENTS.ShipmentCreated, 'shp-1', { trackingNumber: 'KT123' });
    expect(a.eventId).not.toEqual(b.eventId);
    expect(a.version).toBe(1);
    expect(new Date(a.occurredAt).toString()).not.toBe('Invalid Date');
    expect(a.aggregateId).toBe('shp-1');
  });

  it('geçerli bir mesajı geri okur', () => {
    const event = createEvent(EVENTS.PaymentCompleted, 'shp-2', { amount: 120 });
    expect(parseEnvelope(Buffer.from(JSON.stringify(event)))).toEqual(event);
  });

  it.each([
    ['boş gövde', null],
    ['geçersiz JSON', '{bozuk'],
    ['eksik eventId', JSON.stringify({ eventType: 'X', version: 1, occurredAt: 'now', aggregateId: 'a', payload: {} })],
    ['eksik payload', JSON.stringify({ eventId: 'e', eventType: 'X', version: 1, occurredAt: 'now', aggregateId: 'a' })],
  ])('bozuk mesajı reddeder: %s', (_name, raw) => {
    expect(() => parseEnvelope(raw)).toThrow(InvalidEventError);
  });
});

describe('olay kataloğu', () => {
  it('her olayı yayınlayan servisin konusuna eşler', () => {
    expect(topicFor(EVENTS.ShipmentRequested)).toBe(TOPICS.shipment);
    expect(topicFor(EVENTS.PaymentFailed)).toBe(TOPICS.billing);
    expect(topicFor(EVENTS.ShipmentDelivered)).toBe(TOPICS.dispatch);
    expect(topicFor(EVENTS.LiveTrackingLinkCreated)).toBe(TOPICS.location);
    expect(topicFor(EVENTS.CourierLocationUpdated)).toBe(TOPICS.courierLocations);
  });

  it('katalogdaki 19 olayın hepsinin bir konusu vardır', () => {
    const names = Object.values(EVENTS);
    expect(names).toHaveLength(19);
    for (const name of names) expect(() => topicFor(name)).not.toThrow();
  });

  it('bilinmeyen olay türünde hata verir', () => {
    expect(() => topicFor('Unknown')).toThrow();
  });

  it('hata kuyruğu adını servis adından türetir', () => {
    expect(dlqTopic('notification')).toBe('notification.dlq');
  });
});
