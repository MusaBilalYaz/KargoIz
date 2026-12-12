import type { ReactNode } from 'react';
import { formatMoney, formatNumber, ZONE_LABELS } from '../lib/format';
import type { Quote } from '../lib/types';
import { Countdown } from './ui';

/** Ücret teklifini kargo etiketi biçiminde gösterir: rota, ölçüler ve toplam tutar. */
export function QuoteLabel({ quote, onExpire, children }: { quote: Quote; onExpire?: () => void; children?: ReactNode }) {
  const volumetricWins = quote.desi > quote.weightKg;
  return (
    <article className="label" aria-label="Ücret teklifi">
      <div className="label__section">
        <p className="muted">{ZONE_LABELS[quote.zone]} gönderi</p>
        <div className="label__route" style={{ marginTop: 6 }}>
          <span>{quote.originCity}</span>
          <span className="label__route-arrow" aria-hidden="true">
            ›
          </span>
          <span className="visually-hidden">ile</span>
          <span>{quote.destinationCity}</span>
        </div>
        <dl className="label__meta">
          <div>
            <dt>Ağırlık</dt>
            <dd>{formatNumber(quote.weightKg)} kg</dd>
          </div>
          <div>
            <dt>Ölçüler</dt>
            <dd>
              {quote.lengthCm}×{quote.widthCm}×{quote.heightCm} cm
            </dd>
          </div>
          <div>
            <dt>Desi</dt>
            <dd>{formatNumber(quote.desi)}</dd>
          </div>
          <div>
            <dt>Ücrete esas</dt>
            <dd>{formatNumber(quote.chargeableWeight)} {volumetricWins ? 'desi' : 'kg'}</dd>
          </div>
        </dl>
      </div>
      <div className="label__perforation" aria-hidden="true" />
      <div className="label__section">
        <div className="label__total">
          <div>
            <p className="muted">KDV dahil toplam</p>
            <p className="label__amount">{formatMoney(quote.totalAmount)}</p>
          </div>
          <p className="muted" style={{ textAlign: 'right', fontSize: 'var(--step--1)' }}>
            {formatMoney(quote.netAmount)} + {formatMoney(quote.vatAmount)} KDV
            <br />
            {quote.expired ? 'Teklifin süresi doldu' : <>Teklif geçerliliği <Countdown plain deadline={quote.expiresAt} onExpire={onExpire} /></>}
          </p>
        </div>
        {children ? <div style={{ marginTop: 20 }}>{children}</div> : null}
      </div>
    </article>
  );
}
