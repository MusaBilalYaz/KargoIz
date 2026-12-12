import type { Zone } from './provinces';

/** Tüm para tutarları kuruş cinsinden tamsayı olarak tutulur; kayan nokta hatası oluşmaz. */
export interface ZoneTariff {
  /** Artan sırada desi basamakları: ücrete esas değer maxDesi'yi aşmıyorsa price uygulanır. */
  brackets: { maxDesi: number; priceKurus: number }[];
  /** Son basamağın üzerindeki her desi için eklenen ücret. */
  extraPerDesiKurus: number;
}

export interface TariffDefinition {
  vatRatePercent: number;
  zones: Record<Zone, ZoneTariff>;
}

export interface ParcelMeasurements {
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
}

export interface PriceBreakdown {
  desi: number;
  chargeableWeight: number;
  netKurus: number;
  vatKurus: number;
  totalKurus: number;
}

const round2 = (value: number): number => Math.round(value * 100) / 100;

/** Hacimsel ağırlık (desi) = en × boy × yükseklik (cm) / 3000 (FR-10). */
export const desiOf = ({ lengthCm, widthCm, heightCm }: ParcelMeasurements): number =>
  round2((lengthCm * widthCm * heightCm) / 3000);

/** Ücrete esas değer: gerçek ağırlık ile desiden büyük olanı (FR-10). */
export const chargeableWeightOf = (parcel: ParcelMeasurements): number =>
  Math.max(round2(parcel.weightKg), desiOf(parcel));

export function netPriceKurus(chargeable: number, tariff: ZoneTariff): number {
  const bracket = tariff.brackets.find((b) => chargeable <= b.maxDesi);
  if (bracket) return bracket.priceKurus;
  const last = tariff.brackets[tariff.brackets.length - 1];
  return last.priceKurus + Math.ceil(chargeable - last.maxDesi) * tariff.extraPerDesiKurus;
}

export function calculatePrice(parcel: ParcelMeasurements, zone: Zone, tariff: TariffDefinition): PriceBreakdown {
  const desi = desiOf(parcel);
  const chargeableWeight = chargeableWeightOf(parcel);
  const netKurus = netPriceKurus(chargeableWeight, tariff.zones[zone]);
  const vatKurus = Math.round((netKurus * tariff.vatRatePercent) / 100);
  return { desi, chargeableWeight, netKurus, vatKurus, totalKurus: netKurus + vatKurus };
}

export const toLira = (kurus: number): number => kurus / 100;

const bracketsFrom = (prices: number[]) =>
  [1, 3, 5, 10, 15, 20, 30].map((maxDesi, index) => ({ maxDesi, priceKurus: prices[index] * 100 }));

/** Başlangıç tarifesi (sürüm 1). Fiyatlar örnek amaçlıdır; yönetici panelinden değiştirilebilir. */
export const DEFAULT_TARIFF: TariffDefinition = {
  vatRatePercent: 20,
  zones: {
    SEHIR_ICI: { brackets: bracketsFrom([95, 120, 145, 190, 240, 290, 380]), extraPerDesiKurus: 1200 },
    BOLGE_ICI: { brackets: bracketsFrom([110, 140, 170, 220, 280, 340, 440]), extraPerDesiKurus: 1400 },
    BOLGELER_ARASI: { brackets: bracketsFrom([125, 160, 195, 255, 325, 395, 510]), extraPerDesiKurus: 1600 },
  },
};
