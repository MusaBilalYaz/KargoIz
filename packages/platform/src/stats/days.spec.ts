import { dayKey, lastDayKeys, ratio, sumPerDay, windowStart } from './days';

describe('istatistik günleri', () => {
  it('günü Türkiye saatine göre keser', () => {
    expect(dayKey(new Date('2026-12-13T21:30:00Z'))).toBe('2026-12-14');
    expect(dayKey(new Date('2026-12-13T20:59:00Z'))).toBe('2026-12-13');
  });

  it('bugün dahil son N günü eskiden yeniye listeler', () => {
    expect(lastDayKeys(3, new Date('2026-12-13T10:00:00Z'))).toEqual(['2026-12-11', '2026-12-12', '2026-12-13']);
  });

  it('pencere ilk günün Türkiye saatiyle gece yarısında başlar', () => {
    expect(windowStart(['2026-12-11', '2026-12-12']).toISOString()).toBe('2026-12-10T21:00:00.000Z');
  });

  it('kayıtları günlere dağıtır ve pencere dışını yok sayar', () => {
    const days = lastDayKeys(3, new Date('2026-12-13T10:00:00Z'));
    const rows = [
      { at: new Date('2026-12-13T08:00:00Z'), v: 5 },
      { at: new Date('2026-12-13T09:00:00Z'), v: 7 },
      { at: new Date('2026-12-11T09:00:00Z'), v: 1 },
      { at: new Date('2026-12-01T09:00:00Z'), v: 99 },
    ];
    expect(sumPerDay(days, rows, (row) => row.at)).toEqual([1, 0, 2]);
    expect(sumPerDay(days, rows, (row) => row.at, (row) => row.v)).toEqual([1, 0, 12]);
  });

  it('payda sıfırsa oran boş döner', () => {
    expect(ratio(0, 0)).toBeNull();
    expect(ratio(1, 4)).toBe(0.25);
  });
});
