/**
 * Konum simülasyonu. Projede gerçek bir adres çözümleme (geocoding) servisi yoktur; bu modül il merkezinin
 * yaklaşık koordinatından, ilçe ve adres metninden türetilen sabit bir sapmayla "adres koordinatı" üretir.
 * Aynı adres her zaman aynı noktaya düşer, böylece rota ve harita sonuçları tekrarlanabilir.
 */
export interface LatLng {
  lat: number;
  lng: number;
}

/** 81 ilin merkezinin yaklaşık enlem ve boylamı. */
const CITY_CENTERS: Record<string, [number, number]> = {
  Adana: [37.0, 35.32], Adıyaman: [37.76, 38.28], Afyonkarahisar: [38.76, 30.54], Ağrı: [39.72, 43.05], Aksaray: [38.37, 34.03],
  Amasya: [40.65, 35.83], Ankara: [39.92, 32.85], Antalya: [36.89, 30.71], Ardahan: [41.11, 42.7], Artvin: [41.18, 41.82],
  Aydın: [37.85, 27.84], Balıkesir: [39.65, 27.89], Bartın: [41.64, 32.34], Batman: [37.88, 41.13], Bayburt: [40.26, 40.23],
  Bilecik: [40.14, 29.98], Bingöl: [38.88, 40.5], Bitlis: [38.4, 42.11], Bolu: [40.74, 31.61], Burdur: [37.72, 30.29],
  Bursa: [40.19, 29.06], Çanakkale: [40.15, 26.41], Çankırı: [40.6, 33.62], Çorum: [40.55, 34.95], Denizli: [37.78, 29.09],
  Diyarbakır: [37.91, 40.24], Düzce: [40.84, 31.16], Edirne: [41.68, 26.56], Elazığ: [38.68, 39.22], Erzincan: [39.75, 39.5],
  Erzurum: [39.9, 41.27], Eskişehir: [39.78, 30.52], Gaziantep: [37.07, 37.38], Giresun: [40.91, 38.39], Gümüşhane: [40.46, 39.48],
  Hakkari: [37.57, 43.74], Hatay: [36.4, 36.35], Iğdır: [39.92, 44.05], Isparta: [37.76, 30.55], İstanbul: [41.01, 28.98],
  İzmir: [38.42, 27.14], Kahramanmaraş: [37.58, 36.94], Karabük: [41.2, 32.63], Karaman: [37.18, 33.23], Kars: [40.6, 43.1],
  Kastamonu: [41.38, 33.78], Kayseri: [38.73, 35.49], Kilis: [36.72, 37.12], Kırıkkale: [39.85, 33.51], Kırklareli: [41.74, 27.23],
  Kırşehir: [39.15, 34.16], Kocaeli: [40.77, 29.94], Konya: [37.87, 32.48], Kütahya: [39.42, 29.98], Malatya: [38.35, 38.31],
  Manisa: [38.61, 27.43], Mardin: [37.31, 40.74], Mersin: [36.8, 34.64], Muğla: [37.22, 28.36], Muş: [38.74, 41.51],
  Nevşehir: [38.62, 34.71], Niğde: [37.97, 34.68], Ordu: [40.98, 37.88], Osmaniye: [37.07, 36.25], Rize: [41.02, 40.52],
  Sakarya: [40.76, 30.4], Samsun: [41.29, 36.33], Siirt: [37.93, 41.94], Sinop: [42.03, 35.15], Sivas: [39.75, 37.02],
  Şanlıurfa: [37.16, 38.79], Şırnak: [37.52, 42.46], Tekirdağ: [40.98, 27.51], Tokat: [40.31, 36.55], Trabzon: [41.0, 39.72],
  Tunceli: [39.11, 39.55], Uşak: [38.68, 29.41], Van: [38.5, 43.37], Yalova: [40.65, 29.27], Yozgat: [39.82, 34.81],
  Zonguldak: [41.46, 31.8],
};

/** Bilinmeyen il adı için merkez Türkiye'nin ortasıdır; gerçek verilerde il her zaman doğrulanmıştır. */
const FALLBACK_CENTER: [number, number] = [39.0, 35.0];

/** Metinden 0 ile 1 arasında, her çalıştırmada aynı çıkan bir sayı üretir (FNV-1a). */
function unitHash(text: string, salt: string): number {
  let hash = 0x811c9dc5;
  for (const char of `${salt}|${text.toLocaleLowerCase('tr')}`) {
    hash ^= char.codePointAt(0) as number;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash / 0xffffffff;
}

const round5 = (value: number): number => Math.round(value * 1e5) / 1e5;

/** Merkezden dairesel bir sapma ekler: radiusKm yarıçapında deterministik bir nokta. */
function offsetFrom(center: [number, number], seed: string, minKm: number, maxKm: number): LatLng {
  const angle = unitHash(seed, 'angle') * 2 * Math.PI;
  const distanceKm = minKm + unitHash(seed, 'distance') * (maxKm - minKm);
  const dLat = (distanceKm * Math.cos(angle)) / 110.574;
  const dLng = (distanceKm * Math.sin(angle)) / (111.32 * Math.cos((center[0] * Math.PI) / 180));
  return { lat: round5(center[0] + dLat), lng: round5(center[1] + dLng) };
}

const centerOf = (city: string): [number, number] => CITY_CENTERS[city] ?? FALLBACK_CENTER;

/** Bir teslimat adresinin simüle edilmiş koordinatı: ilçe 2-9 km, sokak 0-1,5 km sapma ekler. */
export function locateAddress(city: string, district: string, addressLine: string): LatLng {
  const districtPoint = offsetFrom(centerOf(city), `${city}/${district}`, 2, 9);
  return offsetFrom([districtPoint.lat, districtPoint.lng], `${city}/${district}/${addressLine}`, 0, 1.5);
}

/** Şube veya transfer merkezi (rota başlangıç ve bitiş noktası) şehir merkezine yakın sabit bir konumdadır. */
export function locateBranch(city: string, code: string): LatLng {
  return offsetFrom(centerOf(city), `branch/${city}/${code}`, 0.5, 3);
}

/** İki nokta arası kuş uçuşu mesafe, km (Rota servisi başarısız olursa yedek hesap için). */
export function distanceKm(a: LatLng, b: LatLng): number {
  const rad = (deg: number): number => (deg * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}
