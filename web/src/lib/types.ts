export type Role = 'customer' | 'staff' | 'courier' | 'admin';

export interface User {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  role: Role;
}

export interface AuthResult {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: User;
}

export interface Province {
  name: string;
  region: string;
}

export interface Quote {
  quoteId: string;
  originCity: string;
  destinationCity: string;
  zone: 'SEHIR_ICI' | 'BOLGE_ICI' | 'BOLGELER_ARASI';
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  desi: number;
  chargeableWeight: number;
  netAmount: number;
  vatAmount: number;
  totalAmount: number;
  expiresAt: string;
  expired: boolean;
}

export interface Party {
  name: string;
  phone: string;
  email?: string;
  city: string;
  district: string;
  addressLine: string;
}

export type ShipmentStatus =
  | 'PENDING_PAYMENT'
  | 'CREATED'
  | 'ACCEPTED_AT_BRANCH'
  | 'IN_TRANSIT'
  | 'AT_HUB'
  | 'AT_DESTINATION_BRANCH'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'DELIVERY_FAILED'
  | 'RETURNING'
  | 'RETURNED_TO_SENDER'
  | 'CANCELLED';

export interface Shipment {
  id: string;
  trackingNumber: string | null;
  status: ShipmentStatus;
  statusLabel: string;
  sender: Party;
  recipient: Party;
  originCity: string;
  destinationCity: string;
  parcel: { weightKg: number; lengthCm: number; widthCm: number; heightCm: number; desi: number };
  price: { net: number; vat: number; total: number };
  paymentDeadline: string;
  paymentAttemptsUsed: number;
  dropOffDeadline: string | null;
  cancelReason: string | null;
  history: { status: ShipmentStatus; label: string; at: string; note?: string }[];
  createdAt: string;
}

export interface Payment {
  shipmentId: string;
  status: 'PENDING' | 'PROCESSING' | 'PAID' | 'FAILED' | 'CANCELLED' | 'REFUNDED';
  amount: number;
  attemptsUsed: number;
  attemptsLeft: number;
  deadline: string;
  cardLast4: string | null;
}

// ---------------------------------------------------------------- Şube ve Kurye servisi

export interface Branch {
  id: string;
  code: string;
  name: string;
  type: 'BRANCH' | 'HUB';
  city: string;
  address: string;
  active: boolean;
}

export interface StaffMember {
  userId: string;
  fullName: string;
  branchId: string;
}

export interface Courier extends StaffMember {
  id: string;
  capacityDesi: number;
  active: boolean;
}

export interface MeView {
  role: 'staff' | 'courier';
  fullName: string;
  branch: Branch;
  courierId?: string;
  capacityDesi?: number;
}

export type ParcelAction = 'ACCEPT' | 'DEPART' | 'ARRIVE' | 'ASSIGN' | 'HANDOVER';

export interface Measurements {
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  desi: number;
  chargeableWeight: number;
}

export interface ParcelView {
  shipmentId: string;
  trackingNumber: string;
  status: ShipmentStatus;
  statusLabel: string;
  originCity: string;
  destinationCity: string;
  sender: Party;
  recipient: Party;
  declared: Measurements;
  measured: Measurements | null;
  paidAmount: number;
  currentBranchId: string | null;
  currentBranchName: string | null;
  deliveryAttempts: number;
  heldSince: string | null;
  holdDeadline: string | null;
  /** Paket şu an bir kuryeye atanmışsa kurye ve görev durumu. */
  assignment: ParcelAssignment | null;
  actions: ParcelAction[];
}

export interface ParcelAssignment {
  courierId: string;
  courierName: string;
  taskStatus: 'ASSIGNED' | 'OUT_FOR_DELIVERY';
}

export interface TaskView {
  id: string;
  shipmentId: string;
  trackingNumber: string;
  status: 'ASSIGNED' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'FAILED' | 'CANCELLED';
  attemptNumber: number;
  recipient: Pick<Party, 'name' | 'phone' | 'city' | 'district' | 'addressLine'>;
  desi: number;
  assignedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** Rota sırası (1'den başlar); rota henüz hesaplanmadıysa null. */
  routeSequence: number | null;
  /** Teslimat adresinin harita konumu. */
  location: LatLng;
}

export interface AssignmentResult {
  assigned: TaskView[];
  skipped: { trackingNumber: string; code: string; message: string }[];
}

export interface AcceptanceResult {
  parcel: ParcelView;
  additionalChargeRequired: boolean;
}

// ---------------------------------------------------------------- Takip servisi (herkese açık)

export interface TrackingView {
  trackingNumber: string;
  status: Exclude<ShipmentStatus, 'PENDING_PAYMENT'>;
  statusLabel: string;
  originCity: string;
  destinationCity: string;
  senderMasked?: string;
  recipientMasked?: string;
  updatedAt: string;
  events: { occurredAt: string; title: string; description?: string; location?: string }[];
}

// ---------------------------------------------------------------- Rota (Şube ve Kurye servisi)

export interface RouteStop {
  taskId: string;
  trackingNumber: string;
  status: TaskView['status'];
  sequence: number;
  recipientName: string;
  district: string;
  addressLine: string;
  desi: number;
  lat: number;
  lng: number;
  distanceFromPreviousKm: number;
}

export interface RouteView {
  /** false ise Rota servisine ulaşılamadı; liste atama sırasıyla gösterilir. */
  optimized: boolean;
  solver: string | null;
  depot: { name: string; lat: number; lng: number };
  stops: RouteStop[];
  totalDistanceKm: number;
  returnDistanceKm: number;
  /** Depodan çıkıp son durağa kadar duraklardan geçen yol, [enlem, boylam] çiftleri. null: hesaplanamadı. */
  geometry: [number, number][] | null;
  /** Son duraktan depoya dönüş yolu (gidişten farklı olabilir). */
  returnGeometry: [number, number][] | null;
  /** ROAD: karayolu; STRAIGHT: kuş uçuşu; null: yol çizgisi alınamadı. */
  pathSource: 'ROAD' | 'STRAIGHT' | null;
  unscheduled: { taskId: string; trackingNumber: string; desi: number }[];
  message: string | null;
}

// ---------------------------------------------------------------- Canlı Konum servisi

export interface LatLng {
  lat: number;
  lng: number;
}

export type LinkStatus = 'ACTIVE' | 'DELIVERED' | 'FAILED' | 'RETURNING';

export interface LiveLocation extends LatLng {
  speedKmh: number | null;
  at: string;
}

export interface LiveView {
  trackingNumber: string;
  status: LinkStatus;
  courierName: string;
  destination: LatLng | null;
  location: LiveLocation | null;
  stale: boolean;
  lastSeenAt: string | null;
  expiresAt: string;
  closedAt: string | null;
}

export interface LiveStop {
  shipmentId: string;
  trackingNumber: string;
  destination: LatLng | null;
  sequence: number | null;
}

export interface CourierOverview {
  courierId: string;
  courierName: string;
  branchName: string | null;
  location: LiveLocation | null;
  stale: boolean;
  lastSeenAt: string | null;
  stops: LiveStop[];
}

// ---------------------------------------------------------------- Bildirim servisi

export interface NotificationRecord {
  id: string;
  kind: string;
  channel: 'EMAIL' | 'SMS';
  audience: 'USER' | 'SENDER' | 'RECIPIENT';
  status: 'PENDING' | 'SENT' | 'FAILED';
  recipient: string | null;
  subject: string | null;
  body: string | null;
  trackingNumber: string | null;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
}

export interface NotificationPage {
  items: NotificationRecord[];
  total: number;
  page: number;
  pageSize: number;
}

/** Yönetici istatistik uçlarının yanıtları (Gönderi, Fiyat ve Ödeme, Bildirim servisleri). Tutarlar kuruştur. */
export interface ShipmentStats {
  generatedAt: string;
  total: number;
  active: number;
  deliveredShare: number | null;
  byStatus: { status: ShipmentStatus; label: string; count: number }[];
  cancelReasons: { reason: string; label: string; count: number }[];
  topRoutes: { originCity: string; destinationCity: string; count: number }[];
  perDay: { date: string; created: number }[];
}

export interface PaymentStats {
  generatedAt: string;
  collectedKurus: number;
  refundedKurus: number;
  netKurus: number;
  additionalChargeKurus: number;
  additionalChargeCount: number;
  byStatus: { status: 'PENDING' | 'PROCESSING' | 'PAID' | 'FAILED' | 'CANCELLED' | 'REFUNDED'; count: number; amountKurus: number }[];
  attempts: { status: 'SUCCEEDED' | 'DECLINED' | 'UNKNOWN' | 'PENDING'; count: number }[];
  attemptSuccessRate: number | null;
  declineReasons: { code: string; count: number }[];
  perDay: { date: string; collectedKurus: number; refundedKurus: number; payments: number }[];
}

export interface NotificationStats {
  generatedAt: string;
  total: number;
  byChannel: { channel: 'EMAIL' | 'SMS'; sent: number; pending: number; failed: number }[];
  successRate: number | null;
  averageDeliverySeconds: number | null;
  byKind: { kind: string; count: number }[];
  perDay: { date: string; sent: number; failed: number }[];
}
