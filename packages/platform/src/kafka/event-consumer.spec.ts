import type { EachMessagePayload, Kafka } from 'kafkajs';
import { createEvent } from '../events/envelope';
import { EventConsumer } from './event-consumer';

function message(value: string | null, offset = '0'): EachMessagePayload {
  return {
    topic: 'shipment.events',
    partition: 1,
    message: {
      key: Buffer.from('shp-1'),
      value: value === null ? null : Buffer.from(value),
      offset,
      timestamp: '0',
      attributes: 0,
      headers: { traceparent: Buffer.from('00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01') },
    },
    heartbeat: async () => {},
    pause: () => () => {},
  };
}

function setup() {
  const fakeKafka = { consumer: jest.fn(() => ({})) } as unknown as Pick<Kafka, 'consumer'>;
  const dlq = { send: jest.fn().mockResolvedValue(undefined) };
  const consumer = new EventConsumer(fakeKafka, dlq, {
    serviceName: 'notification',
    topics: ['shipment.events'],
    retryDelaysMs: [1, 1, 1],
  });
  return { consumer, dlq, fakeKafka };
}

// Kafka tüketicisi gerçek bir aracıya bağlanmadan, sahte tüketici ve üretici ile sınanır.
describe('EventConsumer', () => {
  const event = createEvent('ShipmentCreated', 'shp-1', { trackingNumber: 'KT1' });

  it('tüketici grubunu servis adından türetir', () => {
    const { fakeKafka } = setup();
    expect(fakeKafka.consumer).toHaveBeenCalledWith({ groupId: 'notification-service' });
  });

  it('olayı türüne göre işleyiciye iletir ve iz bilgisini taşır', async () => {
    const { consumer, dlq } = setup();
    const handler = jest.fn().mockResolvedValue(undefined);
    consumer.on('ShipmentCreated', handler);

    await consumer.handleMessage(message(JSON.stringify(event)));

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0][0]).toEqual(event);
    expect(handler.mock.calls[0][1].traceparent).toContain('0af7651916cd43dd8448eb211c80319c');
    expect(dlq.send).not.toHaveBeenCalled();
  });

  it('işleyicisi olmayan olay türlerini atlar', async () => {
    const { consumer, dlq } = setup();
    await consumer.handleMessage(message(JSON.stringify(createEvent('PaymentCompleted', 'shp-1', {}))));
    expect(dlq.send).not.toHaveBeenCalled();
  });

  it('geçici hatada yeniden dener ve başarılı olursa hata kuyruğuna göndermez', async () => {
    const { consumer, dlq } = setup();
    const handler = jest.fn().mockRejectedValueOnce(new Error('geçici')).mockResolvedValue(undefined);
    consumer.on('ShipmentCreated', handler);

    await consumer.handleMessage(message(JSON.stringify(event)));

    expect(handler).toHaveBeenCalledTimes(2);
    expect(dlq.send).not.toHaveBeenCalled();
  });

  it('3 yeniden denemeden sonra olayı hata kuyruğuna aktarır', async () => {
    const { consumer, dlq } = setup();
    const handler = jest.fn().mockRejectedValue(new Error('SMTP kapalı'));
    consumer.on('ShipmentCreated', handler);

    await consumer.handleMessage(message(JSON.stringify(event), '42'));

    expect(handler).toHaveBeenCalledTimes(4);
    expect(dlq.send).toHaveBeenCalledTimes(1);
    const sent = dlq.send.mock.calls[0][0];
    expect(sent.topic).toBe('notification.dlq');
    expect(sent.messages[0].headers).toMatchObject({
      eventType: 'ShipmentCreated',
      sourceTopic: 'shipment.events',
      sourceOffset: '42',
      error: 'Error: SMTP kapalı',
    });
  });

  it('bozuk mesajı işleyiciye vermeden hata kuyruğuna aktarır', async () => {
    const { consumer, dlq } = setup();
    const handler = jest.fn();
    consumer.on('ShipmentCreated', handler);

    await consumer.handleMessage(message('{bozuk json'));

    expect(handler).not.toHaveBeenCalled();
    expect(dlq.send).toHaveBeenCalledTimes(1);
    expect(dlq.send.mock.calls[0][0].messages[0].headers.eventType).toBe('unknown');
  });
});
