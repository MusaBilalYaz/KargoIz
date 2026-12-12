import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { appendToOutbox, createEvent, EventEnvelope, EVENTS, processOnce } from '@kargo/platform';
import { DataSource } from 'typeorm';
import { AdditionalCharge, Payment, Quote, Tariff } from '../entities';
import { calculatePrice, ParcelMeasurements, toLira } from '../pricing/pricing';

/** Şube kabulü olayının bu servisin ihtiyaç duyduğu alanları (tolerant reader). */
interface AcceptedPayload {
  shipmentId: string;
  trackingNumber: string;
  measured: ParcelMeasurements & { chargeableWeight: number };
}

/**
 * Şubede ölçülen paket beyan edilenden büyükse fark ücretini hesaplar (FR-17).
 * Fiyat, gönderi oluşturulurken kullanılan tarife sürümüyle hesaplanır; tarife sonradan değişse de
 * müşterinin ödediği fiyatla aynı kurallar uygulanır. Şubedeki tahsilat bu projede simüle edilir.
 */
@Injectable()
export class AdditionalChargesService {
  private readonly logger = new Logger(AdditionalChargesService.name);

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async onShipmentAccepted(event: EventEnvelope): Promise<void> {
    const payload = event.payload as unknown as AcceptedPayload;
    await processOnce(this.dataSource, event, async (manager) => {
      const payment = await manager.getRepository(Payment).findOneBy({ shipmentId: payload.shipmentId });
      if (!payment?.quoteId) {
        this.logger.warn({ shipmentId: payload.shipmentId }, 'Ödeme veya teklif bulunamadı, fark ücreti hesaplanmadı');
        return;
      }
      const quote = await manager.getRepository(Quote).findOneBy({ id: payment.quoteId });
      const tariff = quote ? await manager.getRepository(Tariff).findOneBy({ version: quote.tariffVersion }) : null;
      if (!quote || !tariff) {
        this.logger.warn({ shipmentId: payload.shipmentId }, 'Teklif veya tarife sürümü bulunamadı, fark ücreti hesaplanmadı');
        return;
      }
      if (await manager.getRepository(AdditionalCharge).existsBy({ shipmentId: payload.shipmentId })) return;

      const measured = calculatePrice(payload.measured, quote.zone, tariff.definition);
      const amountKurus = measured.totalKurus - payment.amountKurus;
      if (amountKurus <= 0) return; // ölçüm aynı fiyat diliminde kaldı; ek ücret yok

      await manager.getRepository(AdditionalCharge).insert({
        id: randomUUID(),
        shipmentId: payload.shipmentId,
        paymentId: payment.id,
        quoteId: quote.id,
        tariffVersion: tariff.version,
        declaredChargeable: quote.chargeableWeight,
        measuredChargeable: measured.chargeableWeight,
        previousKurus: payment.amountKurus,
        newTotalKurus: measured.totalKurus,
        amountKurus,
      });
      await appendToOutbox(manager, [
        createEvent(EVENTS.AdditionalChargeIssued, payload.shipmentId, {
          shipmentId: payload.shipmentId,
          trackingNumber: payload.trackingNumber,
          amount: toLira(amountKurus),
          previousTotal: toLira(payment.amountKurus),
          newTotal: toLira(measured.totalKurus),
          declaredChargeable: quote.chargeableWeight,
          measuredChargeable: measured.chargeableWeight,
          tariffVersion: tariff.version,
          collectedAt: 'BRANCH',
        }),
      ]);
    });
  }
}
