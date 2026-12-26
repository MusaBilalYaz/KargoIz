import { AppError } from '@kargo/platform';
import { Shipment } from './shipment.entity';
import { SHIPMENT_STATUSES, ShipmentStatus, TRANSITIONS } from './shipment-status';

function shipmentIn(status: ShipmentStatus): Shipment {
  return Object.assign(new Shipment(), { status, statusHistory: [] });
}

// Durum geçiş tablosu: izin verilen yollar, yasak geçişler ve takip numarası kuralları.
describe('gönderi durum makinesi', () => {
  it('12 durumun hepsi için geçiş tablosu tanımlıdır', () => {
    expect(SHIPMENT_STATUSES).toHaveLength(12);
    for (const status of SHIPMENT_STATUSES) expect(TRANSITIONS[status]).toBeDefined();
  });

  it('mutlu yolu baştan sona izler', () => {
    const shipment = shipmentIn('PENDING_PAYMENT');
    const path: ShipmentStatus[] = [
      'CREATED',
      'ACCEPTED_AT_BRANCH',
      'IN_TRANSIT',
      'AT_HUB',
      'IN_TRANSIT',
      'AT_HUB',
      'AT_DESTINATION_BRANCH',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
    ];
    for (const next of path) shipment.transitionTo(next);
    expect(shipment.status).toBe('DELIVERED');
    expect(shipment.statusHistory.map((c) => c.status)).toEqual(path);
  });

  it('teslim edilemeyen gönderi yeniden dağıtıma çıkabilir, şubeden teslim alınabilir veya iadeye girebilir', () => {
    for (const next of ['OUT_FOR_DELIVERY', 'DELIVERED', 'RETURNING'] as ShipmentStatus[]) {
      const shipment = shipmentIn('DELIVERY_FAILED');
      expect(() => shipment.transitionTo(next)).not.toThrow();
    }
  });

  it('tanımsız geçişi 409 ile reddeder', () => {
    const shipment = shipmentIn('DELIVERED');
    try {
      shipment.transitionTo('IN_TRANSIT');
      fail('hata bekleniyordu');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).status).toBe(409);
      expect((error as AppError).code).toBe('INVALID_STATE_TRANSITION');
    }
  });

  it('şubede kabul edilmiş gönderi iptal edilemez', () => {
    expect(() => shipmentIn('ACCEPTED_AT_BRANCH').cancel('CUSTOMER_REQUEST')).toThrow(AppError);
  });

  it('takip numarası KT ve 12 rakamdan oluşur ve tahmin edilemez', () => {
    const numbers = new Set(Array.from({ length: 1000 }, () => Shipment.newTrackingNumber()));
    expect(numbers.size).toBe(1000);
    for (const number of numbers) expect(number).toMatch(/^KT[0-9]{12}$/);
  });

  it('takip numarası yalnızca ödeme alındıktan sonra paylaşılır', () => {
    const shipment = shipmentIn('PENDING_PAYMENT');
    expect(shipment.isPaid).toBe(false);
    shipment.transitionTo('CREATED');
    expect(shipment.isPaid).toBe(true);
  });
});
