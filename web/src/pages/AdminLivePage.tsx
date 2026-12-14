import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { AdminTabs } from '../components/AdminTabs';
import { LiveMap, MapMarker } from '../components/LiveMap';
import { ErrorNotice, Field, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { formatTrackingNumber } from '../lib/format';
import { LiveMessage, useLiveSocket } from '../lib/liveSocket';
import type { CourierOverview, LiveStop } from '../lib/types';

const STALE_AFTER_MS = 60_000;
const SCOPE_ALL = { scope: 'all' } as const;

/**
 * Sunucudaki `sequence`, kuryenin en son "Rotayı hesapla" dediği andaki sıradır; sonradan teslim edilen duraklar
 * yüzünden 1, 8 gibi boşluklu kalabilir ya da sonradan dağıtıma çıkan paketlerde hiç olmayabilir. Gösterimde,
 * hesaplanmış duraklar kendi aralarındaki sıraya göre 1'den başlayarak yeniden numaralanır; henüz sıraya
 * girmemiş duraklar numarasız (•) kalır.
 */
function rankStops(stops: LiveStop[]): { stop: LiveStop; rank: number | null }[] {
  const planned = stops.filter((stop) => stop.sequence !== null).sort((a, b) => (a.sequence as number) - (b.sequence as number));
  const ranks = new Map(planned.map((stop, index) => [stop.shipmentId, index + 1]));
  return [...stops]
    .map((stop) => ({ stop, rank: ranks.get(stop.shipmentId) ?? null }))
    .sort((a, b) => (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER));
}

/** Aynı kuryenin aynı noktadaki (yaklaşık 10 m) durakları tek işarette toplanır; yoksa üst üste binip kaybolurlar. */
function groupByPlace(ranked: { stop: LiveStop; rank: number | null }[]) {
  const groups = new Map<string, { lat: number; lng: number; items: { stop: LiveStop; rank: number | null }[] }>();
  for (const item of ranked) {
    const destination = item.stop.destination;
    if (!destination) continue;
    const key = `${destination.lat.toFixed(4)},${destination.lng.toFixed(4)}`;
    const group = groups.get(key) ?? { lat: destination.lat, lng: destination.lng, items: [] };
    group.items.push(item);
    groups.set(key, group);
  }
  return [...groups.entries()];
}

const lower = (text: string) => [...text].map((char) => char.toLocaleLowerCase('tr')).join('');

/**
 * Aramayla eşleşen aralıkları bulur. Boşluk ve tireler yok sayılır; böylece "KT 0000 0000 0101" biçimli bir
 * metinde "00000101" ya da "kemal yıldız" içinde "malyı" de eşleşir. Dönen aralıklar özgün metne göredir.
 */
function matchRanges(text: string, query: string): [number, number][] {
  const needle = lower(query).replace(/[\s-]/g, '');
  if (!needle) return [];
  const compact: string[] = [];
  const origin: number[] = [];
  [...text].forEach((char, index) => {
    if (/[\s-]/.test(char)) return;
    compact.push(lower(char));
    origin.push(index);
  });
  const haystack = compact.join('');
  const ranges: [number, number][] = [];
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) {
    ranges.push([origin[at], origin[at + needle.length - 1] + 1]);
  }
  return ranges;
}

/** Aranan kısmı sarı işaretler; arama boşsa metni olduğu gibi verir. */
function Highlight({ text, query }: { text: string; query: string }) {
  const ranges = matchRanges(text, query);
  if (ranges.length === 0) return <>{text}</>;
  const parts: ReactNode[] = [];
  let cursor = 0;
  ranges.forEach(([from, to], index) => {
    if (from > cursor) parts.push(text.slice(cursor, from));
    parts.push(<mark className="hit" key={index}>{text.slice(from, to)}</mark>);
    cursor = to;
  });
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}

/** Eşleşen durak uzun bir listenin altında kalmasın diye görünür alana getirilir. */
const scrollIntoViewOnce = (element: HTMLElement | null) => element?.scrollIntoView({ block: 'nearest' });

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

  const all = useMemo(() => couriers.data ?? [], [couriers.data]);
  const [search, setSearch] = useState('');
  // Arama kurye adı, şube adı veya takip numarası (boşluk/tire yok sayılır) üzerinden yapılır. Harita da aynı listeyi
  // gösterir; eşleşen kurye, şube ve duraklar sarı vurgulanır, böylece onlarca paket arasında sonuç hemen görülür.
  const query = search.trim();
  const hits = useMemo(() => {
    const map = new Map<string, { name: boolean; branch: boolean; stops: Set<string> }>();
    if (!query) return map;
    const trackingSearch = query.replace(/[\s-]/g, '').length >= 3;
    for (const courier of all) {
      const stops = new Set(trackingSearch ? courier.stops.filter((stop) => matchRanges(formatTrackingNumber(stop.trackingNumber), query).length > 0).map((stop) => stop.shipmentId) : []);
      const name = matchRanges(courier.courierName, query).length > 0;
      const branch = matchRanges(courier.branchName ?? '', query).length > 0;
      if (name || branch || stops.size > 0) map.set(courier.courierId, { name, branch, stops });
    }
    return map;
  }, [all, query]);
  const list = useMemo(() => (query ? all.filter((courier) => hits.has(courier.courierId)) : all), [all, query, hits]);
  const markers = useMemo<MapMarker[]>(() => {
    const result: MapMarker[] = [];
    for (const courier of list) {
      for (const [key, group] of groupByPlace(rankStops(courier.stops))) {
        const first = group.items[0];
        const numbers = group.items.map((item) => item.rank).filter((rank): rank is number => rank !== null);
        const label = group.items.length > 1 ? `×${group.items.length}` : first.rank !== null ? String(first.rank) : '•';
        const names = group.items.map((item) => formatTrackingNumber(item.stop.trackingNumber)).join(', ');
        const order = numbers.length ? ` (sıra ${numbers.join(', ')})` : '';
        const highlight = group.items.some((item) => hits.get(courier.courierId)?.stops.has(item.stop.shipmentId));
        result.push({ id: `stop-${courier.courierId}-${key}`, kind: 'stop', lat: group.lat, lng: group.lng, label, title: `${courier.courierName}: ${names}${order}`, highlight });
      }
      if (courier.location) {
        result.push({
          id: `courier-${courier.courierId}`,
          kind: 'courier',
          lat: courier.location.lat,
          lng: courier.location.lng,
          title: courier.courierName,
          stale: now - Date.parse(courier.location.at) > STALE_AFTER_MS,
          highlight: Boolean(hits.get(courier.courierId)?.name),
        });
      }
    }
    return result;
    // saniyelik saat yalnızca soluk görünümü etkiler; işaretleri yeniden kurmaz
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, hits, Math.floor(now / 5000)]);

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
            <h2 style={{ fontSize: 'var(--step-2)' }}>
              Dağıtımdaki kuryeler ({search.trim() ? `${list.length} / ${all.length}` : all.length})
            </h2>
            {all.length > 0 ? (
              <Field label="Kurye, şube veya takip numarası ara">
                {(props) => <input {...props} type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Örn. Kemal, Çankaya ya da KT 0000 0000 0101" autoComplete="off" spellCheck={false} />}
              </Field>
            ) : null}
            <p className="muted live__note">Numara, kuryenin hesapladığı rota sırasıdır; • henüz sıraya girmemiş durağı, ×2 gibi işaretler aynı adresteki birden çok paketi gösterir.</p>
            {list.length === 0 ? (
              <div className="empty">
                {all.length === 0 ? (
                  <>
                    <p>Şu anda dağıtımda kurye yok.</p>
                    <p className="muted">Bir kurye dağıtıma çıktığında burada ve haritada görünür.</p>
                  </>
                ) : (
                  <>
                    <p>Aramanızla eşleşen kurye yok.</p>
                    <p className="muted">Ad, şube veya takip numarasını kontrol edin.</p>
                  </>
                )}
              </div>
            ) : (
              list.map((courier) => {
                const stale = !courier.location || now - Date.parse(courier.location.at) > STALE_AFTER_MS;
                const hit = hits.get(courier.courierId);
                return (
                  <article className={`panel stack courier-card${hit?.name ? ' is-hit' : ''}`} key={courier.courierId}>
                    <div className="live__head">
                      <div>
                        <h3>
                          <Highlight text={courier.courierName} query={query} />
                        </h3>
                        <p className="muted">
                          <Highlight text={courier.branchName ?? 'Şube bilgisi yok'} query={query} />
                        </p>
                      </div>
                      <span className={`badge ${stale ? 'badge--waiting' : 'badge--progress'}`}>{stale ? 'Konum gecikiyor' : 'Canlı'}</span>
                    </div>
                    <p className="muted" style={{ fontSize: 'var(--step--1)' }}>
                      {courier.location ? `Son konum: ${timeOf(courier.location.at)}${courier.location.speedKmh !== null && !stale ? `, ${Math.round(courier.location.speedKmh)} km/sa` : ''}` : 'Henüz konum paylaşmadı'}
                    </p>
                    <ul className={`stop-list${hit && hit.stops.size > 0 ? ' has-hits' : ''}`}>
                      {rankStops(courier.stops).map(({ stop, rank }) => (
                        <li key={stop.shipmentId} className={hit?.stops.has(stop.shipmentId) ? 'is-hit' : undefined} ref={hit?.stops.has(stop.shipmentId) ? scrollIntoViewOnce : undefined}>
                          <span className="route-list__n">{rank ?? '•'}</span>
                          <span className="mono">
                            <Highlight text={formatTrackingNumber(stop.trackingNumber)} query={query} />
                          </span>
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
