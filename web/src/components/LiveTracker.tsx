import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { api, ApiError } from '../lib/api';
import { formatTrackingNumber } from '../lib/format';
import { LiveMessage, useLiveSocket } from '../lib/liveSocket';
import type { LinkStatus, LiveView } from '../lib/types';
import { LiveMap, MapMarker } from './LiveMap';
import { ErrorNotice, Spinner } from './ui';

export type LiveSource = { kind: 'link'; token: string } | { kind: 'shipment'; id: string };

/** Konum bu süreden eskiyse "son görülme" gösterilir (UC-05). Sunucudaki eşikle aynıdır. */
const STALE_AFTER_MS = 60_000;

const CLOSED_TEXT: Record<Exclude<LinkStatus, 'ACTIVE'>, { title: string; body: string }> = {
  DELIVERED: { title: 'Paketiniz teslim edildi', body: 'Canlı izleme sona erdi. Teslimat ayrıntılarını gönderi takibinden görebilirsiniz.' },
  FAILED: { title: 'Teslimat bu kez tamamlanamadı', body: 'Canlı izleme sona erdi. Paketin sonraki adımını gönderi takibinden görebilirsiniz.' },
  RETURNING: { title: 'Paket iade sürecinde', body: 'Canlı izleme sona erdi. Güncel durumu gönderi takibinden görebilirsiniz.' },
};

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });

function ageText(seconds: number): string {
  if (seconds < 5) return 'şimdi güncellendi';
  if (seconds < 60) return `${seconds} sn önce güncellendi`;
  return `${Math.floor(seconds / 60)} dk önce güncellendi`;
}

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/**
 * Kuryenin canlı konumunu haritada gösterir (FR-29). İlk görünüm REST ile alınır, ardından WebSocket konumları
 * iter. WebSocket koptuğunda görünüm 10 saniyede bir yoklanarak güncel tutulur; böylece yayın servisi
 * kesilse de harita donmaz.
 */
export function LiveTracker({ source, quiet = false }: { source: LiveSource; quiet?: boolean }) {
  const client = useQueryClient();
  const key = useMemo(() => ['live', source.kind, source.kind === 'link' ? source.token : source.id], [source]);
  const path = source.kind === 'link' ? `/live/links/${encodeURIComponent(source.token)}` : `/live/shipments/${source.id}`;
  const [closedStatus, setClosedStatus] = useState<LinkStatus | null>(null);
  const now = useNow(1000);

  const socketRequest = useMemo(() => (source.kind === 'link' ? { link: source.token } : { shipmentId: source.id }), [source]);
  const view = useQuery({
    queryKey: key,
    queryFn: () => api.get<LiveView>(path, { auth: source.kind === 'shipment' }),
    retry: (count, error) => !(error instanceof ApiError && error.status >= 400 && error.status < 500) && count < 2,
    refetchInterval: (query) => (query.state.error || closedStatus ? false : 10_000),
  });

  const socket = useLiveSocket(view.data && !closedStatus ? socketRequest : null, (message: LiveMessage) => {
    if (message.type === 'location') {
      client.setQueryData<LiveView>(key, (previous) =>
        previous ? { ...previous, location: { lat: message.lat, lng: message.lng, speedKmh: message.speedKmh, at: message.at }, lastSeenAt: message.at, stale: false } : previous,
      );
    } else if (message.type === 'closed') {
      setClosedStatus(message.status);
    }
  });

  const data = view.data;
  const markers = useMemo<MapMarker[]>(() => {
    if (!data) return [];
    const list: MapMarker[] = [];
    if (data.destination) list.push({ id: 'destination', kind: 'destination', ...data.destination, title: 'Teslimat adresiniz' });
    if (data.location && !closedStatus) {
      list.push({ id: 'courier', kind: 'courier', lat: data.location.lat, lng: data.location.lng, title: `Kurye ${data.courierName}`, stale: Date.now() - Date.parse(data.location.at) > STALE_AFTER_MS });
    }
    return list;
    // yenileme `data` değişince yapılır; saniyelik `now` işaretleri yeniden kurmasın
  }, [data, closedStatus]);

  if (view.isPending) return <Spinner label="Canlı konum yükleniyor" />;

  if (view.error) {
    const error = view.error;
    if (error instanceof ApiError && error.status === 410) {
      const reported = error.details?.status as LinkStatus | undefined;
      const status: Exclude<LinkStatus, 'ACTIVE'> = reported && reported !== 'ACTIVE' ? reported : 'DELIVERED';
      const trackingNumber = error.details?.trackingNumber as string | undefined;
      if (quiet) return null;
      return <ClosedNotice status={status} trackingNumber={trackingNumber} expired={error.code === 'LINK_EXPIRED'} />;
    }
    if (quiet && error instanceof ApiError && error.status === 404) return null;
    if (error instanceof ApiError && error.status === 404) {
      return (
        <div className="empty">
          <h2 style={{ fontSize: 'var(--step-3)' }}>Bu bağlantı geçerli değil</h2>
          <p className="muted">Bağlantıyı eksiksiz kopyaladığınızdan emin olun. Canlı izleme yalnızca paket dağıtımdayken açıktır.</p>
          <Link className="btn" to="/takip">
            Takip numarasıyla sorgula
          </Link>
        </div>
      );
    }
    return <ErrorNotice error={error} />;
  }

  if (closedStatus) return <ClosedNotice status={closedStatus === 'ACTIVE' ? 'DELIVERED' : closedStatus} trackingNumber={data?.trackingNumber} />;

  const location = data?.location ?? null;
  const ageSeconds = location ? Math.max(0, Math.floor((now - Date.parse(location.at)) / 1000)) : null;
  const stale = !location || (ageSeconds as number) * 1000 > STALE_AFTER_MS;

  let headline = 'Kuryeniz yolda';
  let detail = `${data?.courierName} paketinizi getiriyor.`;
  if (!location) {
    headline = 'Kurye henüz konum paylaşmadı';
    detail = 'Konum bilgisi geldiğinde harita kendiliğinden güncellenir.';
  } else if (stale) {
    headline = 'Konum bilgisi gecikiyor';
    detail = `Son görülme: ${timeOf(location.at)}. Kurye bağlantı olmayan bir bölgede olabilir; harita yeniden konum aldığında güncellenir.`;
  }

  return (
    <section className="panel stack live" aria-label="Canlı konum">
      <div className="live__head">
        <div>
          <h2 style={{ fontSize: 'var(--step-3)' }}>{headline}</h2>
          <p className="muted">{detail}</p>
        </div>
        <span className={`badge ${stale ? 'badge--waiting' : 'badge--progress'}`} role="status">
          {stale ? 'Son görülme' : 'Canlı'}
        </span>
      </div>

      <LiveMap markers={markers} label="Kuryenin canlı konumunu gösteren harita" height={380} />

      <dl className="live__facts">
        <div>
          <dt>Takip numarası</dt>
          <dd className="mono">{data ? formatTrackingNumber(data.trackingNumber) : ''}</dd>
        </div>
        <div>
          <dt>Kurye</dt>
          <dd>{data?.courierName}</dd>
        </div>
        <div>
          <dt>Son güncelleme</dt>
          <dd>{location && ageSeconds !== null ? ageText(ageSeconds) : 'Henüz yok'}</dd>
        </div>
        <div>
          <dt>Hız</dt>
          <dd>{location && !stale && location.speedKmh !== null ? `${Math.round(location.speedKmh)} km/sa` : '–'}</dd>
        </div>
      </dl>
      {socket === 'reconnecting' ? (
        <p className="muted live__note" role="status">
          Canlı bağlantı yeniden kuruluyor. Bu sırada harita birkaç saniyede bir yenilenir.
        </p>
      ) : null}
    </section>
  );
}

function ClosedNotice({ status, trackingNumber, expired }: { status: Exclude<LinkStatus, 'ACTIVE'>; trackingNumber?: string; expired?: boolean }) {
  const text = expired ? { title: 'Bağlantının süresi doldu', body: 'Bu canlı izleme bağlantısı artık geçerli değil. Güncel durumu gönderi takibinden görebilirsiniz.' } : CLOSED_TEXT[status] ?? CLOSED_TEXT.DELIVERED;
  return (
    <div className="empty">
      <h2 style={{ fontSize: 'var(--step-3)' }}>{text.title}</h2>
      <p className="muted">{text.body}</p>
      {trackingNumber ? (
        <Link className="btn" to={`/takip/${trackingNumber}`}>
          Gönderi takibini aç
        </Link>
      ) : null}
    </div>
  );
}
