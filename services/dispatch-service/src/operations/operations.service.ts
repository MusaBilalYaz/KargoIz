import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { appendToOutbox, AppError, createEvent, EVENTS, EventEnvelope, processOnce } from '@kargo/platform';
import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import { DISPATCH_CONFIG, DispatchConfig } from '../config';
import { DirectoryService } from '../directory/directory.service';
import { distanceKm, LatLng, locateAddress, locateBranch } from '../domain/geo';
import { ROUTE_PLANNER, RoadPath, RoutePlanner, RouteResult } from '../route/route.client';
import { Branch, Courier, DeliveryTask, Movement, MovementType } from '../domain/entities';
import { FAILURE_REASON_LABELS, RELATIONSHIP_LABELS, RETURN_REASON_LABELS, ReturnReason } from '../domain/labels';
import { namesMatch } from '../domain/names';
import { chargeableWeightOf, Parcel, ParcelStatus } from '../domain/parcel.entity';
import type { AcceptanceDto, AssignmentDto, DeliverDto, FailDto, HandoverDto, MovementDto } from './dto';
import { ParcelAssignment, ParcelView, RouteStopView, RouteView, TaskView, toParcelView, toTaskView } from './views';

interface ShipmentCreatedPayload {
  shipmentId: string;
  trackingNumber: string;
  customerId: string;
  sender: Parcel['sender'];
  recipient: Parcel['recipient'];
  originCity: string;
  destinationCity: string;
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  desi: number;
  totalAmount: number;
}

export interface AcceptanceResult {
  parcel: ParcelView;
  additionalChargeRequired: boolean;
}

export interface AssignmentResult {
  assigned: TaskView[];
  skipped: { trackingNumber: string; code: string; message: string }[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
const ACTIVE_TASK_STATUSES: DeliveryTask['status'][] = ['ASSIGNED', 'OUT_FOR_DELIVERY'];

/** Kayıtlı rota sırası olanlar önce (sıraya göre), diğerleri atama sırasıyla. */
function inRouteOrder(tasks: DeliveryTask[]): DeliveryTask[] {
  return [...tasks].sort((a, b) => {
    const left = a.routeSequence ?? Number.MAX_SAFE_INTEGER;
    const right = b.routeSequence ?? Number.MAX_SAFE_INTEGER;
    return left !== right ? left - right : a.assignedAt.getTime() - b.assignedAt.getTime();
  });
}

/**
 * Şube ve Kurye servisinin komutları. Her komut tek veritabanı işleminde: koli satırı kilitlenir,
 * durum değişir, hareket kaydı yazılır ve olay outbox'a eklenir (Transactional Outbox, rapor 5.4).
 */
@Injectable()
export class OperationsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(DISPATCH_CONFIG) private readonly config: DispatchConfig,
    private readonly directory: DirectoryService,
    @Inject(ROUTE_PLANNER) private readonly routePlanner: RoutePlanner,
  ) {}

  // ---------------------------------------------------------------- Kafka girişleri

  /** ShipmentCreated: gönderi şubeye bekleniyor; paket kaydı açılır. */
  async onShipmentCreated(event: EventEnvelope): Promise<void> {
    const p = event.payload as unknown as ShipmentCreatedPayload;
    await processOnce(this.dataSource, event, async (manager) => {
      const repository = manager.getRepository(Parcel);
      if (await repository.existsBy({ shipmentId: p.shipmentId })) return;
      await repository.save(
        repository.create({
          shipmentId: p.shipmentId,
          trackingNumber: p.trackingNumber,
          customerId: p.customerId,
          sender: p.sender,
          recipient: p.recipient,
          originCity: p.originCity,
          destinationCity: p.destinationCity,
          declaredWeightKg: p.weightKg,
          declaredLengthCm: p.lengthCm,
          declaredWidthCm: p.widthCm,
          declaredHeightCm: p.heightCm,
          declaredDesi: p.desi,
          totalKurus: Math.round(p.totalAmount * 100),
          status: 'CREATED',
          deliveryAttempts: 0,
        }),
      );
    });
  }

  /** ShipmentCancelled: şubeye gelmemiş paket iptal edilir; kabul edilmişse (nadir yarış) olay yok sayılır. */
  async onShipmentCancelled(event: EventEnvelope): Promise<void> {
    await processOnce(this.dataSource, event, async (manager) => {
      const parcel = await this.lockById(manager, event.aggregateId);
      if (!parcel) return;
      if (parcel.cancel()) await manager.getRepository(Parcel).save(parcel);
    });
  }

  // ---------------------------------------------------------------- Sorgular

  async listParcels(userId: string, status?: ParcelStatus, scope: 'here' | 'incoming' = 'here'): Promise<ParcelView[]> {
    const branch = await this.directory.requireStaffBranch(this.dataSource.manager, userId);
    const repository = this.dataSource.getRepository(Parcel);
    let parcels: Parcel[];
    if (scope === 'incoming') {
      const transit = await repository.find({
        where: { currentBranchId: IsNull(), status: In(['IN_TRANSIT', 'RETURNING'] as ParcelStatus[]) },
        order: { updatedAt: 'ASC' },
      });
      parcels = transit.filter((parcel) => parcel.isHeadedTo(branch));
    } else {
      parcels = await repository.find({
        where: { currentBranchId: branch.id, ...(status ? { status } : {}) },
        order: { updatedAt: 'ASC' },
      });
    }
    const assignments = await this.assignmentsOf(this.dataSource.manager, parcels);
    return parcels.map((parcel) => toParcelView(parcel, scope === 'here' ? branch : null, branch, this.viewConfig(), assignments.get(parcel.shipmentId) ?? null));
  }

  /** Paketlerin açık (atanmış veya dağıtımda) görevlerini ve kurye adlarını tek sorguda getirir. */
  private async assignmentsOf(manager: EntityManager, parcels: Parcel[]): Promise<Map<string, ParcelAssignment>> {
    const result = new Map<string, ParcelAssignment>();
    if (parcels.length === 0) return result;
    const tasks = await manager.getRepository(DeliveryTask).find({
      where: { shipmentId: In(parcels.map((parcel) => parcel.shipmentId)), status: In(ACTIVE_TASK_STATUSES) },
      order: { assignedAt: 'ASC' },
    });
    if (tasks.length === 0) return result;
    const couriers = await manager.getRepository(Courier).find({ where: { id: In([...new Set(tasks.map((task) => task.courierId))]) } });
    const names = new Map(couriers.map((courier) => [courier.id, courier.fullName]));
    for (const task of tasks) {
      result.set(task.shipmentId, {
        courierId: task.courierId,
        courierName: names.get(task.courierId) ?? 'Kurye',
        taskStatus: task.status as ParcelAssignment['taskStatus'],
      });
    }
    return result;
  }

  async getParcel(userId: string, trackingNumber: string): Promise<ParcelView> {
    const branch = await this.directory.requireStaffBranch(this.dataSource.manager, userId);
    const parcel = await this.dataSource.getRepository(Parcel).findOneBy({ trackingNumber });
    if (!parcel) throw AppError.notFound('PARCEL_NOT_FOUND', 'Bu takip numarasıyla kayıtlı bir paket bulunamadı');
    const current = parcel.currentBranchId ? await this.directory.requireBranch(this.dataSource.manager, parcel.currentBranchId) : null;
    const assignments = await this.assignmentsOf(this.dataSource.manager, [parcel]);
    return toParcelView(parcel, current, branch, this.viewConfig(), assignments.get(parcel.shipmentId) ?? null);
  }

  // ---------------------------------------------------------------- Şube komutları

  /** Şubede kabul: paket tartılıp ölçülür (FR-16). Beyandan büyükse fark ücreti tahsil edilmeden kabul edilmez. */
  async accept(userId: string, dto: AcceptanceDto): Promise<AcceptanceResult> {
    return this.dataSource.transaction(async (manager) => {
      const branch = await this.directory.requireStaffBranch(manager, userId);
      const parcel = await this.lockParcel(manager, dto.trackingNumber);
      if (branch.city !== parcel.originCity) {
        throw AppError.conflict('WRONG_BRANCH', `Bu paket ${parcel.originCity} şehrinde kabul edilmelidir; şubeniz ${branch.city} şehrinde`, {
          expectedCity: parcel.originCity,
        });
      }
      const measured = { weightKg: dto.weightKg, lengthCm: dto.lengthCm, widthCm: dto.widthCm, heightCm: dto.heightCm };
      const declared = {
        weightKg: parcel.declaredWeightKg,
        lengthCm: parcel.declaredLengthCm,
        widthCm: parcel.declaredWidthCm,
        heightCm: parcel.declaredHeightCm,
      };
      const measuredChargeable = chargeableWeightOf(measured);
      const declaredChargeable = chargeableWeightOf(declared);
      const additionalChargeRequired = measuredChargeable > declaredChargeable;
      if (additionalChargeRequired && !dto.additionalChargeCollected) {
        throw AppError.conflict(
          'ADDITIONAL_CHARGE_REQUIRED',
          'Ölçülen ağırlık beyan edilenden yüksek; fark ücreti tahsil edilmeden paket kabul edilemez',
          { declaredChargeable, measuredChargeable },
        );
      }
      parcel.accept(branch, measured);
      await manager.getRepository(Parcel).save(parcel);
      await this.record(manager, parcel, 'ACCEPTED', branch.id, userId, `${branch.name} şubesinde kabul edildi`);
      await appendToOutbox(manager, [
        this.event(EVENTS.ShipmentAcceptedAtBranch, parcel, {
          branchId: branch.id,
          branchName: branch.name,
          city: branch.city,
          note: `${branch.name} şubesinde kabul edildi`,
          declared: { ...declared, chargeableWeight: declaredChargeable },
          measured: { ...measured, chargeableWeight: measuredChargeable },
          additionalChargeCollected: additionalChargeRequired,
        }),
      ]);
      return { parcel: toParcelView(parcel, branch, branch, this.viewConfig()), additionalChargeRequired };
    });
  }

  /** Transfer hareketi: çıkış (DEPART) veya bu şubeye/merkeze varış (ARRIVE) (FR-17, FR-18). */
  async move(userId: string, dto: MovementDto): Promise<ParcelView> {
    return this.dataSource.transaction(async (manager) => {
      const branch = await this.directory.requireStaffBranch(manager, userId);
      const parcel = await this.lockParcel(manager, dto.trackingNumber);
      let eventType: string;
      let note: string;
      let leg: 'FORWARD' | 'RETURN';
      if (dto.type === 'DEPART') {
        leg = parcel.depart(branch.id);
        eventType = EVENTS.ShipmentDepartedToHub;
        note = `${branch.name} konumundan transfere çıktı`;
      } else {
        leg = parcel.arrive(branch);
        eventType = branch.type === 'HUB' ? EVENTS.ShipmentArrivedAtHub : EVENTS.ShipmentArrivedAtDestination;
        note = branch.type === 'HUB' ? `${branch.name} transfer merkezine ulaştı` : `${branch.name} şubesine ulaştı`;
        if (leg === 'RETURN') note += ' (iade yolculuğu)';
      }
      await manager.getRepository(Parcel).save(parcel);
      await this.record(manager, parcel, dto.type === 'DEPART' ? 'DEPARTED' : 'ARRIVED', branch.id, userId, note);
      await appendToOutbox(manager, [
        this.event(eventType, parcel, { branchId: branch.id, branchName: branch.name, city: branch.city, note, leg }),
      ]);
      return toParcelView(parcel, parcel.currentBranchId ? branch : null, branch, this.viewConfig());
    });
  }

  /** Paketleri kuryeye atar. Her paket ayrı değerlendirilir; uygun olmayanlar nedeniyle birlikte döner (FR-19). */
  async assign(userId: string, dto: AssignmentDto): Promise<AssignmentResult> {
    return this.dataSource.transaction(async (manager) => {
      const branch = await this.directory.requireStaffBranch(manager, userId);
      const courier = await manager.getRepository(Courier).findOneBy({ id: dto.courierId });
      if (!courier || !courier.active) throw AppError.notFound('COURIER_NOT_FOUND', 'Kurye bulunamadı');
      if (courier.branchId !== branch.id) {
        throw AppError.conflict('COURIER_OTHER_BRANCH', 'Bu kurye başka bir şubeye bağlı');
      }
      const result: AssignmentResult = { assigned: [], skipped: [] };
      let load = await this.courierLoad(manager, courier.id);
      for (const trackingNumber of [...new Set(dto.trackingNumbers)]) {
        const parcel = await manager.getRepository(Parcel).findOne({ where: { trackingNumber }, lock: { mode: 'pessimistic_write' } });
        if (!parcel) {
          result.skipped.push({ trackingNumber, code: 'PARCEL_NOT_FOUND', message: 'Paket bulunamadı' });
          continue;
        }
        try {
          parcel.assertAssignable(branch.id, this.config.deliveryMaxAttempts);
          const existing = await manager.getRepository(DeliveryTask).findOneBy({ shipmentId: parcel.shipmentId, status: 'ASSIGNED' });
          const desi = parcel.measuredDesi ?? parcel.declaredDesi;
          const releasedDesi = existing && existing.courierId === courier.id ? desi : 0;
          if (load - releasedDesi + desi > courier.capacityDesi) {
            throw AppError.conflict('COURIER_CAPACITY_EXCEEDED', `Kuryenin araç kapasitesi (${courier.capacityDesi} desi) aşılır`, {
              load,
              capacityDesi: courier.capacityDesi,
            });
          }
          if (existing) {
            existing.status = 'CANCELLED';
            existing.finishedAt = new Date();
            await manager.getRepository(DeliveryTask).save(existing);
            if (existing.courierId === courier.id) load -= desi;
          }
          const task = await manager.getRepository(DeliveryTask).save(
            manager.getRepository(DeliveryTask).create({
              id: randomUUID(),
              shipmentId: parcel.shipmentId,
              courierId: courier.id,
              branchId: branch.id,
              status: 'ASSIGNED',
              attemptNumber: parcel.deliveryAttempts + 1,
              assignedAt: new Date(),
            }),
          );
          load += desi;
          await this.record(manager, parcel, 'ASSIGNED', branch.id, userId, `${courier.fullName} kuryesine atandı`);
          result.assigned.push(toTaskView(task, parcel));
        } catch (error) {
          if (!(error instanceof AppError)) throw error;
          result.skipped.push({ trackingNumber, code: error.code, message: error.message });
        }
      }
      return result;
    });
  }

  /** Alıcı (iade ise gönderici) paketi şubeden kimliğini göstererek teslim alır (FR-24, UC-07). */
  async handover(userId: string, dto: HandoverDto): Promise<ParcelView> {
    return this.dataSource.transaction(async (manager) => {
      const branch = await this.directory.requireStaffBranch(manager, userId);
      const parcel = await this.lockParcel(manager, dto.trackingNumber);
      const returning = parcel.status === 'RETURNING';
      const expected = returning ? parcel.sender.name : parcel.recipient.name;
      if (!namesMatch(dto.idName, expected)) {
        throw new AppError(422, 'IDENTITY_MISMATCH', 'Kimlikteki ad soyad paket kaydındaki bilgiyle eşleşmiyor; paket teslim edilemez');
      }
      const to = parcel.handover(branch);
      await manager.getRepository(Parcel).save(parcel);
      await this.cancelOpenTasks(manager, parcel.shipmentId);
      if (to === 'SENDER') {
        const note = `${branch.name} şubesinde göndericiye teslim edildi`;
        await this.record(manager, parcel, 'RETURNED_TO_SENDER', branch.id, userId, note);
        await appendToOutbox(manager, [
          this.event(EVENTS.ShipmentReturnedToSender, parcel, { branchId: branch.id, branchName: branch.name, note, receivedBy: dto.idName }),
        ]);
      } else {
        const note = `${branch.name} şubesinden alıcı teslim aldı`;
        await this.record(manager, parcel, 'DELIVERED', branch.id, userId, note);
        await appendToOutbox(manager, [
          this.event(EVENTS.ShipmentDelivered, parcel, {
            deliveryType: 'BRANCH',
            branchId: branch.id,
            branchName: branch.name,
            note,
            receivedBy: dto.idName,
            relationship: 'SELF',
          }),
        ]);
      }
      return toParcelView(parcel, null, branch, this.viewConfig());
    });
  }

  // ---------------------------------------------------------------- Kurye komutları

  async courierTasks(userId: string): Promise<TaskView[]> {
    const courier = await this.directory.requireCourier(this.dataSource.manager, userId);
    const tasks = await this.dataSource.getRepository(DeliveryTask).find({
      where: { courierId: courier.id, status: In(ACTIVE_TASK_STATUSES) },
      order: { assignedAt: 'ASC' },
    });
    if (tasks.length === 0) return [];
    const parcels = await this.dataSource.getRepository(Parcel).findBy({ shipmentId: In(tasks.map((task) => task.shipmentId)) });
    const byId = new Map(parcels.map((parcel) => [parcel.shipmentId, parcel]));
    return inRouteOrder(tasks).map((task) => toTaskView(task, byId.get(task.shipmentId) as Parcel));
  }

  /**
   * Kuryenin günlük teslim sırasını Rota servisine hesaplatır ve görevlere kaydeder (UC-04, FR-31, FR-32).
   * Servis yanıt vermezse liste mevcut sırayla (önce kayıtlı rota sırası, sonra atama sırası) döner ve
   * dağıtım engellenmez; bu durum yanıtta optimized=false olarak bildirilir.
   */
  async planRoute(userId: string): Promise<RouteView> {
    const courier = await this.directory.requireCourier(this.dataSource.manager, userId);
    const branch = await this.directory.requireBranch(this.dataSource.manager, courier.branchId);
    const depot = locateBranch(branch.city, branch.code);
    const tasks = await this.dataSource.getRepository(DeliveryTask).find({
      where: { courierId: courier.id, status: In(ACTIVE_TASK_STATUSES) },
      order: { assignedAt: 'ASC' },
    });
    const parcels = tasks.length
      ? await this.dataSource.getRepository(Parcel).findBy({ shipmentId: In(tasks.map((task) => task.shipmentId)) })
      : [];
    const parcelOf = new Map(parcels.map((parcel) => [parcel.shipmentId, parcel]));
    const stopOf = (task: DeliveryTask) => {
      const parcel = parcelOf.get(task.shipmentId) as Parcel;
      const { city, district, addressLine } = parcel.recipient;
      return { task, parcel, ...locateAddress(city, district, addressLine), demand: parcel.measuredDesi ?? parcel.declaredDesi };
    };
    const stops = tasks.map(stopOf);
    const base = { depot: { name: branch.name, ...depot } };
    if (stops.length === 0) {
      return { ...base, optimized: true, solver: null, stops: [], totalDistanceKm: 0, returnDistanceKm: 0, geometry: null, returnGeometry: null, pathSource: null, unscheduled: [], message: null };
    }

    let result: RouteResult | null = null;
    try {
      result = await this.routePlanner.optimize({
        depot,
        vehicleCapacity: courier.capacityDesi,
        stops: stops.map(({ task, lat, lng, demand }) => ({ id: task.id, lat, lng, demand })),
      });
    } catch {
      result = null;
    }

    const byTaskId = new Map(stops.map((stop) => [stop.task.id, stop]));
    const orderedIds = result ? result.orderedStopIds : inRouteOrder(tasks).map((task) => task.id);
    const droppedIds = result ? new Set(result.droppedStopIds) : new Set<string>();
    const legKm = new Map(result?.legs.map((leg) => [leg.stopId, leg.distanceKm]) ?? []);

    await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(DeliveryTask);
      if (result) {
        for (const stop of stops) {
          const index = orderedIds.indexOf(stop.task.id);
          await repository.update({ id: stop.task.id }, { routeSequence: index >= 0 ? index + 1 : null });
        }
      }
    });

    // Sıralı noktalar arasındaki gerçek yol: depodan son durağa (gidiş) ve son duraktan depoya (dönüş) ayrı istenir;
    // böylece harita dönüşü farklı çizebilir. Yol servisi yanıt vermezse düz çizgiyle devam edilir.
    const orderedStops = orderedIds.map((taskId) => byTaskId.get(taskId) as (typeof stops)[number] as LatLng);
    const safePath = async (points: LatLng[]): Promise<RoadPath | null> => {
      try {
        return await this.routePlanner.path(points);
      } catch {
        return null;
      }
    };
    const [outbound, back] =
      orderedStops.length > 0
        ? await Promise.all([safePath([depot, ...orderedStops]), safePath([orderedStops[orderedStops.length - 1], depot])])
        : [null, null];
    const byRoad =
      outbound?.source === 'ROAD' && back?.source === 'ROAD' && outbound.legs.length === orderedStops.length && back.legs.length === 1
        ? { legs: [...outbound.legs, ...back.legs] }
        : null;

    let previous = depot;
    let totalKm = 0;
    const views: RouteStopView[] = orderedIds.map((taskId, index) => {
      const stop = byTaskId.get(taskId) as (typeof stops)[number];
      const fromPrevious = byRoad ? byRoad.legs[index].distanceKm : (legKm.get(taskId) ?? Math.round(distanceKm(previous, stop) * 100) / 100);
      totalKm += fromPrevious;
      previous = stop;
      return {
        taskId,
        trackingNumber: stop.parcel.trackingNumber,
        status: stop.task.status,
        sequence: index + 1,
        recipientName: stop.parcel.recipient.name,
        district: stop.parcel.recipient.district,
        addressLine: stop.parcel.recipient.addressLine,
        desi: stop.demand,
        lat: stop.lat,
        lng: stop.lng,
        distanceFromPreviousKm: fromPrevious,
      };
    });
    const returnKm = byRoad ? byRoad.legs[byRoad.legs.length - 1].distanceKm : result ? result.returnDistanceKm : Math.round(distanceKm(previous, depot) * 100) / 100;
    const unscheduled = [...droppedIds].map((taskId) => {
      const stop = byTaskId.get(taskId) as (typeof stops)[number];
      return { taskId, trackingNumber: stop.parcel.trackingNumber, desi: stop.demand };
    });
    return {
      ...base,
      optimized: result !== null,
      solver: result?.solver ?? null,
      stops: views,
      totalDistanceKm: byRoad ? Math.round((totalKm + returnKm) * 100) / 100 : result ? result.totalDistanceKm : Math.round((totalKm + returnKm) * 100) / 100,
      returnDistanceKm: returnKm,
      geometry: outbound ? outbound.geometry : null,
      returnGeometry: back ? back.geometry : null,
      pathSource: outbound ? (byRoad ? 'ROAD' : 'STRAIGHT') : null,
      unscheduled,
      message: result
        ? unscheduled.length > 0
          ? 'Bazı paketler araç kapasitesine sığmadığı için sıraya alınmadı'
          : null
        : 'Rota hesaplanamadı; liste atama sırasıyla gösteriliyor. Dağıtıma yine de çıkabilirsiniz',
    };
  }

  /** Atanan tüm paketler için dağıtıma çıkış (FR-20). */
  async startDelivery(userId: string): Promise<TaskView[]> {
    // Çıkıştan önce rota hesaplanır: yeni paketler de durak numarası alır ve olaylar güncel sırayla yayımlanır.
    // Rota servisi yanıt vermese de dağıtım engellenmez (planRoute hatayı kendisi karşılar; kuryeye ait olmayan
    // kullanıcı gibi hatalar aşağıdaki işlemde zaten aynı şekilde döner).
    await this.planRoute(userId).catch(() => undefined);
    return this.dataSource.transaction(async (manager) => {
      const courier = await this.directory.requireCourier(manager, userId);
      const branch = await this.directory.requireBranch(manager, courier.branchId);
      const tasks = await manager.getRepository(DeliveryTask).find({
        where: { courierId: courier.id, status: 'ASSIGNED' },
        order: { assignedAt: 'ASC' },
      });
      if (tasks.length === 0) throw AppError.conflict('NO_ASSIGNED_TASKS', 'Dağıtıma çıkılacak atanmış paket yok');
      const started: TaskView[] = [];
      const now = new Date();
      for (const task of tasks) {
        const parcel = await manager.getRepository(Parcel).findOne({ where: { shipmentId: task.shipmentId }, lock: { mode: 'pessimistic_write' } });
        if (!parcel) continue;
        parcel.startDelivery();
        task.status = 'OUT_FOR_DELIVERY';
        task.startedAt = now;
        await manager.getRepository(Parcel).save(parcel);
        await manager.getRepository(DeliveryTask).save(task);
        const note = `${courier.fullName} kuryesiyle dağıtıma çıktı`;
        await this.record(manager, parcel, 'OUT_FOR_DELIVERY', branch.id, userId, note);
        await appendToOutbox(manager, [
          this.event(EVENTS.ShipmentOutForDelivery, parcel, {
            customerId: parcel.customerId,
            destination: locateAddress(parcel.recipient.city, parcel.recipient.district, parcel.recipient.addressLine),
            depot: locateBranch(branch.city, branch.code),
            routeSequence: task.routeSequence,
            courierId: courier.id,
            courierName: courier.fullName,
            branchId: branch.id,
            branchName: branch.name,
            attemptNumber: task.attemptNumber,
            note,
          }),
        ]);
        started.push(toTaskView(task, parcel));
      }
      return started;
    });
  }

  // Adreste teslim: görev, paket, hareket kaydı ve olay aynı işlemde yazılır.
  // Teslim alanın adı ve yakınlığı da kayıt altına alınır.
  async deliver(userId: string, taskId: string, dto: DeliverDto): Promise<TaskView> {
    return this.dataSource.transaction(async (manager) => {
      const { courier, task, parcel } = await this.lockOwnTask(manager, userId, taskId);
      parcel.deliver();
      task.status = 'DELIVERED';
      task.finishedAt = new Date();
      task.receivedBy = dto.receivedBy;
      task.relationship = dto.relationship;
      await manager.getRepository(Parcel).save(parcel);
      await manager.getRepository(DeliveryTask).save(task);
      const note = `Adreste teslim edildi (${RELATIONSHIP_LABELS[dto.relationship]})`;
      await this.record(manager, parcel, 'DELIVERED', null, userId, note);
      await appendToOutbox(manager, [
        this.event(EVENTS.ShipmentDelivered, parcel, {
          deliveryType: 'ADDRESS',
          courierId: courier.id,
          courierName: courier.fullName,
          receivedBy: dto.receivedBy,
          relationship: dto.relationship,
          note,
        }),
      ]);
      return toTaskView(task, parcel);
    });
  }

  /** Teslim edilemedi: paket şubeye döner; hak bittiyse veya alıcı reddettiyse iade başlar (FR-21, FR-22). */
  async fail(userId: string, taskId: string, dto: FailDto): Promise<TaskView> {
    return this.dataSource.transaction(async (manager) => {
      const { courier, task, parcel } = await this.lockOwnTask(manager, userId, taskId);
      const now = new Date();
      const returnReason = parcel.failDelivery(task.branchId, dto.reason, this.config.deliveryMaxAttempts, now);
      task.status = 'FAILED';
      task.finishedAt = now;
      task.failureReason = dto.reason;
      await manager.getRepository(DeliveryTask).save(task);
      const branch = await this.directory.requireBranch(manager, task.branchId);
      const attemptsLeft = Math.max(this.config.deliveryMaxAttempts - parcel.deliveryAttempts, 0);
      const note = `Teslim edilemedi: ${FAILURE_REASON_LABELS[dto.reason]}`;
      await this.record(manager, parcel, 'DELIVERY_FAILED', branch.id, userId, note);
      const events = [
        this.event(EVENTS.DeliveryFailed, parcel, {
          reason: dto.reason,
          reasonLabel: FAILURE_REASON_LABELS[dto.reason],
          courierId: courier.id,
          courierName: courier.fullName,
          branchId: branch.id,
          branchName: branch.name,
          attemptNumber: parcel.deliveryAttempts,
          attemptsLeft,
          note,
        }),
      ];
      if (returnReason) events.push(this.returnEvent(parcel, branch, returnReason, userId, parcel.deliveryAttempts));
      if (returnReason) {
        parcel.initiateReturn();
        await this.record(manager, parcel, 'RETURN_INITIATED', branch.id, userId, RETURN_REASON_LABELS[returnReason]);
      }
      await manager.getRepository(Parcel).save(parcel);
      await appendToOutbox(manager, events);
      return toTaskView(task, parcel);
    });
  }

  // ---------------------------------------------------------------- Zamanlayıcı

  /**
   * Şubede bekleme süresi (3 gün) dolan paketlerin iadesini başlatır (FR-22). Satırlar SKIP LOCKED ile
   * kilitlenir; servis birden fazla kopyayla çalışsa da aynı paket iki kez işlenmez.
   */
  async returnExpiredHolds(now: Date = new Date()): Promise<number> {
    const threshold = new Date(now.getTime() - this.config.branchHoldDays * DAY_MS);
    return this.dataSource.transaction(async (manager) => {
      const query = manager
        .getRepository(Parcel)
        .createQueryBuilder('p')
        .where('p.status = :status', { status: 'DELIVERY_FAILED' })
        .andWhere('p.heldSince < :threshold', { threshold })
        .orderBy('p.heldSince', 'ASC')
        .limit(100)
        .setLock('pessimistic_write');
      if (this.config.skipLockedRows) query.setOnLocked('skip_locked');
      const expired = await query.getMany();
      for (const parcel of expired) {
        const branch = await this.directory.requireBranch(manager, parcel.currentBranchId as string);
        parcel.initiateReturn();
        await manager.getRepository(Parcel).save(parcel);
        await this.cancelOpenTasks(manager, parcel.shipmentId);
        await this.record(manager, parcel, 'RETURN_INITIATED', branch.id, null, RETURN_REASON_LABELS.HOLD_EXPIRED);
        await appendToOutbox(manager, [this.returnEvent(parcel, branch, 'HOLD_EXPIRED', null, parcel.deliveryAttempts)]);
      }
      return expired.length;
    });
  }

  // ---------------------------------------------------------------- Yardımcılar

  private returnEvent(parcel: Parcel, branch: Branch, reason: ReturnReason, actor: string | null, attempts: number): EventEnvelope {
    return this.event(EVENTS.ShipmentReturnInitiated, parcel, {
      reason,
      reasonLabel: RETURN_REASON_LABELS[reason],
      branchId: branch.id,
      branchName: branch.name,
      deliveryAttempts: attempts,
      initiatedBy: actor ? 'USER' : 'SYSTEM',
      note: RETURN_REASON_LABELS[reason],
    });
  }

  private event(eventType: string, parcel: Parcel, extra: Record<string, unknown>): EventEnvelope {
    return createEvent(eventType, parcel.shipmentId, {
      shipmentId: parcel.shipmentId,
      trackingNumber: parcel.trackingNumber,
      originCity: parcel.originCity,
      destinationCity: parcel.destinationCity,
      ...extra,
    });
  }

  private async record(
    manager: EntityManager,
    parcel: Parcel,
    type: MovementType,
    branchId: string | null,
    actorUserId: string | null,
    note: string,
  ): Promise<void> {
    await manager
      .getRepository(Movement)
      .save(manager.getRepository(Movement).create({ id: randomUUID(), shipmentId: parcel.shipmentId, type, branchId, actorUserId, note }));
  }

  private async cancelOpenTasks(manager: EntityManager, shipmentId: string): Promise<void> {
    await manager
      .getRepository(DeliveryTask)
      .update({ shipmentId, status: 'ASSIGNED' }, { status: 'CANCELLED', finishedAt: new Date() });
  }

  private async courierLoad(manager: EntityManager, courierId: string): Promise<number> {
    const tasks = await manager.getRepository(DeliveryTask).findBy({ courierId, status: In(ACTIVE_TASK_STATUSES) });
    if (tasks.length === 0) return 0;
    const parcels = await manager.getRepository(Parcel).findBy({ shipmentId: In(tasks.map((task) => task.shipmentId)) });
    return parcels.reduce((sum, parcel) => sum + (parcel.measuredDesi ?? parcel.declaredDesi), 0);
  }

  private async lockOwnTask(
    manager: EntityManager,
    userId: string,
    taskId: string,
  ): Promise<{ courier: Courier; task: DeliveryTask; parcel: Parcel }> {
    const courier = await this.directory.requireCourier(manager, userId);
    const task = await manager.getRepository(DeliveryTask).findOne({ where: { id: taskId }, lock: { mode: 'pessimistic_write' } });
    // Başkasının görevi için de aynı yanıt: görevin varlığı sızdırılmaz.
    if (!task || task.courierId !== courier.id) throw AppError.notFound('TASK_NOT_FOUND', 'Görev bulunamadı');
    if (task.status !== 'OUT_FOR_DELIVERY') {
      throw AppError.conflict('INVALID_TASK_STATE', 'Bu görev için sonuç girilemez; paket dağıtımda değil');
    }
    const parcel = await this.lockById(manager, task.shipmentId);
    if (!parcel) throw AppError.notFound('PARCEL_NOT_FOUND', 'Paket bulunamadı');
    return { courier, task, parcel };
  }

  private lockById(manager: EntityManager, shipmentId: string): Promise<Parcel | null> {
    return manager.getRepository(Parcel).findOne({ where: { shipmentId }, lock: { mode: 'pessimistic_write' } });
  }

  private async lockParcel(manager: EntityManager, trackingNumber: string): Promise<Parcel> {
    const parcel = await manager.getRepository(Parcel).findOne({ where: { trackingNumber }, lock: { mode: 'pessimistic_write' } });
    if (!parcel) throw AppError.notFound('PARCEL_NOT_FOUND', 'Bu takip numarasıyla kayıtlı bir paket bulunamadı');
    return parcel;
  }

  /** Yoldaki paketin bu konuma gelmesi bekleniyor mu? Merkezlere tüm ileri yönlü transferler, şubelere varış/iade şehri eşleşenler. */
  private viewConfig(): { maxAttempts: number; holdDays: number } {
    return { maxAttempts: this.config.deliveryMaxAttempts, holdDays: this.config.branchHoldDays };
  }
}
