import { Branch, DeliveryTask } from '../domain/entities';
import { LatLng, locateAddress } from '../domain/geo';
import { chargeableWeightOf, Measurements, Parcel, PARCEL_STATUS_LABELS, ParcelStatus, Party } from '../domain/parcel.entity';

export type ParcelAction = 'ACCEPT' | 'DEPART' | 'ARRIVE' | 'ASSIGN' | 'HANDOVER';

export interface MeasurementsView extends Measurements {
  desi: number;
  chargeableWeight: number;
}

export interface ParcelView {
  shipmentId: string;
  trackingNumber: string;
  status: ParcelStatus;
  statusLabel: string;
  originCity: string;
  destinationCity: string;
  sender: Party;
  recipient: Party;
  declared: MeasurementsView;
  measured: MeasurementsView | null;
  /** Sabitlenmiş (ödenmiş) ücret, TL; şubede fark ücreti hesabı için karşılaştırılır. */
  paidAmount: number;
  currentBranchId: string | null;
  currentBranchName: string | null;
  deliveryAttempts: number;
  heldSince: string | null;
  holdDeadline: string | null;
  /** Paket şu an bir kuryeye atanmışsa kurye ve görev durumu; atanmamışsa null. */
  assignment: ParcelAssignment | null;
  /** İşlemi yapan personelin bu pakette şu an yapabileceği işlemler. */
  actions: ParcelAction[];
}

export interface ParcelAssignment {
  courierId: string;
  courierName: string;
  /** ASSIGNED: atandı, dağıtıma çıkılmadı; OUT_FOR_DELIVERY: kurye yolda. */
  taskStatus: 'ASSIGNED' | 'OUT_FOR_DELIVERY';
}

export interface TaskView {
  id: string;
  shipmentId: string;
  trackingNumber: string;
  status: DeliveryTask['status'];
  attemptNumber: number;
  recipient: Pick<Party, 'name' | 'phone' | 'city' | 'district' | 'addressLine'>;
  desi: number;
  assignedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** Optimize edilmiş teslim sırası (1'den başlar); optimizasyon yapılmadıysa null. */
  routeSequence: number | null;
  /** Teslimat adresinin simüle edilmiş koordinatı (harita için). */
  location: LatLng;
}

export interface RouteStopView {
  taskId: string;
  trackingNumber: string;
  status: DeliveryTask['status'];
  sequence: number;
  recipientName: string;
  district: string;
  addressLine: string;
  desi: number;
  lat: number;
  lng: number;
  /** Bir önceki duraktan (ilk durak için şubeden) kuş uçuşu mesafe, km. */
  distanceFromPreviousKm: number;
}

/** Rota Optimizasyonu isteğinin kurye ekranına dönen sonucu. */
export interface RouteView {
  /** false ise Rota servisine ulaşılamadı ve liste atama sırasıyla gösteriliyor. */
  optimized: boolean;
  solver: string | null;
  depot: { name: string; lat: number; lng: number };
  stops: RouteStopView[];
  totalDistanceKm: number;
  returnDistanceKm: number;
  /**
   * Depodan çıkıp son durağa kadar duraklardan geçen yol çizgisi, [enlem, boylam] çiftleri. null ise yol
   * hesaplanamadı ve arayüz durakları düz çizgiyle birleştirir.
   */
  geometry: [number, number][] | null;
  /** Son duraktan depoya dönüş yolu; gidiş yolundan farklı olabilir (tek yönlü sokaklar). */
  returnGeometry: [number, number][] | null;
  /** ROAD ise mesafeler karayoluna göre, STRAIGHT ise kuş uçuşu hesaplanmıştır; null: yol servisine ulaşılamadı. */
  pathSource: 'ROAD' | 'STRAIGHT' | null;
  /** Araç kapasitesine sığmadığı için sıraya alınmayan görevler. */
  unscheduled: { taskId: string; trackingNumber: string; desi: number }[];
  message: string | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const measurementsView = (m: Measurements): MeasurementsView => ({
  ...m,
  desi: Math.round(((m.lengthCm * m.widthCm * m.heightCm) / 3000) * 100) / 100,
  chargeableWeight: chargeableWeightOf(m),
});

/** Personelin bulunduğu şubede bu pakete uygulanabilecek işlemler (arayüz bunlara göre düğme gösterir). */
export function actionsFor(parcel: Parcel, branch: Branch, maxAttempts: number): ParcelAction[] {
  const here = parcel.currentBranchId === branch.id;
  const actions: ParcelAction[] = [];
  switch (parcel.status) {
    case 'CREATED':
      if (branch.type === 'BRANCH') actions.push('ACCEPT');
      break;
    case 'ACCEPTED_AT_BRANCH':
    case 'AT_HUB':
      if (here) actions.push('DEPART');
      break;
    case 'IN_TRANSIT':
      // Varış kaydı yalnızca paketin gittiği yerde görünür; gönderen şubede "ulaştı" düğmesi çıkmaz
      if (parcel.currentBranchId === null && parcel.isHeadedTo(branch)) actions.push('ARRIVE');
      break;
    case 'AT_DESTINATION_BRANCH':
    case 'DELIVERY_FAILED':
      if (here && branch.type === 'BRANCH') {
        if (parcel.deliveryAttempts < maxAttempts) actions.push('ASSIGN');
        actions.push('HANDOVER');
      }
      break;
    case 'RETURNING':
      if (parcel.currentBranchId === null) {
        if (parcel.isHeadedTo(branch)) actions.push('ARRIVE');
      } else if (here) {
        actions.push('DEPART');
        if (branch.type === 'BRANCH' && branch.city === parcel.originCity) actions.push('HANDOVER');
      }
      break;
    default:
      break;
  }
  return actions;
}

export function toParcelView(
  parcel: Parcel,
  currentBranch: Branch | null,
  viewer: Branch,
  config: { maxAttempts: number; holdDays: number },
  assignment: ParcelAssignment | null = null,
): ParcelView {
  const measured =
    parcel.measuredWeightKg !== null
      ? measurementsView({
          weightKg: parcel.measuredWeightKg,
          lengthCm: parcel.measuredLengthCm ?? 0,
          widthCm: parcel.measuredWidthCm ?? 0,
          heightCm: parcel.measuredHeightCm ?? 0,
        })
      : null;
  return {
    shipmentId: parcel.shipmentId,
    trackingNumber: parcel.trackingNumber,
    status: parcel.status,
    statusLabel: PARCEL_STATUS_LABELS[parcel.status],
    originCity: parcel.originCity,
    destinationCity: parcel.destinationCity,
    sender: parcel.sender,
    recipient: parcel.recipient,
    declared: measurementsView({
      weightKg: parcel.declaredWeightKg,
      lengthCm: parcel.declaredLengthCm,
      widthCm: parcel.declaredWidthCm,
      heightCm: parcel.declaredHeightCm,
    }),
    measured,
    paidAmount: parcel.totalKurus / 100,
    currentBranchId: parcel.currentBranchId,
    currentBranchName: currentBranch?.name ?? null,
    deliveryAttempts: parcel.deliveryAttempts,
    heldSince: parcel.heldSince?.toISOString() ?? null,
    holdDeadline: parcel.heldSince ? new Date(parcel.heldSince.getTime() + config.holdDays * DAY_MS).toISOString() : null,
    assignment,
    actions: actionsFor(parcel, viewer, config.maxAttempts),
  };
}

export function toTaskView(task: DeliveryTask, parcel: Parcel): TaskView {
  const { name, phone, city, district, addressLine } = parcel.recipient;
  return {
    id: task.id,
    shipmentId: task.shipmentId,
    trackingNumber: parcel.trackingNumber,
    status: task.status,
    attemptNumber: task.attemptNumber,
    recipient: { name, phone, city, district, addressLine },
    desi: parcel.measuredDesi ?? parcel.declaredDesi,
    assignedAt: task.assignedAt.toISOString(),
    startedAt: task.startedAt?.toISOString() ?? null,
    finishedAt: task.finishedAt?.toISOString() ?? null,
    routeSequence: task.routeSequence,
    location: locateAddress(city, district, addressLine),
  };
}
