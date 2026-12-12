import { useQuery } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { DeliveryGauge } from '../components/DeliveryGauge';
import { ErrorNotice, Field, Spinner, StatusBadge } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { formatDateTime, formatTrackingNumber } from '../lib/format';
import type { TrackingView } from '../lib/types';

/** Takip numarasını boşluk, tire ve küçük harften arındırır (sunucudaki kuralla aynı). */
const normalize = (value: string) => value.replace(/[\s-]/g, '').toUpperCase();

/** Herkese açık gönderi takibi (FR-25): giriş gerektirmez, kişisel bilgiler maskelidir. */
export function TrackingPage() {
  const { number } = useParams();
  const navigate = useNavigate();
  const [input, setInput] = useState(number ? formatTrackingNumber(normalize(number)) : '');
  const [formError, setFormError] = useState<string>();

  const tracking = useQuery({
    queryKey: ['tracking', number],
    queryFn: () => api.get<TrackingView>(`/tracking/${normalize(number as string)}`, { auth: false }),
    enabled: Boolean(number),
    refetchInterval: 20_000,
    retry: (count, error) => !(error instanceof ApiError && error.status >= 400 && error.status < 500) && count < 2,
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = normalize(input);
    if (!/^KT[0-9]{12}$/.test(value)) {
      setFormError('Takip numarası KT ile başlar ve 12 rakamdan oluşur. Örnek: KT 1234 5678 9012');
      return;
    }
    setFormError(undefined);
    navigate(`/takip/${value}`);
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1 style={{ fontSize: 'var(--step-5)' }}>Gönderi takibi</h1>
          <p className="muted">Takip numaranızı girerek paketinizin son durumunu ve geçmiş hareketlerini görebilirsiniz. Giriş yapmanız gerekmez.</p>
        </div>
      </div>

      <form className="track-form" onSubmit={submit} noValidate>
        <Field label="Takip numarası" error={formError}>
          {(props) => (
            <input {...props} value={input} onChange={(event) => setInput(event.target.value)} placeholder="KT 1234 5678 9012" autoComplete="off" spellCheck={false} />
          )}
        </Field>
        <button className="btn" type="submit">
          Sorgula
        </button>
      </form>

      {number ? (
        tracking.isPending ? (
          <Spinner label="Gönderi aranıyor" />
        ) : tracking.error instanceof ApiError && tracking.error.code === 'TRACKING_NOT_FOUND' ? (
          <div className="empty">
            <h2 style={{ fontSize: 'var(--step-2)' }}>Bu numarayla kayıtlı gönderi bulunamadı</h2>
            <p className="muted">Numarayı kontrol edip tekrar deneyin. Ödemesi tamamlanmamış gönderiler henüz takip numarası almaz.</p>
          </div>
        ) : tracking.error ? (
          <ErrorNotice error={tracking.error} />
        ) : (
          <TrackingResult view={tracking.data} />
        )
      ) : null}
    </>
  );
}

function TrackingResult({ view }: { view: TrackingView }) {
  const events = [...view.events].reverse();
  return (
    <div className="detail">
      <div className="stack">
        <section className="panel stack">
          <div className="track-head">
            <div>
              <p className="muted" style={{ fontSize: 'var(--step--1)' }}>
                Takip numarası
              </p>
              <p className="tracking-number mono">{formatTrackingNumber(view.trackingNumber)}</p>
            </div>
            <StatusBadge status={view.status} label={view.statusLabel} />
          </div>
          <p className="route">
            {view.originCity} › {view.destinationCity}
          </p>
          <DeliveryGauge status={view.status} />
          <dl className="facts">
            <div>
              <dt>Gönderen</dt>
              <dd>{view.senderMasked ?? '—'}</dd>
            </div>
            <div>
              <dt>Alıcı</dt>
              <dd>{view.recipientMasked ?? '—'}</dd>
            </div>
            <div>
              <dt>Son güncelleme</dt>
              <dd>{formatDateTime(view.updatedAt)}</dd>
            </div>
          </dl>
          <p className="field__hint">Gizliliğiniz için ad ve soyadlar kısmen gizlenir; adres ve telefon bilgileri bu sayfada gösterilmez.</p>
        </section>
      </div>
      <div className="detail__side">
        <section className="panel">
          <h3>Paketin yolculuğu</h3>
          <ol className="timeline">
            {events.map((event) => (
              <li key={`${event.occurredAt}-${event.title}`}>
                <div className="timeline__title">{event.title}</div>
                <div className="timeline__meta">
                  {formatDateTime(event.occurredAt)}
                  {event.location ? `, ${event.location}` : null}
                </div>
                {event.description ? <div className="timeline__note">{event.description}</div> : null}
              </li>
            ))}
          </ol>
        </section>
      </div>
    </div>
  );
}
