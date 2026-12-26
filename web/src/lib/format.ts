import type { ShipmentStatus } from './types';

const money = new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY' });
const dateTime = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'medium', timeStyle: 'short' });
const date = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long' });
const number = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 2 });

export const formatMoney = (value: number) => money.format(value);
export const formatDateTime = (iso: string) => dateTime.format(new Date(iso));
export const formatDate = (iso: string) => date.format(new Date(iso));
export const formatNumber = (value: number) => number.format(value);

/** KT123456789012 → KT 1234 5678 9012 (okunması ve telefonda söylenmesi kolay). */
export const formatTrackingNumber = (value: string) => `${value.slice(0, 2)} ${value.slice(2).replace(/(\d{4})(?=\d)/g, '$1 ')}`;

export const ZONE_LABELS = {
  SEHIR_ICI: 'Şehir içi',
  BOLGE_ICI: 'Bölge içi',
  BOLGELER_ARASI: 'Bölgeler arası',
} as const;

/** Durum renkleri: süreç devam ediyor, tamamlandı, dikkat gerekiyor, kapandı. */
export type StatusTone = 'progress' | 'done' | 'attention' | 'closed' | 'waiting';

// Gönderi durumunu rozet rengine çevirir; liste filtreleri de bu gruplamayı kullanır.
export function statusTone(status: ShipmentStatus): StatusTone {
  switch (status) {
    case 'PENDING_PAYMENT':
      return 'waiting';
    case 'DELIVERED':
      return 'done';
    case 'DELIVERY_FAILED':
    case 'RETURNING':
      return 'attention';
    case 'CANCELLED':
    case 'RETURNED_TO_SENDER':
      return 'closed';
    default:
      return 'progress';
  }
}

export function remaining(deadlineIso: string, now = Date.now()): string {
  const ms = new Date(deadlineIso).getTime() - now;
  if (ms <= 0) return 'süre doldu';
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.floor((ms % 60_000) / 1000);
  if (minutes >= 60 * 24) return `${Math.floor(minutes / (60 * 24))} gün`;
  if (minutes >= 60) return `${Math.floor(minutes / 60)} sa ${minutes % 60} dk`;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}
