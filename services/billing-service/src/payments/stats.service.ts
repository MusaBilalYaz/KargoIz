import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { lastDayKeys, ratio, sumPerDay, windowStart } from '@kargo/platform';
import { DataSource } from 'typeorm';
import { AdditionalCharge, AttemptStatus, Payment, PaymentAttempt, PaymentStatus, Refund } from '../entities';

const DAYS = 14;
const PAYMENT_STATUSES: PaymentStatus[] = ['PENDING', 'PROCESSING', 'PAID', 'FAILED', 'CANCELLED', 'REFUNDED'];
const ATTEMPT_STATUSES: AttemptStatus[] = ['SUCCEEDED', 'DECLINED', 'UNKNOWN', 'PENDING'];

/** Tutarlar kuruş cinsindendir (arayüzde TL'ye çevrilir). */
export interface PaymentStats {
  generatedAt: string;
  /** Tahsil edilen toplam: ödemesi alınmış ve sonradan iade edilmiş gönderiler dahil. */
  collectedKurus: number;
  refundedKurus: number;
  netKurus: number;
  /** Ölçüm farkı nedeniyle sonradan tahsil edilen ek ücretler. */
  additionalChargeKurus: number;
  additionalChargeCount: number;
  byStatus: { status: PaymentStatus; count: number; amountKurus: number }[];
  attempts: { status: AttemptStatus; count: number }[];
  /** Kesin sonuçlanan (onaylanan veya reddedilen) denemelerde onay oranı (0-1). Belirsiz olanlar sayılmaz. */
  attemptSuccessRate: number | null;
  declineReasons: { code: string; count: number }[];
  /** Son 14 gün, Türkiye saatine göre; tutarlar tahsilat gününe yazılır. */
  perDay: { date: string; collectedKurus: number; refundedKurus: number; payments: number }[];
}

@Injectable()
export class PaymentStatsService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async summary(now: Date = new Date()): Promise<PaymentStats> {
    const payments = this.dataSource.getRepository(Payment);

    // Önce durumlara göre ödeme adedi ve tutarı tek sorguda toplanır. Hiç ödemesi olmayan durum da
    // 0 olarak görünsün diye sonuç aşağıda sabit durum listesiyle eşlenir.
    const statusRows = await payments
      .createQueryBuilder('p')
      .select('p.status', 'status')
      .addSelect('COUNT(*)::int', 'count')
      .addSelect('COALESCE(SUM(p.amountKurus), 0)::bigint', 'amount')
      .groupBy('p.status')
      .getRawMany<{ status: PaymentStatus; count: number; amount: string }>();
    const byStatus = PAYMENT_STATUSES.map((status) => {
      const row = statusRows.find((candidate) => candidate.status === status);
      return { status, count: Number(row?.count ?? 0), amountKurus: Number(row?.amount ?? 0) };
    });
    // Tahsilat: ödenmiş ve sonradan iade edilmiş ödemeler birlikte sayılır; iade edilen kısım
    // aşağıda ayrıca toplanıp netten düşülür.
    const collectedKurus = byStatus.filter((row) => row.status === 'PAID' || row.status === 'REFUNDED').reduce((sum, row) => sum + row.amountKurus, 0);

    const refunds = this.dataSource.getRepository(Refund);
    const refundTotal = await refunds
      .createQueryBuilder('r')
      .select('COALESCE(SUM(r.amountKurus), 0)::bigint', 'amount')
      .getRawOne<{ amount: string }>();
    const refundedKurus = Number(refundTotal?.amount ?? 0);

    // Şubede alınan fark ücretleri ayrı bir tabloda tutulur, ödeme tutarlarına karışmaz.
    const extra = await this.dataSource
      .getRepository(AdditionalCharge)
      .createQueryBuilder('c')
      .select('COALESCE(SUM(c.amountKurus), 0)::bigint', 'amount')
      .addSelect('COUNT(*)::int', 'count')
      .getRawOne<{ amount: string; count: number }>();

    const attemptRows = await this.dataSource
      .getRepository(PaymentAttempt)
      .createQueryBuilder('a')
      .select('a.status', 'status')
      .addSelect('COUNT(*)::int', 'count')
      .groupBy('a.status')
      .getRawMany<{ status: AttemptStatus; count: number }>();
    const attempts = ATTEMPT_STATUSES.map((status) => ({ status, count: Number(attemptRows.find((row) => row.status === status)?.count ?? 0) }));
    // Başarı oranı yalnızca sonuçlanmış denemelerden (başarılı + reddedilen) hesaplanır.
    const succeeded = attempts.find((row) => row.status === 'SUCCEEDED')!.count;
    const declined = attempts.find((row) => row.status === 'DECLINED')!.count;

    const declineRows = await this.dataSource
      .getRepository(PaymentAttempt)
      .createQueryBuilder('a')
      .select('a.declineCode', 'code')
      .addSelect('COUNT(*)::int', 'count')
      .where('a.declineCode IS NOT NULL')
      .groupBy('a.declineCode')
      .orderBy('COUNT(*)', 'DESC')
      .limit(5)
      .getRawMany<{ code: string; count: number }>();

    // Günlük grafik için son günlerin anahtarları üretilir; ödeme olmayan günler de 0 ile görünür.
    const days = lastDayKeys(DAYS, now);
    const from = windowStart(days);
    const paidRows = await payments
      .createQueryBuilder('p')
      .select('p.paidAt', 'paidAt')
      .addSelect('p.amountKurus', 'amount')
      .where('p.paidAt >= :from', { from })
      .getRawMany<{ paidAt: Date; amount: number }>();
    const refundRows = await refunds
      .createQueryBuilder('r')
      .select('r.createdAt', 'createdAt')
      .addSelect('r.amountKurus', 'amount')
      .where('r.createdAt >= :from', { from })
      .getRawMany<{ createdAt: Date; amount: number }>();
    const collected = sumPerDay(days, paidRows, (row) => new Date(row.paidAt), (row) => Number(row.amount));
    const paidCount = sumPerDay(days, paidRows, (row) => new Date(row.paidAt));
    const refundedPerDay = sumPerDay(days, refundRows, (row) => new Date(row.createdAt), (row) => Number(row.amount));

    return {
      generatedAt: now.toISOString(),
      collectedKurus,
      refundedKurus,
      netKurus: collectedKurus - refundedKurus,
      additionalChargeKurus: Number(extra?.amount ?? 0),
      additionalChargeCount: Number(extra?.count ?? 0),
      byStatus,
      attempts,
      attemptSuccessRate: ratio(succeeded, succeeded + declined),
      declineReasons: declineRows.map((row) => ({ code: row.code, count: Number(row.count) })),
      perDay: days.map((date, index) => ({
        date,
        collectedKurus: collected[index],
        refundedKurus: refundedPerDay[index],
        payments: paidCount[index],
      })),
    };
  }
}
