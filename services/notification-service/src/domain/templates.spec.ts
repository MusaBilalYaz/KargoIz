import { createEvent, EVENTS } from '@kargo/platform';
import { draftsFor, escapeHtml, render } from './templates';

const ctx = { baseUrl: 'http://localhost:3000', trackingNumber: 'KT000000000042', recipientName: 'Ayşe Yılmaz' };

// Hangi olaydan kime, hangi kanaldan bildirim çıkacağı (taslak üretimi).
describe('draftsFor', () => {
  it('yalnızca müşteri kaydı için hoş geldin e-postası üretir', () => {
    const customer = createEvent(EVENTS.UserRegistered, 'u1', { userId: 'u1', email: 'a@b.c', fullName: 'A', role: 'customer' });
    const courier = createEvent(EVENTS.UserRegistered, 'u2', { userId: 'u2', email: 'k@b.c', fullName: 'K', role: 'courier' });
    expect(draftsFor(customer).map((d) => d.kind)).toEqual(['WELCOME']);
    expect(draftsFor(courier)).toEqual([]);
  });

  it('dağıtıma çıkışta göndericiye e-posta, alıcıya SMS üretir', () => {
    const event = createEvent(EVENTS.ShipmentOutForDelivery, 's1', { shipmentId: 's1', trackingNumber: 'KT1', customerId: 'c1', courierName: 'Kemal' });
    const drafts = draftsFor(event);
    expect(drafts.map((d) => `${d.audience}/${d.channel}`).sort()).toEqual(['RECIPIENT/SMS', 'SENDER/EMAIL']);
  });

  it('teslim edilemediğinde hem gönderici hem alıcı bilgilendirilir', () => {
    const event = createEvent(EVENTS.DeliveryFailed, 's1', { shipmentId: 's1', trackingNumber: 'KT1', reasonLabel: 'Alıcı adreste yok', attemptsLeft: 1, branchName: 'Çankaya' });
    expect(draftsFor(event)).toHaveLength(2);
  });

  it('tanınmayan olay için boş liste döner', () => {
    expect(draftsFor(createEvent('SomethingElse', 'x', {}))).toEqual([]);
  });
});

// Taslağın e-posta veya SMS metnine dönüşmesi; kullanıcı girdisi HTML içinde kaçışlanır.
describe('render', () => {
  it('e-postada takip bağlantısı ve biçimli numara bulunur', () => {
    const message = render('SHIPMENT_CREATED', 'EMAIL', { originCity: 'İstanbul', destinationCity: 'Ankara', dropOffDeadline: '2026-12-20T09:00:00.000Z' }, ctx);
    expect(message.subject).toContain('KT 0000 0000 0042');
    expect(message.text).toContain('http://localhost:3000/takip/KT000000000042');
    expect(message.html).toContain('href="http://localhost:3000/takip/KT000000000042"');
  });

  it('HTML içinde kullanıcı kaynaklı değerleri kaçışlar', () => {
    const message = render('DELIVERED', 'EMAIL', { deliveryType: 'ADDRESS', receivedBy: '<script>alert(1)</script>' }, ctx);
    expect(message.html).not.toContain('<script>');
    expect(message.html).toContain('&lt;script&gt;');
  });

  it('canlı izleme SMS metni bağlantıyı içerir', () => {
    const message = render('TRACKING_LINK', 'SMS', { token: 'abc.def' }, ctx);
    expect(message.text).toContain('http://localhost:3000/takip/KT000000000042?k=abc.def');
    expect(message.subject).toBeUndefined();
  });

  it('takip numarası yoksa canlı izleme bağlantısı eski biçime düşer', () => {
    const message = render('TRACKING_LINK', 'SMS', { token: 'abc.def' }, { ...ctx, trackingNumber: undefined });
    expect(message.text).toContain('http://localhost:3000/izle/abc.def');
  });

  it('teslim hakkı kalmadığında SMS iade bilgisini verir', () => {
    const message = render('DELIVERY_FAILED', 'SMS', { attemptsLeft: 0 }, ctx);
    expect(message.text).toContain('iade edilecek');
  });

  it('iptal nedenini Türkçe açıklar', () => {
    const message = render('SHIPMENT_CANCELLED', 'EMAIL', { reason: 'PAYMENT_TIMEOUT' }, ctx);
    expect(message.text).toContain('Ödeme süresi dolduğu için');
  });
});

describe('escapeHtml', () => {
  it('özel karakterleri kaçışlar', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });
});
