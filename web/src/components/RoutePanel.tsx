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
export function RoutePanel({ route }: { route: RouteView }) {
  const markers = useMemo<MapMarker[]>(
    () => [
      { id: 'depot', kind: 'depot', lat: route.depot.lat, lng: route.depot.lng, title: `${route.depot.name} (başlangıç ve dönüş)` },
      ...route.stops.map<MapMarker>((stop) => ({
        id: stop.taskId,
        kind: 'stop',
        lat: stop.lat,
        lng: stop.lng,
        label: String(stop.sequence),
        title: `${stop.sequence}. durak: ${stop.recipientName}`,
      })),
    ],
    [route],
  );
  // Yol çizgisi varsa gerçek yol, yoksa durakları sırayla birleştiren düz çizgi çizilir.
  const onRoad = route.pathSource === 'ROAD' && route.geometry !== null;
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
          <p className="muted">
            {route.stops.length} durak, toplam {formatNumber(route.totalDistanceKm)} km
            {route.optimized ? ` (${route.depot.name} dönüşü dahil)` : ''}
            {route.stops.length > 0 ? (onRoad ? '. Mesafeler karayoluna göredir' : '. Mesafeler kuş uçuşudur, yol bilgisi alınamadı') : ''}
            {solver ? `. Yöntem: ${solver}` : ''}
          </p>
        </div>
        <span className={`badge ${route.optimized ? 'badge--done' : 'badge--attention'}`}>{route.optimized ? 'Optimize edildi' : 'Atama sırası'}</span>
      </div>

      {route.message ? <p className="notice notice--warn">{route.message}</p> : null}
      {route.unscheduled.length > 0 ? (
        <p className="notice notice--warn">
          Araç kapasitesine sığmadığı için sıraya alınmayan paketler: {route.unscheduled.map((task) => formatTrackingNumber(task.trackingNumber)).join(', ')}. Bu paketleri şube personeliyle yeniden planlayın.
        </p>
      ) : null}

      <LiveMap markers={markers} path={path} pathKind={onRoad ? 'road' : 'straight'} label="Günlük rotayı gösteren harita" height={340} />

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
            <span className="muted route-list__km">{formatNumber(stop.distanceFromPreviousKm)} km</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
