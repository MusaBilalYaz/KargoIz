import type { Branch } from './entities';
import { namesMatch } from './names';
import { chargeableWeightOf, desiOf, Parcel } from './parcel.entity';

const branch = (type: 'BRANCH' | 'HUB', city: string, id = `${type}-${city}`): Branch => ({ id, type, city, name: `${city} ${type}` }) as Branch;

const newParcel = (): Parcel =>
  Object.assign(new Parcel(), {
    shipmentId: 's1',
    trackingNumber: 'KT000000000001',
    originCity: 'İstanbul',
    destinationCity: 'Ankara',
    status: 'CREATED',
    currentBranchId: null,
    deliveryAttempts: 0,
    heldSince: null,
    declaredDesi: 2,
  });

const measured = { weightKg: 2, lengthCm: 30, widthCm: 20, heightCm: 10 };

// Paket durum kuralları veritabanı olmadan, saf nesne olarak sınanır.
describe('Parcel (koli kümesi)', () => {
  const ist = branch('BRANCH', 'İstanbul');
  const hub = branch('HUB', 'Eskişehir');
  const ank = branch('BRANCH', 'Ankara');

  it('desi ve ücrete esas ağırlığı hesaplar', () => {
    expect(desiOf(measured)).toBe(2);
    expect(chargeableWeightOf(measured)).toBe(2);
    expect(chargeableWeightOf({ weightKg: 1, lengthCm: 60, widthCm: 40, heightCm: 30 })).toBe(24);
  });

  it('kabulden teslime tüm ileri yolculuğu sırayla tamamlar', () => {
    const parcel = newParcel();
    parcel.accept(ist, measured);
    expect(parcel).toMatchObject({ status: 'ACCEPTED_AT_BRANCH', currentBranchId: ist.id, measuredDesi: 2 });
    expect(parcel.depart(ist.id)).toBe('FORWARD');
    expect(parcel).toMatchObject({ status: 'IN_TRANSIT', currentBranchId: null });
    parcel.arrive(hub);
    expect(parcel.status).toBe('AT_HUB');
    parcel.depart(hub.id);
    parcel.arrive(ank);
    expect(parcel.status).toBe('AT_DESTINATION_BRANCH');
    parcel.assertAssignable(ank.id, 2);
    parcel.startDelivery();
    parcel.deliver();
    expect(parcel.status).toBe('DELIVERED');
  });

  it('yanlış durumdaki işlemleri INVALID_PARCEL_STATE ile reddeder', () => {
    const parcel = newParcel();
    expect(() => parcel.depart(ist.id)).toThrow(expect.objectContaining({ code: 'INVALID_PARCEL_STATE' }));
    expect(() => parcel.deliver()).toThrow(expect.objectContaining({ code: 'INVALID_PARCEL_STATE' }));
    parcel.accept(ist, measured);
    expect(() => parcel.accept(ist, measured)).toThrow(expect.objectContaining({ code: 'INVALID_PARCEL_STATE' }));
  });

  it('paket başka şubedeyken çıkış kaydını reddeder', () => {
    const parcel = newParcel();
    parcel.accept(ist, measured);
    expect(() => parcel.depart('baska-sube')).toThrow(expect.objectContaining({ code: 'NOT_AT_THIS_BRANCH' }));
  });

  it('varış şubesi yanlış şehirdeyse kabul etmez', () => {
    const parcel = newParcel();
    parcel.accept(ist, measured);
    parcel.depart(ist.id);
    expect(() => parcel.arrive(branch('BRANCH', 'İzmir'))).toThrow(expect.objectContaining({ code: 'WRONG_BRANCH' }));
  });

  it('iptal yalnızca şubede kabulden önce mümkündür', () => {
    const early = newParcel();
    expect(early.cancel()).toBe(true);
    expect(() => early.accept(ist, measured)).toThrow(expect.objectContaining({ code: 'PARCEL_CANCELLED' }));
    const late = newParcel();
    late.accept(ist, measured);
    expect(late.cancel()).toBe(false);
    expect(late.status).toBe('ACCEPTED_AT_BRANCH');
  });

  describe('teslim edilemedi', () => {
    const outForDelivery = (): Parcel => {
      const parcel = newParcel();
      parcel.accept(ist, measured);
      parcel.depart(ist.id);
      parcel.arrive(ank);
      parcel.startDelivery();
      return parcel;
    };

    it('ilk başarısızlıkta paket şubeye döner, iade başlamaz', () => {
      const parcel = outForDelivery();
      const at = new Date('2026-12-20T10:00:00Z');
      expect(parcel.failDelivery(ank.id, 'RECIPIENT_ABSENT', 2, at)).toBeNull();
      expect(parcel).toMatchObject({ status: 'DELIVERY_FAILED', currentBranchId: ank.id, deliveryAttempts: 1, heldSince: at });
      parcel.assertAssignable(ank.id, 2);
    });

    it('ikinci başarısızlıkta iade sebebi MAX_ATTEMPTS_REACHED olur ve yeniden atama engellenir', () => {
      const parcel = outForDelivery();
      parcel.failDelivery(ank.id, 'ADDRESS_NOT_FOUND', 2);
      parcel.startDelivery();
      expect(parcel.failDelivery(ank.id, 'RECIPIENT_ABSENT', 2)).toBe('MAX_ATTEMPTS_REACHED');
      expect(() => parcel.assertAssignable(ank.id, 2)).toThrow(expect.objectContaining({ code: 'NO_ATTEMPTS_LEFT' }));
    });

    it('alıcı reddederse hemen iade sebebi döner', () => {
      expect(outForDelivery().failDelivery(ank.id, 'REFUSED', 2)).toBe('RECIPIENT_REFUSED');
    });

    it('iade yolculuğu gönderici şehrindeki şubede göndericiye teslimle biter', () => {
      const parcel = outForDelivery();
      parcel.failDelivery(ank.id, 'REFUSED', 2);
      parcel.initiateReturn();
      expect(parcel.depart(ank.id)).toBe('RETURN');
      expect(parcel.status).toBe('RETURNING');
      expect(() => parcel.arrive(branch('BRANCH', 'Ankara', 'x'))).toThrow(expect.objectContaining({ code: 'WRONG_BRANCH' }));
      expect(parcel.arrive(ist)).toBe('RETURN');
      expect(parcel.status).toBe('RETURNING');
      expect(parcel.handover(ist)).toBe('SENDER');
      expect(parcel.status).toBe('RETURNED_TO_SENDER');
    });
  });

  it('alıcı varış şubesinden doğrudan teslim alabilir', () => {
    const parcel = newParcel();
    parcel.accept(ist, measured);
    parcel.depart(ist.id);
    parcel.arrive(ank);
    expect(parcel.handover(ank)).toBe('RECIPIENT');
    expect(parcel.status).toBe('DELIVERED');
  });
});

describe('namesMatch', () => {
  it('büyük/küçük harf, fazla boşluk ve Türkçe İ/ı farkını doğru ele alır', () => {
    expect(namesMatch('  MEHMET   demir ', 'Mehmet Demir')).toBe(true);
    expect(namesMatch('İSMAİL IŞIK', 'ismail ışık')).toBe(true);
    expect(namesMatch('Ismail', 'İsmail')).toBe(false);
    expect(namesMatch('Mehmet Demir', 'Mehmet Demirci')).toBe(false);
  });
});
