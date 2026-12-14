import { useId, useState } from 'react';

/** Yönetici istatistik ekranının grafikleri. Kütüphane kullanılmaz: çubuklar HTML/CSS ile çizilir,
 *  böylece tema, odak ve ekran okuyucu davranışı sayfanın geri kalanıyla aynıdır. */

const dayFormat = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long' });
const dayOfMonth = new Intl.DateTimeFormat('tr-TR', { day: 'numeric' });
const fullDay = (date: string) => dayFormat.format(new Date(`${date}T12:00:00+03:00`));

/** Eksen için "yuvarlak" üst sınır: 1, 2, 5 × 10ⁿ. */
export function niceCeil(value: number): number {
  if (value <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const fraction = value / magnitude;
  return (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) * magnitude;
}

/** Uçlardaki sütunlarda ipucu kartın dışına taşmasın diye hizası kaydırılır. */
const tipShift = (position: number) => (position < 0.2 ? 'translateX(-15%)' : position > 0.75 ? 'translateX(-85%)' : 'translateX(-50%)');

export interface Series {
  key: string;
  name: string;
  /** CSS rengi veya değişkeni; renk tek başına anlam taşımaz, ad göstergede yazılıdır. */
  color: string;
  values: number[];
}

interface ColumnChartProps {
  title: string;
  description: string;
  days: string[];
  series: Series[];
  /** Değerleri gösterilecek biçime çevirir (para, adet). */
  format: (value: number) => string;
  /** Tüm değerler sıfırken gösterilen açıklama. */
  emptyText: string;
}

/** Son N günün sütun grafiği. Birden çok seri varsa üst üste yığılır (yığılan seriler aynı birimdedir). */
export function ColumnChart({ title, description, days, series, format, emptyText }: ColumnChartProps) {
  const headingId = useId();
  const [active, setActive] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);

  const totals = days.map((_, index) => series.reduce((sum, item) => sum + item.values[index], 0));
  const top = niceCeil(Math.max(...totals));
  const empty = totals.every((value) => value === 0);

  return (
    <figure className="viz" aria-labelledby={headingId}>
      <figcaption>
        <h3 id={headingId}>{title}</h3>
        <p className="muted">{description}</p>
      </figcaption>

      {series.length > 1 ? (
        <ul className="viz-legend" aria-label="Seriler">
          {series.map((item) => (
            <li key={item.key}>
              <span className="viz-swatch" style={{ background: item.color }} aria-hidden="true" />
              {item.name}
            </li>
          ))}
        </ul>
      ) : null}

      {asTable ? (
        <div className="table-scroll">
          <table className="compact-table">
            <thead>
              <tr>
                <th scope="col">Gün</th>
                {series.map((item) => (
                  <th key={item.key} scope="col">
                    {item.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {days.map((day, index) => (
                <tr key={day}>
                  <th scope="row">{fullDay(day)}</th>
                  {series.map((item) => (
                    <td key={item.key}>{format(item.values[index])}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="viz-plot-wrap">
          <div className="viz-axis" aria-hidden="true">
            <span>{format(top)}</span>
            <span>{format(top / 2)}</span>
            <span>{format(0)}</span>
          </div>
          <div className="viz-plot" onMouseLeave={() => setActive(null)} style={{ ['--days' as string]: days.length }}>
            {empty ? <p className="viz-empty muted">{emptyText}</p> : null}
            {days.map((day, index) => (
              <div
                key={day}
                className="viz-col"
                tabIndex={0}
                role="img"
                aria-label={`${fullDay(day)}: ${series.map((item) => `${item.name} ${format(item.values[index])}`).join(', ')}`}
                onMouseEnter={() => setActive(index)}
                onFocus={() => setActive(index)}
                onBlur={() => setActive(null)}
              >
                <div className="viz-stack" style={{ height: `${(totals[index] / top) * 100}%` }}>
                  {series.map((item) =>
                    item.values[index] > 0 ? <span key={item.key} className="viz-seg" style={{ background: item.color, flexGrow: item.values[index] }} /> : null,
                  )}
                </div>
                <span className="viz-day" aria-hidden="true">
                  {dayOfMonth.format(new Date(`${day}T12:00:00+03:00`))}
                </span>
              </div>
            ))}
            {active !== null ? (
              <div className="viz-tip" role="status" style={{ left: `${((active + 0.5) / days.length) * 100}%`, transform: tipShift(active / days.length) }}>
                <strong>{fullDay(days[active])}</strong>
                {series.map((item) => (
                  <span key={item.key}>
                    <i className="viz-swatch" style={{ background: item.color }} aria-hidden="true" /> {item.name}: {format(item.values[active])}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      )}

      <button type="button" className="viz-toggle" onClick={() => setAsTable((value) => !value)} aria-pressed={asTable}>
        {asTable ? 'Grafik olarak göster' : 'Tablo olarak göster'}
      </button>
    </figure>
  );
}

export interface BarRow {
  key: string;
  label: string;
  value: number;
  /** Değerin yanında yazılan metin; verilmezse sayı yazılır. */
  text?: string;
}

/** Yatay çubuk listesi: etiket solda, değer çubuğun yanında; her çubuğun değeri yazılıdır. */
export function BarList({ title, description, rows, empty }: { title: string; description?: string; rows: BarRow[]; empty: string }) {
  const headingId = useId();
  const max = Math.max(...rows.map((row) => row.value), 0);
  return (
    <section className="viz" aria-labelledby={headingId}>
      <h3 id={headingId}>{title}</h3>
      {description ? <p className="muted">{description}</p> : null}
      {rows.every((row) => row.value === 0) ? (
        <p className="muted">{empty}</p>
      ) : (
        <ul className="viz-bars">
          {rows.map((row) => (
            <li key={row.key} className={row.value === 0 ? 'is-zero' : undefined}>
              <span className="viz-bars__label">{row.label}</span>
              <span className="viz-bars__track" aria-hidden="true">
                <span className="viz-bars__fill" style={{ width: max > 0 ? `${(row.value / max) * 100}%` : 0 }} />
              </span>
              <span className="viz-bars__value">{row.text ?? row.value}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Tek sayılık özet: büyük değer ve küçük açıklama. */
export function StatTile({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: 'good' | 'attention' }) {
  return (
    <div className={`stat-tile${tone ? ` stat-tile--${tone}` : ''}`}>
      <span className="stat-tile__label">{label}</span>
      <strong className="stat-tile__value">{value}</strong>
      {hint ? <span className="stat-tile__hint">{hint}</span> : null}
    </div>
  );
}
