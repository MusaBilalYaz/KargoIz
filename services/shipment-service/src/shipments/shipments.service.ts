import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { appendToOutbox, AppError, createEvent, EventEnvelope, EVENTS, processOnce } from '@kargo/platform';
import { DataSource, EntityManager, In, LessThan } from 'typeorm';
import { BILLING_CLIENT, BillingClient } from '../billing/billing.client';
import { SHIPMENT_CONFIG, ShipmentConfig } from '../config';
import { Party, Shipment } from '../domain/shipment.entity';
import {
  CANCEL_REASON_LABELS,
  CANCELLABLE,
  CancelReason,
  canTransition,
  DISPATCH_EVENT_STATUS,
  ShipmentStatus,
  STATUS_LABELS,
} from '../domain/shipment-status';
import type { CreateShipmentDto } from './dto';

const toKurus = (lira: number): number => Math.round(lira * 100);
const DAY_MS = 24 * 60 * 60 * 1000;

export interface ShipmentView {
  id: string;
  trackingNumber: string | null;
  status: ShipmentStatus;
  statusLabel: string;
  sender: Party;
  recipient: Party;
  originCity: string;
  destinationCity: string;
  parcel: { weightKg: number; lengthCm: number; widthCm: number; heightCm: number; desi: number };
  price: { net: number; vat: number; total: number; currency: 'TRY' };
  paymentDeadline: string;
  paymentAttemptsUsed: number;
  dropOffDeadline: string | null;
  cancelReason: string | null;
  history: { status: ShipmentStatus; label: string; at: string; note?: string }[];
  createdAt: string;
}

// Takip numarası ödeme alınana kadar gösterilmez. Tutarlar veritabanında kuruş olarak tutulur,
// istemciye lira olarak döner.
export function toShipmentView(shipment: Shipment): ShipmentView {
  return {
    id: shipment.id,
    trackingNumber: shipment.isPaid ? shipment.trackingNumber : null,
    status: shipment.status,
    statusLabel: STATUS_LABELS[shipment.status],
    sender: shipment.sender,
    recipient: shipment.recipient,
    originCity: shipment.originCity,
    destinationCity: shipment.destinationCity,
    parcel: {
      weightKg: shipment.weightKg,
      lengthCm: shipment.lengthCm,
      widthCm: shipment.widthCm,
      heightCm: shipment.heightCm,
      desi: shipment.desi,
    },
    price: { net: shipment.netKurus / 100, vat: shipment.vatKurus / 100, total: shipment.totalKurus / 100, currency: 'TRY' },
    paymentDeadline: shipment.paymentDeadline.toISOString(),
    paymentAttemptsUsed: shipment.paymentAttemptsUsed,
    dropOffDeadline: shipment.dropOffDeadline?.toISOString() ?? null,
    cancelReason: shipment.cancelReason ? CANCEL_REASON_LABELS[shipment.cancelReason] : null,
    history: shipment.statusHistory.map((change) => ({ ...change, label: STATUS_LABELS[change.status] })),
    createdAt: shipment.createdAt.toISOString(),
  };
}

/** PaymentFailed olayının bu servisin kullandığı alanları. */
interface PaymentFailedPayload {
  shipmentId: string;
  attemptsUsed: number;
  attemptsLeft: number;
  reasonMessage?: string;
}

/** Şube ve Kurye olaylarındaki ortak açıklama alanları. */
interface DispatchPayload {
  shipmentId: string;
  branchName?: string;
  note?: string;
}

@Injectable()
export class ShipmentsService {
  private readonly logger = new Logger(ShipmentsService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(BILLING_CLIENT) private readonly billing: BillingClient,
    @Inject(SHIPMENT_CONFIG) private readonly config: ShipmentConfig,
  ) {}

  /**
   * Gönderi oluşturma (FR-05, UC-01): teklif doğrulanır, tutar sabitlenir, gönderi
   * "Ödeme Bekliyor" durumunda açılır ve ShipmentRequested ile ödeme sagası başlar.
   */
  async create(customerId: string, dto: CreateShipmentDto): Promise<ShipmentView> {
    const quote = await this.billing.getQuote(dto.quoteId);
    if (quote.expired) {
      throw AppError.conflict('QUOTE_EXPIRED', 'Ücret teklifinin süresi doldu; lütfen yeniden hesaplayın');
    }
    if (dto.sender.city !== quote.originCity || dto.recipient.city !== quote.destinationCity) {
      throw AppError.badRequest('CITY_MISMATCH', 'Gönderici ve alıcı illeri ücret teklifindeki illerle aynı olmalı');
    }

    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(Shipment);
      if (await repository.existsBy({ quoteId: quote.quoteId })) {
        throw AppError.conflict('QUOTE_ALREADY_USED', 'Bu ücret teklifiyle zaten bir gönderi oluşturulmuş');
      }
      const now = new Date();
      const shipment = repository.create({
        id: randomUUID(),
        trackingNumber: Shipment.newTrackingNumber(),
        customerId,
        status: 'PENDING_PAYMENT',
        sender: dto.sender,
        recipient: dto.recipient,
        originCity: quote.originCity,
        destinationCity: quote.destinationCity,
        weightKg: quote.weightKg,
        lengthCm: quote.lengthCm,
        widthCm: quote.widthCm,
        heightCm: quote.heightCm,
        desi: quote.desi,
        quoteId: quote.quoteId,
        netKurus: toKurus(quote.netAmount),
        vatKurus: toKurus(quote.vatAmount),
        totalKurus: toKurus(quote.totalAmount),
        paymentAttemptsUsed: 0,
        paymentDeadline: new Date(now.getTime() + this.config.paymentTimeoutMinutes * 60_000),
        dropOffDeadline: null,
        cancelReason: null,
        statusHistory: [{ status: 'PENDING_PAYMENT', at: now.toISOString() }],
      });
      await repository.insert(shipment);
      await appendToOutbox(manager, [
        createEvent(EVENTS.ShipmentRequested, shipment.id, {
          shipmentId: shipment.id,
          customerId,
          quoteId: shipment.quoteId,
          amountKurus: shipment.totalKurus,
          paymentDeadline: shipment.paymentDeadline.toISOString(),
        }),
      ]);
      return toShipmentView(shipment);
    });
  }

  async list(customerId: string, status?: ShipmentStatus): Promise<ShipmentView[]> {
    const shipments = await this.dataSource.getRepository(Shipment).find({
      where: { customerId, ...(status ? { status } : {}) },
      order: { createdAt: 'DESC' },
      take: 100,
    });
    return shipments.map(toShipmentView);
  }

  async get(customerId: string, id: string): Promise<ShipmentView> {
    return toShipmentView(await this.findOwned(this.dataSource.manager, customerId, id));
  }

  /** Müşteri iptali (FR-07, UC-08): yalnızca paket şubeye teslim edilmeden önce. */
  async cancelByCustomer(customerId: string, id: string): Promise<ShipmentView> {
    return this.dataSource.transaction(async (manager) => {
      const shipment = await this.findOwned(manager, customerId, id, true);
      if (!CANCELLABLE.includes(shipment.status)) {
        throw AppError.conflict(
          'CANNOT_CANCEL',
          'Paket şubede kabul edildikten sonra gönderi iptal edilemez',
          { status: shipment.status },
        );
      }
      await this.cancel(manager, shipment, 'CUSTOMER_REQUEST');
      return toShipmentView(shipment);
    });
  }

  /** PaymentCompleted: gönderi oluşur, takip numarası paylaşılır, 7 günlük şubeye teslim süresi başlar. */
  async onPaymentCompleted(event: EventEnvelope): Promise<void> {
    await processOnce(this.dataSource, event, async (manager) => {
      const shipment = await this.lockForUpdate(manager, event.aggregateId);
      if (!shipment || shipment.status !== 'PENDING_PAYMENT') {
        // İptalden sonra gelen ödeme: iadeyi Fiyat ve Ödeme servisi kendi iptal işleyicisinde yapar.
        return;
      }
      shipment.transitionTo('CREATED', 'Ödeme alındı');
      shipment.dropOffDeadline = new Date(Date.now() + this.config.dropOffTimeoutDays * DAY_MS);
      await manager.getRepository(Shipment).save(shipment);
      await appendToOutbox(manager, [
        createEvent(EVENTS.ShipmentCreated, shipment.id, {
          shipmentId: shipment.id,
          trackingNumber: shipment.trackingNumber,
          customerId: shipment.customerId,
          sender: shipment.sender,
          recipient: shipment.recipient,
          originCity: shipment.originCity,
          destinationCity: shipment.destinationCity,
          weightKg: shipment.weightKg,
          lengthCm: shipment.lengthCm,
          widthCm: shipment.widthCm,
          heightCm: shipment.heightCm,
          desi: shipment.desi,
          totalAmount: shipment.totalKurus / 100,
          dropOffDeadline: shipment.dropOffDeadline.toISOString(),
        }),
      ]);
    });
  }

  /** PaymentFailed: gönderi beklemede kalır; deneme hakkı bittiyse iptal edilir (FR-12). */
  async onPaymentFailed(event: EventEnvelope): Promise<void> {
    const payload = event.payload as unknown as PaymentFailedPayload;
    await processOnce(this.dataSource, event, async (manager) => {
      const shipment = await this.lockForUpdate(manager, event.aggregateId);
      if (!shipment || shipment.status !== 'PENDING_PAYMENT') return;
      shipment.paymentAttemptsUsed = payload.attemptsUsed;
      if (payload.attemptsLeft <= 0) {
        await this.cancel(manager, shipment, 'PAYMENT_ATTEMPTS_EXHAUSTED');
      } else {
        await manager.getRepository(Shipment).save(shipment);
      }
    });
  }

  /** Şube ve Kurye olayları: fiziksel hareketler gönderi durumuna yansıtılır. */
  async onDispatchEvent(event: EventEnvelope): Promise<void> {
    const target = DISPATCH_EVENT_STATUS[event.eventType];
    if (!target) return;
    const payload = event.payload as unknown as DispatchPayload;
    await processOnce(this.dataSource, event, async (manager) => {
      const shipment = await this.lockForUpdate(manager, event.aggregateId);
      if (!shipment) return;
      if (!canTransition(shipment.status, target)) {
        // Örn. iade yolculuğundaki transfer hareketleri durumu değiştirmez.
        this.logger.warn({ shipmentId: shipment.id, from: shipment.status, to: target }, 'Geçersiz geçiş, olay atlandı');
        return;
      }
      shipment.transitionTo(target, payload.note ?? payload.branchName, new Date(event.occurredAt));
      await manager.getRepository(Shipment).save(shipment);
    });
  }

  /**
   * Zaman aşımı kuralları (FR-08, FR-12): 30 dakikada ödenmeyen ve 7 günde şubeye
   * getirilmeyen gönderiler iptal edilir. Satırlar FOR UPDATE SKIP LOCKED ile kilitlenir;
   * servis birden fazla kopyayla çalışsa da aynı gönderi iki kez iptal edilmez.
   */
  async expireOverdue(now: Date = new Date()): Promise<number> {
    const rules: { status: ShipmentStatus; column: 'paymentDeadline' | 'dropOffDeadline'; reason: CancelReason }[] = [
      { status: 'PENDING_PAYMENT', column: 'paymentDeadline', reason: 'PAYMENT_TIMEOUT' },
      { status: 'CREATED', column: 'dropOffDeadline', reason: 'NOT_DROPPED_OFF' },
    ];
    let expired = 0;
    for (const rule of rules) {
      expired += await this.dataSource.transaction(async (manager) => {
        const overdue = await manager.getRepository(Shipment).find({
          where: { status: In([rule.status]), [rule.column]: LessThan(now) },
          take: 100,
          lock: this.config.skipLockedRows ? { mode: 'pessimistic_write', onLocked: 'skip_locked' } : { mode: 'pessimistic_write' },
        });
        for (const shipment of overdue) await this.cancel(manager, shipment, rule.reason);
        return overdue.length;
      });
    }
    return expired;
  }

  private async cancel(manager: EntityManager, shipment: Shipment, reason: CancelReason): Promise<void> {
    const previousStatus = shipment.status;
    shipment.cancel(reason, CANCEL_REASON_LABELS[reason]);
    await manager.getRepository(Shipment).save(shipment);
    await appendToOutbox(manager, [
      createEvent(EVENTS.ShipmentCancelled, shipment.id, {
        shipmentId: shipment.id,
        trackingNumber: shipment.trackingNumber,
        customerId: shipment.customerId,
        reason,
        previousStatus,
      }),
    ]);
  }

  private async findOwned(manager: EntityManager, customerId: string, id: string, lock = false): Promise<Shipment> {
    const shipment = lock ? await this.lockForUpdate(manager, id) : await manager.getRepository(Shipment).findOneBy({ id });
    if (!shipment || shipment.customerId !== customerId) {
      throw AppError.notFound('SHIPMENT_NOT_FOUND', 'Gönderi bulunamadı');
    }
    return shipment;
  }

  private lockForUpdate(manager: EntityManager, id: string): Promise<Shipment | null> {
    return manager.getRepository(Shipment).findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
  }
}
