import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useRef, useState, type ReactNode } from 'react';

export type MarkerKind = 'courier' | 'stop' | 'destination' | 'depot';

export interface MapMarker {
  id: string;
  kind: MarkerKind;
  lat: number;
  lng: number;
  /** Durak numarası veya kısa etiket (rakam). */
  label?: string;
  /** Fare ve ekran okuyucu için açıklama. */
  title: string;
  /** Konum eski; marker soluk gösterilir. */
  stale?: boolean;
  /** Arama sonucuyla eşleşir; işaret sarı vurgulanır ve diğerlerinin önüne alınır. */
  highlight?: boolean;
}

interface Props {
  markers: MapMarker[];
  /** Verilirse bu sırayla noktaları birleştiren rota çizgisi çizilir. */
  path?: { lat: number; lng: number }[];
  /** road: gerçek yol çizgisi (düz, kalın); straight: kuş uçuşu bağlantı (kesikli). */
  pathKind?: 'road' | 'straight';
  /** Son duraktan depoya dönüş yolu; gidişten ayırt edilsin diye soluk ve kesikli çizilir. */
  returnPath?: { lat: number; lng: number }[];
  /** Haritaya tıklanınca ya da "Büyüt" düğmesiyle büyük pencerede açılır (varsayılan: açık). */
  expandable?: boolean;
  /** Harita, görünen tüm işaretleri kapsayacak şekilde ayarlanır; kullanıcı elle oynatınca durur. */
  fit?: boolean;
  /** Erişilebilir açıklama. */
  label: string;
  height?: number;
}

interface CanvasProps extends Omit<Props, 'expandable' | 'height'> {
  height: number | string;
  /** Fare tekerleğiyle yakınlaştırma; sayfa kaydırmayı engellemesin diye yalnızca büyük pencerede açıktır. */
  scrollZoom: boolean;
  /** Verilirse harita tıklaması ve "Büyüt" düğmesi bunu çağırır. */
  onActivate?: () => void;
}

/** Kurye işareti ilk yerleşiminden sonra yeni konumlarına kayar; ilk çizimde sol üstten uçmasın diye sınıf sonradan eklenir. */
function glide(marker: L.Marker): void {
  window.setTimeout(() => marker.getElement()?.classList.add('is-gliding'), 60);
}

const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> katkıda bulunanlar';

const TRUCK_SVG =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7h11v9H3zM14 10h4l3 3v3h-7z"/><circle cx="7.5" cy="17.5" r="1.8" fill="currentColor"/><circle cx="17.5" cy="17.5" r="1.8" fill="currentColor"/></svg>';
const HOME_SVG =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 11l8-7 8 7v9H4z"/><path d="M10 20v-6h4v6"/></svg>';
const PIN_SVG =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11z"/><circle cx="12" cy="10" r="2.4" fill="currentColor"/></svg>';

function iconFor(marker: MapMarker): L.DivIcon {
  const inner = marker.kind === 'courier' ? TRUCK_SVG : marker.kind === 'depot' ? HOME_SVG : marker.kind === 'destination' ? PIN_SVG : (marker.label ?? '');
  const size = marker.kind === 'courier' ? 38 : 30;
  // Aynı noktadaki birden çok durak tek işarette "1-6" gibi bir aralıkla gösterilir; işaret genişler.
  const width = marker.kind === 'stop' && (marker.label?.length ?? 0) > 2 ? 14 + (marker.label?.length ?? 0) * 8 : size;
  return L.divIcon({
    className: `map-marker map-marker--${marker.kind}${marker.stale ? ' is-stale' : ''}${marker.highlight ? ' is-hit' : ''}${width > size ? ' map-marker--wide' : ''}`,
    html: `<span>${inner}</span>`,
    iconSize: [width, size],
    iconAnchor: [width / 2, size / 2],
  });
}

const EXPAND_SVG =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/></svg>';
const CLOSE_SVG =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

/**
 * Leaflet için ince React sarmalayıcısı. İşaretler kimliğine göre güncellenir: konumu değişen kurye işareti
 * yeniden oluşturulmaz, kayarak yeni yerine gider. Harita karoları OpenStreetMap'ten gelir; renkler tema
 * değişkenlerinden okunur, karanlık temada karolar CSS ile koyulaştırılır (düzen değişmez).
 */
function MapCanvas({ markers, path, returnPath, pathKind = 'straight', fit = true, label, height, scrollZoom, onActivate }: CanvasProps) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const line = useRef<L.Polyline | null>(null);
  const casing = useRef<L.Polyline | null>(null);
  const backLine = useRef<L.Polyline | null>(null);
  const activate = useRef(onActivate);
  activate.current = onActivate;
  const known = useRef(new Map<string, { marker: L.Marker; kind: MarkerKind; stale: boolean; label?: string; highlight: boolean }>());
  const userMoved = useRef(false);
  const fitting = useRef(false);
  const lastFitKey = useRef('');

  useEffect(() => {
    if (!container.current) return;
    const instance = L.map(container.current, { zoomControl: true, attributionControl: true, scrollWheelZoom: scrollZoom }).setView([39.0, 35.0], 6);
    L.tileLayer(TILE_URL, { maxZoom: 19, attribution: ATTRIBUTION }).addTo(instance);
    layer.current = L.layerGroup().addTo(instance);
    // Kod ile yapılan yakınlaştırma da zoomstart üretir; yalnızca kullanıcının hareketi otomatik ayarı durdurur.
    instance.on('dragstart zoomstart', () => {
      if (!fitting.current) userMoved.current = true;
    });
    // Harita tıklaması (sürükleme ve işaret tıklaması sayılmaz) büyük pencereyi açar.
    instance.on('click', () => activate.current?.());
    map.current = instance;
    lastFitKey.current = ''; // yeni harita örneği ilk işaretlerine yeniden sığdırılır
    userMoved.current = false;
    const resize = new ResizeObserver(() => instance.invalidateSize());
    resize.observe(container.current);
    const entries = known.current;
    return () => {
      resize.disconnect();
      instance.remove();
      map.current = null;
      layer.current = null;
      line.current = null;
      casing.current = null;
      backLine.current = null;
      entries.clear();
    };
  }, [scrollZoom]);

  useEffect(() => {
    const group = layer.current;
    const instance = map.current;
    if (!group || !instance) return;

    const next = new Set(markers.map((marker) => marker.id));
    for (const [id, entry] of known.current) {
      if (!next.has(id)) {
        group.removeLayer(entry.marker);
        known.current.delete(id);
      }
    }
    for (const marker of markers) {
      const existing = known.current.get(marker.id);
      if (existing) {
        existing.marker.setLatLng([marker.lat, marker.lng]);
        if (existing.stale !== Boolean(marker.stale) || existing.label !== marker.label || existing.highlight !== Boolean(marker.highlight)) {
          existing.marker.setIcon(iconFor(marker));
          if (marker.kind === 'courier') glide(existing.marker);
          existing.stale = Boolean(marker.stale);
          existing.label = marker.label;
          existing.highlight = Boolean(marker.highlight);
          existing.marker.setZIndexOffset(marker.kind === 'courier' ? 1000 : marker.highlight ? 2000 : 0);
        }
        existing.marker.options.title = marker.title;
      } else {
        const created = L.marker([marker.lat, marker.lng], {
          icon: iconFor(marker),
          title: marker.title,
          alt: marker.title,
          keyboard: false,
          zIndexOffset: marker.kind === 'courier' ? 1000 : marker.highlight ? 2000 : 0,
        }).addTo(group);
        if (marker.kind === 'courier') glide(created);
        known.current.set(marker.id, { marker: created, kind: marker.kind, stale: Boolean(marker.stale), label: marker.label, highlight: Boolean(marker.highlight) });
      }
    }

    if (path && path.length > 1) {
      const points = path.map((point) => [point.lat, point.lng] as [number, number]);
      const road = pathKind === 'road';
      const style: L.PolylineOptions = road
        ? { className: 'map-route map-route--road', weight: 5, opacity: 0.92, lineCap: 'round', lineJoin: 'round', interactive: false }
        : { className: 'map-route', weight: 4, opacity: 0.85, dashArray: '2 9', lineCap: 'round', interactive: false };
      // Yol çizgisinin altında, haritanın üstünde okunmasını sağlayan açık/koyu kenar çizgisi.
      if (road) {
        if (casing.current) casing.current.setLatLngs(points);
        else casing.current = L.polyline(points, { className: 'map-route-casing', weight: 9, opacity: 0.9, lineCap: 'round', lineJoin: 'round', interactive: false }).addTo(instance);
      } else if (casing.current) {
        casing.current.remove();
        casing.current = null;
      }
      if (line.current && line.current.options.className === style.className) line.current.setLatLngs(points);
      else {
        line.current?.remove();
        line.current = L.polyline(points, style).addTo(instance);
      }
    } else {
      line.current?.remove();
      line.current = null;
      casing.current?.remove();
      casing.current = null;
    }

    // Dönüş yolu: gidişten farklı güzergâh izleyebilir; bu yüzden ayrı, soluk ve kesikli çizilir.
    if (returnPath && returnPath.length > 1) {
      const back = returnPath.map((point) => [point.lat, point.lng] as [number, number]);
      if (backLine.current) backLine.current.setLatLngs(back);
      else backLine.current = L.polyline(back, { className: 'map-route map-route--return', weight: 4, opacity: 0.7, dashArray: '8 8', lineCap: 'round', interactive: false }).addTo(instance);
    } else if (backLine.current) {
      backLine.current.remove();
      backLine.current = null;
    }

    // Çerçeve, işaret kümesi değişince ayarlanır; kullanıcı haritayı elle oynatmadıysa ve bir işaret görünümün
    // dışına çıktıysa da (ör. uzaklaşan kurye) yeniden ayarlanır. Her konum güncellemesinde harita kaymaz.
    const key = markers.filter((marker) => marker.kind !== 'courier').map((marker) => marker.id).join('|') || markers.map((marker) => marker.id).join('|');
    const keyChanged = key !== lastFitKey.current;
    if (keyChanged) userMoved.current = false;
    const outside = markers.some((marker) => !instance.getBounds().contains([marker.lat, marker.lng]));
    if (fit && markers.length > 0 && (keyChanged || (!userMoved.current && outside))) {
      lastFitKey.current = key;
      const bounds = L.latLngBounds(markers.map((marker) => [marker.lat, marker.lng] as [number, number]));
      // Yol çizgisi uç noktalardan taşabilir (dolambaçlı yollar); çizginin tamamı görünsün.
      if (pathKind === 'road') [...(path ?? []), ...(returnPath ?? [])].forEach((point) => bounds.extend([point.lat, point.lng]));
      fitting.current = true;
      if (markers.length === 1) instance.setView(bounds.getCenter(), 14, { animate: false });
      else instance.fitBounds(bounds, { padding: [48, 48], maxZoom: 15, animate: false });
      fitting.current = false;
    }
  }, [markers, path, returnPath, pathKind, fit]);

  return (
    <div className="map-frame" style={{ height }}>
      <div ref={container} className={`live-map${onActivate ? ' live-map--expandable' : ''}`} role="region" aria-label={label} />
      {onActivate ? (
        <button type="button" className="map-expand" onClick={onActivate} aria-label={`Büyüt, ${label}`} title="Büyüt">
          <span dangerouslySetInnerHTML={{ __html: EXPAND_SVG }} />
          <span>Büyüt</span>
        </button>
      ) : null}
    </div>
  );
}

/** Büyük harita penceresi. Yerel <dialog> kullanır: Esc ile kapanır, odak pencerede kalır, arka plan etkisizdir. */
function MapDialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (!element.open) element.showModal();
    // Harita, pencere açılıp boyutu belli olduktan sonra kurulur; aksi halde sığdırma sıfır boyutta yapılır.
    setReady(true);
    return () => element.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="map-dialog"
      aria-label={title}
      onClose={() => {
        // Geliştirme modunda (StrictMode) etkiler iki kez çalışır; pencere yeniden açıldıysa eski kapanış olayı yok sayılır.
        if (!dialog.current?.open) onClose();
      }}
      onClick={(event) => {
        if (event.target === dialog.current) onClose(); // arka plana tıklama
      }}
    >
      <header className="map-dialog__head">
        <div>
          <h2>{title}</h2>
          <p className="muted">Haritayı sürükleyerek kaydırabilir, fare tekerleği veya + / - ile yakınlaştırabilirsiniz.</p>
        </div>
        <button type="button" className="map-dialog__close" onClick={onClose} aria-label="Pencereyi kapat">
          <span dangerouslySetInnerHTML={{ __html: CLOSE_SVG }} />
          <span>Kapat</span>
        </button>
      </header>
      <div className="map-dialog__body">{ready ? children : null}</div>
    </dialog>
  );
}

/**
 * Harita bileşeni. Küçük harita sayfa içinde durur; haritaya tıklanınca ya da "Büyüt" düğmesine basılınca
 * aynı işaretleri ve rotayı gösteren, sürüklenip yakınlaştırılabilen büyük bir pencere açılır. Pencere
 * açıkken gelen konum güncellemeleri ikisine de yansır.
 */
export function LiveMap({ expandable = true, height = 420, ...props }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <MapCanvas {...props} height={height} scrollZoom={false} onActivate={expandable ? () => setOpen(true) : undefined} />
      {open ? (
        <MapDialog title={props.label} onClose={() => setOpen(false)}>
          <MapCanvas {...props} height="100%" scrollZoom />
        </MapDialog>
      ) : null}
    </>
  );
}
