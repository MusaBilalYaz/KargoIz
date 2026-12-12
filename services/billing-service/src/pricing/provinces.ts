/** Türkiye'nin 7 coğrafi bölgesi ve 81 ili. Mesafe bölgesi (zone) bu eşlemeden belirlenir. */
export const REGIONS = {
  MARMARA: 'Marmara',
  EGE: 'Ege',
  AKDENIZ: 'Akdeniz',
  IC_ANADOLU: 'İç Anadolu',
  KARADENIZ: 'Karadeniz',
  DOGU_ANADOLU: 'Doğu Anadolu',
  GUNEYDOGU_ANADOLU: 'Güneydoğu Anadolu',
} as const;

type RegionKey = keyof typeof REGIONS;

const BY_REGION: Record<RegionKey, string[]> = {
  MARMARA: ['Balıkesir', 'Bilecik', 'Bursa', 'Çanakkale', 'Edirne', 'İstanbul', 'Kırklareli', 'Kocaeli', 'Sakarya', 'Tekirdağ', 'Yalova'],
  EGE: ['Afyonkarahisar', 'Aydın', 'Denizli', 'İzmir', 'Kütahya', 'Manisa', 'Muğla', 'Uşak'],
  AKDENIZ: ['Adana', 'Antalya', 'Burdur', 'Hatay', 'Isparta', 'Kahramanmaraş', 'Mersin', 'Osmaniye'],
  IC_ANADOLU: ['Aksaray', 'Ankara', 'Çankırı', 'Eskişehir', 'Karaman', 'Kayseri', 'Kırıkkale', 'Kırşehir', 'Konya', 'Nevşehir', 'Niğde', 'Sivas', 'Yozgat'],
  KARADENIZ: ['Amasya', 'Artvin', 'Bartın', 'Bayburt', 'Bolu', 'Çorum', 'Düzce', 'Giresun', 'Gümüşhane', 'Karabük', 'Kastamonu', 'Ordu', 'Rize', 'Samsun', 'Sinop', 'Tokat', 'Trabzon', 'Zonguldak'],
  DOGU_ANADOLU: ['Ağrı', 'Ardahan', 'Bingöl', 'Bitlis', 'Elazığ', 'Erzincan', 'Erzurum', 'Hakkari', 'Iğdır', 'Kars', 'Malatya', 'Muş', 'Tunceli', 'Van'],
  GUNEYDOGU_ANADOLU: ['Adıyaman', 'Batman', 'Diyarbakır', 'Gaziantep', 'Kilis', 'Mardin', 'Siirt', 'Şanlıurfa', 'Şırnak'],
};

export interface Province {
  name: string;
  region: string;
}

const REGION_OF = new Map<string, RegionKey>();
for (const [region, provinces] of Object.entries(BY_REGION) as [RegionKey, string[]][]) {
  for (const province of provinces) REGION_OF.set(province, region);
}

export const PROVINCES: Province[] = [...REGION_OF.entries()]
  .map(([name, region]) => ({ name, region: REGIONS[region] }))
  .sort((a, b) => a.name.localeCompare(b.name, 'tr'));

export const isProvince = (name: string): boolean => REGION_OF.has(name);

export type Zone = 'SEHIR_ICI' | 'BOLGE_ICI' | 'BOLGELER_ARASI';
export const ZONES: Zone[] = ['SEHIR_ICI', 'BOLGE_ICI', 'BOLGELER_ARASI'];

/** Çıkış ve varış iline göre mesafe bölgesi: aynı il, aynı coğrafi bölge, farklı bölgeler. */
export function zoneBetween(origin: string, destination: string): Zone {
  if (origin === destination) return 'SEHIR_ICI';
  return REGION_OF.get(origin) === REGION_OF.get(destination) ? 'BOLGE_ICI' : 'BOLGELER_ARASI';
}
