import { useMemo } from 'react';
import { formatNumber, formatTrackingNumber } from '../lib/format';
import type { RouteView } from '../lib/types';
import { LiveMap, MapMarker } from './LiveMap';

const SOLVER_LABELS: Record<string, string> = {
  OR_TOOLS: 'Rota optimizasyonu',
  TRIVIAL: 'Tek durak',
  NEAREST_NEIGHBOUR: 'En yakın komşu yöntemi',
};

/** Kuryenin şubeden çıkıp şubeye dönen günlük rotası: harita, sıralı duraklar ve toplam mesafe (FR-31, FR-32). */
export function RoutePanel({ route, updating = false }: { route: RouteView; updating?: boolean }) {
  const markers = useMemo<MapMarker[]>(() => {
    // Aynı koordinattaki duraklar (aynı adres) tek işarette gösterilir: "1-6" gibi.
    const groups = new Map<string, RouteView['stops']>();
    for (const stop of route.stops) {
      const key = `${stop.lat.toFixed(5)},${stop.lng.toFixed(5)}`;
      groups.set(key, [...(groups.get(key) ?? []), stop]);
    }
    return [
      { id: 'depot', kind: 'depot', lat: route.depot.lat, lng: route.depot.lng, title: `${route.depot.name} (başlangıç ve dönüş)` },
      ...[...groups.values()].map<MapMarker>((group) => {
        const first = group[0];
        const last = group[group.length - 1];
        return {
          id: first.taskId,
          kind: 'stop',
          lat: first.lat,
          lng: first.lng,
          label: group.length === 1 ? String(first.sequence) : `${first.sequence}-${last.sequence}`,
          title: group.length === 1 ? `${first.sequence}. durak: ${first.recipientName}` : `${group.length} paket aynı adreste: ${group.map((stop) => stop.recipientName).join(', ')}`,
        };
      }),
    ];
  }, [route]);
  // Yol çizgisi varsa gerçek yol, yoksa durakları sırayla birleştiren düz çizgi çizilir.
  const onRoad = route.pathSource === 'ROAD' && route.geometry !== null;
  const returnPath = useMemo(() => (onRoad && route.returnGeometry ? route.returnGeometry.map(([lat, lng]) => ({ lat, lng })) : undefined), [route, onRoad]);
  const path = useMemo(
    () =>
      onRoad && route.geometry
        ? route.geometry.map(([lat, lng]) => ({ lat, lng }))
        : [route.depot, ...route.stops, route.depot].map((point) => ({ lat: point.lat, lng: point.lng })),
    [route, onRoad],
  );
  const solver = route.solver ? SOLVER_LABELS[route.solver] ?? route.solver : null;

  return (
    <section className="panel stack" aria-labelledby="route-title">
      <div className="live__head">
        <div>
          <h2 id="route-title" style={{ fontSize: 'var(--step-2)' }}>
            Günlük rota
          </h2>
          <p className="muted" aria-busy={updating}>
            {route.stops.length} durak, toplam {formatNumber(route.totalDistanceKm)} km
            {route.optimized ? ` (${route.depot.name} dönüşü dahil)` : ''}
            {route.stops.length > 0 ? (onRoad ? '. Mesafeler karayoluna göredir' : '. Mesafeler kuş uçuşudur, yol bilgisi alınamadı') : ''}
            {solver ? `. Yöntem: ${solver}` : ''}
          </p>
        </div>
        {updating ? (
          <span className="badge badge--waiting" role="status">
            Rota güncelleniyor…
          </span>
        ) : (
          <span className={`badge ${route.optimized ? 'badge--done' : 'badge--attention'}`}>{route.optimized ? 'Optimize edildi' : 'Atama sırası'}</span>
        )}
      </div>

      {route.message ? <p className="notice notice--warn">{route.message}</p> : null}
      {route.unscheduled.length > 0 ? (
        <p className="notice notice--warn">
          Araç kapasitesine sığmadığı için sıraya alınmayan paketler: {route.unscheduled.map((task) => formatTrackingNumber(task.trackingNumber)).join(', ')}. Bu paketleri şube personeliyle yeniden planlayın.
        </p>
      ) : null}

      <LiveMap markers={markers} path={path} returnPath={returnPath} pathKind={onRoad ? 'road' : 'straight'} label="Günlük rotayı gösteren harita" height={340} />

      <ol className="route-list">
        {route.stops.map((stop) => (
          <li key={stop.taskId}>
            <span className="route-list__n">{stop.sequence}</span>
            <span>
              <strong>{stop.recipientName}</strong>
              <br />
              <span className="muted">
                {stop.addressLine}, {stop.district}
              </span>
            </span>
            <span className="muted route-list__km">{stop.distanceFromPreviousKm === 0 ? 'Aynı adres' : `${formatNumber(stop.distanceFromPreviousKm)} km`}</span>
          </li>
        ))}
        {route.stops.length > 0 ? (
          <li className="route-list__return">
            <span className="route-list__n" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 11l8-7 8 7v9H4z" />
              </svg>
            </span>
            <span>
              <strong>{route.depot.name} dönüşü</strong>
              <br />
              <span className="muted">Son duraktan şubeye dönüş (kesikli çizgi)</span>
            </span>
            <span className="muted route-list__km">{formatNumber(route.returnDistanceKm)} km</span>
          </li>
        ) : null}
      </ol>
    </section>
  );
}
