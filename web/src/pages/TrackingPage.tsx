import { useQuery } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { DeliveryGauge } from '../components/DeliveryGauge';
import { LiveTracker } from '../components/LiveTracker';
import { TrackingTimeline } from '../components/TrackingTimeline';
import { ErrorNotice, Field, Spinner, StatusBadge } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDateTime, formatTrackingNumber } from '../lib/format';
import type { Shipment, TrackingView } from '../lib/types';

/** Takip numarasını boşluk, tire ve küçük harften arındırır (sunucudaki kuralla aynı). */
const normalize = (value: string) => value.replace(/[\s-]/g, '').toUpperCase();

/** Herkese açık gönderi takibi (FR-25): giriş gerektirmez, kişisel bilgiler maskelidir. */
export function TrackingPage() {
  const { number } = useParams();
  // SMS'teki bağlantı: /takip/<numara>?k=<süreli anahtar>. Anahtar, giriş yapmayan alıcıya canlı konumu açar.
  const [params] = useSearchParams();
  const liveKey = params.get('k') ?? undefined;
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
          <TrackingResult view={tracking.data} liveKey={liveKey} />
        )
      ) : null}
    </>
  );
}

/**
 * Dağıtımdaki gönderi için canlı harita. Takip numarası herkese açık olduğundan konum yalnızca gönderici (ve yönetici)
 * giriş yapmışsa gösterilir; alıcı kendi canlı bağlantısını SMS ile alır. Böylece numarayı bilen herkes kuryenin
 * yerini göremez.
 */
function LiveSection({ trackingNumber, liveKey }: { trackingNumber: string; liveKey?: string }) {
  const { user, restoring } = useAuth();
  const canWatch = user?.role === 'customer' || user?.role === 'admin';
  const lookup = useQuery({
    queryKey: ['live-lookup', trackingNumber, user?.id],
    queryFn: () => api.get<{ shipmentId: string }>(`/live/lookup/${trackingNumber}`),
    enabled: canWatch && !liveKey,
    retry: false,
  });

  // SMS bağlantısındaki süreli anahtar giriş gerektirmeden canlı konumu açar (alıcı)
  if (liveKey) return <LiveTracker source={{ kind: 'link', token: liveKey }} quiet />;
  if (restoring) return null;
  if (lookup.data) return <LiveTracker source={{ kind: 'shipment', id: lookup.data.shipmentId }} />;
  if (canWatch && lookup.isPending) return <Spinner label="Canlı konum yükleniyor" />;

  let note = 'Canlı konum yalnızca gönderici ve alıcı tarafından izlenebilir. Gönderici iseniz giriş yaparak, alıcı iseniz SMS ile gelen bağlantıyı açarak haritayı görebilirsiniz.';
  if (canWatch) note = 'Bu paketin canlı konumu yalnızca göndericisi tarafından izlenebilir.';
  else if (user) note = 'Canlı konumu yalnızca paketin göndericisi ve yönetici görebilir.';
  return (
    <section className="panel stack">
      <h2 style={{ fontSize: 'var(--step-2)' }}>Paketiniz dağıtımda</h2>
      <p className="muted">{note}</p>
      {!user ? (
        <div>
          <Link className="btn btn--ghost" to="/giris" state={{ from: `/takip/${trackingNumber}` }}>
            Giriş yap
          </Link>
        </div>
      ) : null}
    </section>
  );
}

/** Gönderen müşteri giriş yapmışsa, takip sayfasından kendi gönderisinin işlemlerine (iptal, ayrıntı, ödeme) geçebilir. */
function OwnerActions({ trackingNumber }: { trackingNumber: string }) {
  const { user } = useAuth();
  const mine = useQuery({
    queryKey: ['shipments'],
    queryFn: () => api.get<Shipment[]>('/shipments'),
    enabled: user?.role === 'customer',
  });
  const shipment = mine.data?.find((item) => item.trackingNumber === trackingNumber);
  if (!shipment) return null;
  return (
    <div>
      <Link className="btn btn--ghost" to={`/gonderiler/${shipment.id}`}>
        Gönderi ayrıntıları ve işlemler
      </Link>
    </div>
  );
}

// Sorgu sonucunu gösterir. Telefon ve ad zaten sunucuda maskelenmiş gelir, burada ek bir gizleme yapılmaz.
function TrackingResult({ view, liveKey }: { view: TrackingView; liveKey?: string }) {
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
          <OwnerActions trackingNumber={view.trackingNumber} />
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
        {view.status === 'OUT_FOR_DELIVERY' ? <LiveSection trackingNumber={view.trackingNumber} liveKey={liveKey} /> : null}
        <TrackingTimeline events={view.events} />
      </div>
    </div>
  );
}
