import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AdminTabs } from '../components/AdminTabs';
import { LiveMap, MapMarker } from '../components/LiveMap';
import { ErrorNotice, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { formatTrackingNumber } from '../lib/format';
import { LiveMessage, useLiveSocket } from '../lib/liveSocket';
import type { CourierOverview } from '../lib/types';

const STALE_AFTER_MS = 60_000;
const SCOPE_ALL = { scope: 'all' } as const;

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** Yönetici haritası: dağıtımdaki tüm kuryeler tek haritada, konumları canlı güncellenir (FR-30). */
export function AdminLivePage() {
  const client = useQueryClient();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const couriers = useQuery({
    queryKey: ['live-couriers'],
    queryFn: () => api.get<CourierOverview[]>('/live/couriers'),
    // WebSocket kesilirse liste yoklamayla güncel kalır
    refetchInterval: 15_000,
  });

  const onMessage = useCallback(
    (message: LiveMessage) => {
      if (message.type === 'location' && message.courierId) {
        client.setQueryData<CourierOverview[]>(['live-couriers'], (previous) =>
          previous?.map((courier) =>
            courier.courierId === message.courierId
              ? { ...courier, location: { lat: message.lat, lng: message.lng, speedKmh: message.speedKmh, at: message.at }, lastSeenAt: message.at, stale: false }
              : courier,
          ),
        );
      } else if (message.type === 'link-closed' || message.type === 'snapshot') {
        // Bir paket teslim edildi veya yeni dağıtım başladı: durak listesi sunucudan yeniden alınır
        void client.invalidateQueries({ queryKey: ['live-couriers'] });
      }
    },
    [client],
  );
  const socket = useLiveSocket(SCOPE_ALL, onMessage);

  const list = useMemo(() => couriers.data ?? [], [couriers.data]);
  const markers = useMemo<MapMarker[]>(() => {
    const result: MapMarker[] = [];
    for (const courier of list) {
      for (const stop of courier.stops) {
        if (stop.destination) {
          result.push({ id: `stop-${stop.shipmentId}`, kind: 'stop', ...stop.destination, label: stop.sequence ? String(stop.sequence) : '•', title: `${courier.courierName}: ${formatTrackingNumber(stop.trackingNumber)}` });
        }
      }
      if (courier.location) {
        result.push({
          id: `courier-${courier.courierId}`,
          kind: 'courier',
          lat: courier.location.lat,
          lng: courier.location.lng,
          title: courier.courierName,
          stale: now - Date.parse(courier.location.at) > STALE_AFTER_MS,
        });
      }
    }
    return result;
    // saniyelik saat yalnızca soluk görünümü etkiler; işaretleri yeniden kurmaz
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, Math.floor(now / 5000)]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1 style={{ fontSize: 'var(--step-5)' }}>Yönetim</h1>
          <p className="muted">Dağıtımdaki kuryeleri ve paket duraklarını canlı izleyin.</p>
        </div>
      </div>
      <AdminTabs />

      {couriers.isPending ? (
        <Spinner />
      ) : couriers.error ? (
        <ErrorNotice error={couriers.error} />
      ) : (
        <div className="two-col two-col--map">
          <section className="panel stack" aria-label="Dağıtım haritası">
            <LiveMap markers={markers} label="Dağıtımdaki tüm kuryeleri gösteren harita" height={520} />
            <p className="muted live__note" role="status">
              {socket === 'live' ? 'Canlı bağlantı açık: konumlar anında güncellenir.' : socket === 'closed' ? 'Canlı bağlantı kapandı. Liste birkaç saniyede bir yenilenir.' : 'Canlı bağlantı kuruluyor. Liste birkaç saniyede bir yenilenir.'}
            </p>
          </section>
          <section className="stack" aria-label="Kuryeler">
            <h2 style={{ fontSize: 'var(--step-2)' }}>Dağıtımdaki kuryeler ({list.length})</h2>
            {list.length === 0 ? (
              <div className="empty">
                <p>Şu anda dağıtımda kurye yok.</p>
                <p className="muted">Bir kurye dağıtıma çıktığında burada ve haritada görünür.</p>
              </div>
            ) : (
              list.map((courier) => {
                const stale = !courier.location || now - Date.parse(courier.location.at) > STALE_AFTER_MS;
                return (
                  <article className="panel stack courier-card" key={courier.courierId}>
                    <div className="live__head">
                      <div>
                        <h3>{courier.courierName}</h3>
                        <p className="muted">{courier.branchName ?? 'Şube bilgisi yok'}</p>
                      </div>
                      <span className={`badge ${stale ? 'badge--waiting' : 'badge--progress'}`}>{stale ? 'Konum gecikiyor' : 'Canlı'}</span>
                    </div>
                    <p className="muted" style={{ fontSize: 'var(--step--1)' }}>
                      {courier.location ? `Son konum: ${timeOf(courier.location.at)}${courier.location.speedKmh !== null && !stale ? `, ${Math.round(courier.location.speedKmh)} km/sa` : ''}` : 'Henüz konum paylaşmadı'}
                    </p>
                    <ul className="stop-list">
                      {courier.stops.map((stop) => (
                        <li key={stop.shipmentId}>
                          <span className="route-list__n">{stop.sequence ?? '•'}</span>
                          <span className="mono">{formatTrackingNumber(stop.trackingNumber)}</span>
                        </li>
                      ))}
                    </ul>
                  </article>
                );
              })
            )}
          </section>
        </div>
      )}
    </>
  );
}
