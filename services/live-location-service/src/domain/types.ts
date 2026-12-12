export interface LatLng {
  lat: number;
  lng: number;
}

export type LinkStatus = 'ACTIVE' | 'DELIVERED' | 'FAILED' | 'RETURNING';

/** Alıcıya SMS ile gönderilen süreli takip bağlantısının kaydı (Redis: track-link:{token}). */
export interface LinkRecord {
  token: string;
  shipmentId: string;
  trackingNumber: string;
  customerId: string | null;
  courierId: string;
  courierName: string;
  attempt: number;
  destination: LatLng | null;
  status: LinkStatus;
  createdAt: string;
  expiresAt: string;
  closedAt: string | null;
}

export interface CourierLocation extends LatLng {
  speedKmh: number | null;
  /** Konumun kurye cihazında ölçüldüğü an. */
  at: string;
}

/** Kuryenin yoldaki duraklarından biri. */
export interface ActiveStop {
  shipmentId: string;
  trackingNumber: string;
  destination: LatLng | null;
  /** Rota sırası; rota hesaplanamadıysa null. */
  sequence: number | null;
}

export interface CourierMeta {
  name: string;
  branchName: string | null;
}

/** Redis yayın kanalına (pub/sub) yazılan iletiler; her servis kopyası kendi WebSocket istemcilerine dağıtır. */
export type LiveMessage =
  | { kind: 'location'; courierId: string; location: CourierLocation }
  | { kind: 'link-closed'; shipmentId: string; token: string; courierId: string; status: LinkStatus };

export interface LocationView {
  lat: number;
  lng: number;
  speedKmh: number | null;
  at: string;
}

/** Alıcının ve göndericinin gördüğü canlı izleme görünümü. */
export interface LiveView {
  trackingNumber: string;
  status: LinkStatus;
  /** "Kemal Y." biçiminde kısaltılmış kurye adı. */
  courierName: string;
  destination: LatLng | null;
  location: LocationView | null;
  /** Son konum eski ise true; arayüz "son görülme" gösterir. */
  stale: boolean;
  lastSeenAt: string | null;
  expiresAt: string;
  closedAt: string | null;
}

export interface CourierOverview {
  courierId: string;
  courierName: string;
  branchName: string | null;
  location: LocationView | null;
  stale: boolean;
  lastSeenAt: string | null;
  stops: ActiveStop[];
}
