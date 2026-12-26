import { createEvent, EVENTS } from '@kargo/platform';
import { applyEvent, maskName, toPublic, TrackingRecord } from './record';

const base = { trackingNumber: 'KT000000000001', originCity: 'İstanbul', destinationCity: 'Ankara' };
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 20, 10, minutes)).toISOString();

const event = (type: string, payload: object, minutes: number) => ({
  ...createEvent(type, 'shipment-1', { shipmentId: 'shipment-1', ...base, ...payload }),
  occurredAt: at(minutes),
});

const created = (minutes = 0) =>
  event(
    EVENTS.ShipmentCreated,
    {
      sender: { name: 'Ayşe Yılmaz', phone: '+905551112233', addressLine: 'Gizli Sok. No: 5', city: 'İstanbul', district: 'Kadıköy' },
      recipient: { name: 'Mehmet Demir', phone: '+905559998877', addressLine: 'Başka Sok. No: 9', city: 'Ankara', district: 'Çankaya' },
    },
    minutes,
  );

describe('maskName', () => {
  it('her sözcüğün yalnızca ilk harfini bırakır', () => {
    expect(maskName('Ayşe Yılmaz')).toBe('A*** Y***');
    expect(maskName('  İsmail   Işık ')).toBe('İ*** I***');
    expect(maskName('Ece')).toBe('E***');
    expect(maskName(undefined)).toBeUndefined();
    expect(maskName('   ')).toBeUndefined();
  });
});

// Takip kaydı saf bir fonksiyonla güncellenir: tekrar eden ve sırası bozuk olaylar kaydı bozmaz.
describe('applyEvent', () => {
  it('ShipmentCreated ile kayıt açar, adları maskeler, telefon ve adresi hiç saklamaz', () => {
    const record = applyEvent(null, created()) as TrackingRecord;
    expect(record).toMatchObject({ _id: base.trackingNumber, status: 'CREATED', senderMasked: 'A*** Y***', recipientMasked: 'M*** D***', version: 0 });
    const serialized = JSON.stringify(record);
    for (const secret of ['Mehmet', 'Yılmaz', '+9055', 'Gizli Sok', 'Başka Sok']) expect(serialized).not.toContain(secret);
  });

  it('aynı olay ikinci kez gelirse kaydı değiştirmez', () => {
    const first = created();
    const record = applyEvent(null, first) as TrackingRecord;
    expect(applyEvent(record, first)).toBeNull();
  });

  it('takip için anlamsız olayları ve numarasız olayları yok sayar', () => {
    expect(applyEvent(null, event(EVENTS.PaymentCompleted, {}, 1))).toBeNull();
    expect(applyEvent(null, { ...created(), payload: { shipmentId: 'x' } })).toBeNull();
  });

  it('kayıt yokken gelen sonraki olaydan da kayıt açar (olay sırası garanti değildir)', () => {
    const record = applyEvent(null, event(EVENTS.ShipmentAcceptedAtBranch, { branchName: 'Kadıköy' }, 5)) as TrackingRecord;
    expect(record).toMatchObject({ status: 'ACCEPTED_AT_BRANCH', originCity: 'İstanbul', destinationCity: 'Ankara' });
    const merged = applyEvent(record, created(0)) as TrackingRecord;
    expect(merged.status).toBe('ACCEPTED_AT_BRANCH'); // eski olay durumu geri almaz
    expect(merged.events.map((e) => e.title)).toEqual(['Gönderi oluşturuldu', 'Şubede kabul edildi']);
    expect(merged.recipientMasked).toBe('M*** D***');
  });

  it('teslim alanı maskeler, serbest metin "note" alanını yok sayar', () => {
    let record = applyEvent(null, created()) as TrackingRecord;
    record = applyEvent(record, event(EVENTS.ShipmentOutForDelivery, { courierName: 'Kemal Kurye', note: 'Kemal Kurye ile çıktı', branchName: 'Çankaya' }, 30)) as TrackingRecord;
    record = applyEvent(record, event(EVENTS.ShipmentDelivered, { deliveryType: 'ADDRESS', receivedBy: 'Fatma Demir', relationship: 'FAMILY_MEMBER', note: 'Fatma Demir teslim aldı' }, 40)) as TrackingRecord;
    expect(record.status).toBe('DELIVERED');
    const delivered = record.events[record.events.length - 1];
    expect(delivered).toMatchObject({ title: 'Adrese teslim edildi', description: 'Teslim alan: F*** D*** (Aile bireyi)' });
    const serialized = JSON.stringify(toPublic(record));
    for (const secret of ['Kemal', 'Fatma', 'Kurye ile çıktı']) expect(serialized).not.toContain(secret);
  });

  it('teslim edilemedi mesajı kalan hakka göre değişir', () => {
    const failed = (left: number) =>
      (applyEvent(null, event(EVENTS.DeliveryFailed, { reasonLabel: 'Alıcı adreste bulunamadı', attemptsLeft: left, branchName: 'Çankaya' }, 50)) as TrackingRecord).events[0];
    expect(failed(1).description).toBe('Alıcı adreste bulunamadı. Yeniden dağıtıma çıkarılacak.');
    expect(failed(0).description).toBe('Alıcı adreste bulunamadı. Paket şubede bekletilecek.');
  });

  it('iade yolculuğundaki transfer olayları durumu İADE olarak korur', () => {
    let record = applyEvent(null, created()) as TrackingRecord;
    record = applyEvent(record, event(EVENTS.ShipmentReturnInitiated, { reasonLabel: 'Alıcı teslim almayı reddetti', branchName: 'Çankaya' }, 60)) as TrackingRecord;
    record = applyEvent(record, event(EVENTS.ShipmentDepartedToHub, { leg: 'RETURN', branchName: 'Çankaya' }, 70)) as TrackingRecord;
    record = applyEvent(record, event(EVENTS.ShipmentArrivedAtHub, { leg: 'RETURN', branchName: 'Eskişehir Aktarma' }, 80)) as TrackingRecord;
    expect(record.status).toBe('RETURNING');
    expect(record.events.slice(-2).map((e) => e.title)).toEqual(['İade paketi transfere çıktı', 'İade paketi transfer merkezine ulaştı']);
    record = applyEvent(record, event(EVENTS.ShipmentReturnedToSender, { branchName: 'Kadıköy' }, 90)) as TrackingRecord;
    expect(record.status).toBe('RETURNED_TO_SENDER');
  });

  it('iptal nedenini müşteri diline çevirir', () => {
    const record = applyEvent(null, event(EVENTS.ShipmentCancelled, { reason: 'NOT_DROPPED_OFF' }, 5)) as TrackingRecord;
    expect(record).toMatchObject({ status: 'CANCELLED' });
    expect(record.events[0].description).toBe('Paket süresi içinde şubeye getirilmedi');
  });
});

describe('toPublic', () => {
  it('iç alanları (eventId, tür, sürüm, shipmentId) dışarı vermez', () => {
    const view = toPublic(applyEvent(null, created()) as TrackingRecord);
    expect(Object.keys(view).sort()).toEqual(['destinationCity', 'events', 'originCity', 'recipientMasked', 'senderMasked', 'status', 'statusLabel', 'trackingNumber', 'updatedAt']);
    expect(Object.keys(view.events[0])).not.toContain('eventId');
  });
});
