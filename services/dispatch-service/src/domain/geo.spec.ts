import { distanceKm, locateAddress, locateBranch } from './geo';

describe('konum simülasyonu', () => {
  it('aynı adres her zaman aynı koordinatı verir', () => {
    expect(locateAddress('Ankara', 'Çankaya', 'Atatürk Cad. No: 1')).toEqual(locateAddress('Ankara', 'Çankaya', 'Atatürk Cad. No: 1'));
  });

  it('adres büyük küçük harf farkından etkilenmez, farklı adresler farklı noktalara düşer', () => {
    expect(locateAddress('Ankara', 'ÇANKAYA', 'ATATÜRK CAD.')).toEqual(locateAddress('Ankara', 'Çankaya', 'atatürk cad.'));
    expect(locateAddress('Ankara', 'Çankaya', 'Bir Sok.')).not.toEqual(locateAddress('Ankara', 'Çankaya', 'İki Sok.'));
  });

  it('adresler il merkezinin 12 km çevresinde kalır', () => {
    const center = locateBranch('Ankara', 'X');
    for (const district of ['Çankaya', 'Keçiören', 'Yenimahalle', 'Mamak']) {
      const point = locateAddress('Ankara', district, 'Örnek Cad. No: 3');
      expect(distanceKm({ lat: 39.92, lng: 32.85 }, point)).toBeLessThan(12);
      expect(distanceKm(center, point)).toBeLessThan(20);
    }
  });

  it('farklı şehirler birbirinden yüzlerce km uzaktadır', () => {
    expect(distanceKm(locateBranch('İstanbul', 'A'), locateBranch('Ankara', 'B'))).toBeGreaterThan(300);
  });

  it('bilinmeyen il adı hata vermez', () => {
    expect(locateAddress('Bilinmeyen', 'Merkez', 'Adres')).toEqual(expect.objectContaining({ lat: expect.any(Number) }));
  });
});
