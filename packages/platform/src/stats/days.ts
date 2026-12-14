/**
 * Yönetici istatistiklerindeki günlük kovalar. Günler Türkiye saatine göre kesilir (UTC+3; Türkiye 2016'dan beri
 * yaz saati uygulamaz). Kovalama veritabanında değil burada yapılır: sorgular yalnızca son N günün satırlarını okur,
 * böylece aynı kod hem PostgreSQL'de hem testlerdeki bellek içi veritabanında çalışır.
 */
export const STATS_TIME_ZONE = 'Europe/Istanbul';

const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: STATS_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });

const DAY_MS = 86_400_000;

/** Bir anın Türkiye saatine göre günü: YYYY-MM-DD. */
export function dayKey(at: Date): string {
  return formatter.format(at);
}

/** Bugün dahil son `count` günün anahtarları, eskiden yeniye. */
export function lastDayKeys(count: number, now: Date = new Date()): string[] {
  return Array.from({ length: count }, (_, index) => dayKey(new Date(now.getTime() - (count - 1 - index) * DAY_MS)));
}

/** İlk günün Türkiye saatiyle 00:00 anı; sorguların alt sınırı. */
export function windowStart(days: string[]): Date {
  return new Date(`${days[0]}T00:00:00+03:00`);
}

/** Her gün için, o güne düşen kayıtların toplamı (değer verilmezse kayıt sayısı). */
export function sumPerDay<T>(days: string[], rows: T[], at: (row: T) => Date, value: (row: T) => number = () => 1): number[] {
  const index = new Map(days.map((day, position) => [day, position]));
  const totals = days.map(() => 0);
  for (const row of rows) {
    const position = index.get(dayKey(at(row)));
    if (position !== undefined) totals[position] += value(row);
  }
  return totals;
}

/** Oran (0-1); payda 0 ise null döner, "veri yok" ile "%0" ayırt edilebilsin. */
export function ratio(part: number, whole: number): number | null {
  return whole > 0 ? part / whole : null;
}
