import type { DataSource, EntityManager } from 'typeorm';
import { createEvent } from '../events/envelope';
import { processOnce } from '../inbox/inbox';
import { OutboxMessage } from './outbox-message.entity';
import { appendToOutbox, toTopicMessages } from './outbox';

function row(partial: Partial<OutboxMessage>): OutboxMessage {
  return Object.assign(new OutboxMessage(), {
    traceparent: null,
    sentAt: null,
    createdAt: new Date(),
    ...partial,
  });
}

// Outbox: olay, durum değişikliğiyle aynı işlemde tabloya yazılır; Kafka'ya gönderimi ayrı bir yayıncı yapar.
describe('outbox', () => {
  it('olayları doğru konu, anahtar ve iz bilgisiyle yazar', async () => {
    const insert = jest.fn();
    const manager = { create: (_: unknown, value: object) => value, insert } as unknown as EntityManager;
    const created = createEvent('ShipmentCreated', 'shp-9', { trackingNumber: 'KT9' });
    const cancelled = createEvent('ShipmentCancelled', 'shp-9', { reason: 'CUSTOMER' });

    await appendToOutbox(manager, [created, cancelled], '00-abc-def-01');

    const rows = insert.mock.calls[0][1];
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      id: created.eventId,
      aggregateId: 'shp-9',
      topic: 'shipment.events',
      eventType: 'ShipmentCreated',
      traceparent: '00-abc-def-01',
      sentAt: null,
    });
  });

  it('boş listede veritabanına dokunmaz', async () => {
    const insert = jest.fn();
    await appendToOutbox({ insert } as unknown as EntityManager, []);
    expect(insert).not.toHaveBeenCalled();
  });

  it('kayıtları konuya göre gruplar ve sırayı korur', () => {
    const messages = toTopicMessages([
      row({ id: '1', topic: 'dispatch.events', aggregateId: 'a', eventType: 'ShipmentOutForDelivery', envelope: { n: 1 } as never }),
      row({ id: '2', topic: 'shipment.events', aggregateId: 'b', eventType: 'ShipmentCreated', envelope: { n: 2 } as never }),
      row({ id: '3', topic: 'dispatch.events', aggregateId: 'a', eventType: 'ShipmentDelivered', envelope: { n: 3 } as never, traceparent: 'tp' }),
    ]);
    expect(messages.map((m) => m.topic)).toEqual(['dispatch.events', 'shipment.events']);
    const dispatch = messages[0].messages;
    expect(dispatch.map((m) => JSON.parse(String(m.value)).n)).toEqual([1, 3]);
    expect(dispatch[0].key).toBe('a');
    expect(dispatch[1].headers).toEqual({ eventType: 'ShipmentDelivered', traceparent: 'tp' });
  });
});

// Inbox: aynı olay iki kez gelse bile işleyici yalnızca bir kez çalışır.
describe('inbox (idempotent tüketim)', () => {
  function fakeDataSource(alreadyProcessed: boolean) {
    const manager = {
      query: jest.fn().mockResolvedValue(alreadyProcessed ? [] : [{ event_id: 'x' }]),
    } as unknown as EntityManager;
    const dataSource = {
      transaction: (work: (m: EntityManager) => Promise<unknown>) => work(manager),
    } as unknown as Pick<DataSource, 'transaction'>;
    return { dataSource, manager };
  }

  const event = createEvent('ShipmentDelivered', 'shp-1', {});

  it('olay ilk kez geldiğinde işleyiciyi aynı işlemde çalıştırır', async () => {
    const { dataSource, manager } = fakeDataSource(false);
    const handler = jest.fn().mockResolvedValue(undefined);
    await expect(processOnce(dataSource, event, handler)).resolves.toBe(true);
    expect(handler).toHaveBeenCalledWith(manager);
  });

  it('aynı olay tekrar geldiğinde işleyiciyi çalıştırmaz', async () => {
    const { dataSource } = fakeDataSource(true);
    const handler = jest.fn();
    await expect(processOnce(dataSource, event, handler)).resolves.toBe(false);
    expect(handler).not.toHaveBeenCalled();
  });
});
