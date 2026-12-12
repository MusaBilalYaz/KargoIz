import { calculatePrice, chargeableWeightOf, DEFAULT_TARIFF, desiOf } from './pricing';
import { PROVINCES, zoneBetween } from './provinces';

describe('fiyat hesabı', () => {
  it('desiyi en × boy × yükseklik / 3000 olarak hesaplar', () => {
    expect(desiOf({ weightKg: 1, lengthCm: 30, widthCm: 20, heightCm: 10 })).toBe(2);
    expect(desiOf({ weightKg: 1, lengthCm: 50, widthCm: 40, heightCm: 30 })).toBe(20);
  });

  it('ücrete esas değer olarak ağırlık ile desiden büyüğünü alır', () => {
    // Hafif ama hacimli koli: desi esas alınır
    expect(chargeableWeightOf({ weightKg: 2, lengthCm: 60, widthCm: 40, heightCm: 40 })).toBe(32);
    // Küçük ama ağır koli: ağırlık esas alınır
    expect(chargeableWeightOf({ weightKg: 12, lengthCm: 20, widthCm: 20, heightCm: 20 })).toBe(12);
  });

  it('basamak fiyatına KDV ekler', () => {
    const price = calculatePrice({ weightKg: 2.5, lengthCm: 30, widthCm: 20, heightCm: 10 }, 'BOLGELER_ARASI', DEFAULT_TARIFF);
    // 2,5 kg → 3 desi basamağı → 160 TL + %20 KDV
    expect(price).toEqual({ desi: 2, chargeableWeight: 2.5, netKurus: 16000, vatKurus: 3200, totalKurus: 19200 });
  });

  it('son basamağın üzerindeki her desi için ek ücret uygular', () => {
    const price = calculatePrice({ weightKg: 1, lengthCm: 60, widthCm: 40, heightCm: 40 }, 'SEHIR_ICI', DEFAULT_TARIFF);
    // 32 desi: 30 desi basamağı 380 TL + 2 × 12 TL
    expect(price.netKurus).toBe(40400);
  });
});

describe('mesafe bölgesi', () => {
  it('81 ilin tamamını 7 bölgeye yerleştirir', () => {
    expect(PROVINCES).toHaveLength(81);
    expect(new Set(PROVINCES.map((p) => p.region)).size).toBe(7);
  });

  it('aynı il, aynı bölge ve farklı bölge ayrımını yapar', () => {
    expect(zoneBetween('İstanbul', 'İstanbul')).toBe('SEHIR_ICI');
    expect(zoneBetween('İstanbul', 'Bursa')).toBe('BOLGE_ICI');
    expect(zoneBetween('İstanbul', 'Van')).toBe('BOLGELER_ARASI');
  });
});
