import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { lastDayKeys, ratio, sumPerDay, windowStart } from '@kargo/platform';
import { DataSource } from 'typeorm';
import { Shipment } from '../domain/shipment.entity';
import { CANCEL_REASON_LABELS, CancelReason, SHIPMENT_STATUSES, ShipmentStatus, STATUS_LABELS } from '../domain/shipment-status';

const ENDED: readonly ShipmentStatus[] = ['DELIVERED', 'RETURNED_TO_SENDER', 'CANCELLED'];
const DAYS = 14;

export interface ShipmentStats {
  generatedAt: string;
  total: number;
  /** Henüz sonuçlanmamış (teslim, iade veya iptal olmamış) gönderiler. */
  active: number;
  /** Teslim edilenlerin, iptal edilmemiş ve ödemesi tamamlanmış gönderilere oranı (0-1). */
  deliveredShare: number | null;
  byStatus: { status: ShipmentStatus; label: string; count: number }[];
  cancelReasons: { reason: string; label: string; count: number }[];
  topRoutes: { originCity: string; destinationCity: string; count: number }[];
  /** Son 14 gün, Türkiye saatine göre. */
  perDay: { date: string; created: number }[];
}

@Injectable()
export class ShipmentStatsService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async summary(now: Date = new Date()): Promise<ShipmentStats> {
    const repository = this.dataSource.getRepository(Shipment);

    const statusRows = await repository
      .createQueryBuilder('s')
      .select('s.status', 'status')
      .addSelect('COUNT(*)::int', 'count')
      .groupBy('s.status')
      .getRawMany<{ status: ShipmentStatus; count: number }>();
    const counts = new Map(statusRows.map((row) => [row.status, Number(row.count)]));
    const byStatus = SHIPMENT_STATUSES.map((status) => ({ status, label: STATUS_LABELS[status], count: counts.get(status) ?? 0 }));
    const total = byStatus.reduce((sum, row) => sum + row.count, 0);
    const active = byStatus.filter((row) => !ENDED.includes(row.status)).reduce((sum, row) => sum + row.count, 0);
    // Ödeme beklerken iptal edilenler teslimat başarısını bozmasın diye payda yalnızca ödemesi alınmış gönderilerdir.
    const paidShipments = total - (counts.get('PENDING_PAYMENT') ?? 0) - (counts.get('CANCELLED') ?? 0);

    const reasonRows = await repository
      .createQueryBuilder('s')
      .select('s.cancelReason', 'reason')
      .addSelect('COUNT(*)::int', 'count')
      .where('s.cancelReason IS NOT NULL')
      .groupBy('s.cancelReason')
      .orderBy('COUNT(*)', 'DESC')
      .getRawMany<{ reason: CancelReason; count: number }>();

    const routeRows = await repository
      .createQueryBuilder('s')
      .select('s.originCity', 'originCity')
      .addSelect('s.destinationCity', 'destinationCity')
      .addSelect('COUNT(*)::int', 'count')
      .groupBy('s.originCity')
      .addGroupBy('s.destinationCity')
      .orderBy('COUNT(*)', 'DESC')
      .limit(5)
      .getRawMany<{ originCity: string; destinationCity: string; count: number }>();

    const days = lastDayKeys(DAYS, now);
    const recent = await repository
      .createQueryBuilder('s')
      .select('s.createdAt', 'createdAt')
      .where('s.createdAt >= :from', { from: windowStart(days) })
      .getRawMany<{ createdAt: Date }>();
    const created = sumPerDay(days, recent, (row) => new Date(row.createdAt));

    return {
      generatedAt: now.toISOString(),
      total,
      active,
      deliveredShare: ratio(counts.get('DELIVERED') ?? 0, paidShipments),
      byStatus,
      cancelReasons: reasonRows.map((row) => ({
        reason: row.reason,
        label: CANCEL_REASON_LABELS[row.reason] ?? row.reason,
        count: Number(row.count),
      })),
      topRoutes: routeRows.map((row) => ({ ...row, count: Number(row.count) })),
      perDay: days.map((date, index) => ({ date, created: created[index] })),
    };
  }
}
