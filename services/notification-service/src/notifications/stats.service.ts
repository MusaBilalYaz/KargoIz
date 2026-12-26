import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { lastDayKeys, ratio, sumPerDay, windowStart } from '@kargo/platform';
import { DataSource } from 'typeorm';
import { Channel, Notification, NotificationStatus } from '../domain/entities';

const DAYS = 14;
const CHANNELS: Channel[] = ['EMAIL', 'SMS'];
const STATUSES: NotificationStatus[] = ['SENT', 'PENDING', 'FAILED'];

export interface NotificationStats {
  generatedAt: string;
  total: number;
  byChannel: { channel: Channel; sent: number; pending: number; failed: number }[];
  /** Gönderilenlerin, sonuçlanan (gönderilen + vazgeçilen) bildirimlere oranı (0-1). Bekleyenler sayılmaz. */
  successRate: number | null;
  /** Oluşturulmasından gönderimine geçen ortalama süre (saniye), son 14 gün. */
  averageDeliverySeconds: number | null;
  byKind: { kind: string; count: number }[];
  /** Son 14 gün, Türkiye saatine göre. */
  perDay: { date: string; sent: number; failed: number }[];
}

@Injectable()
export class NotificationStatsService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async summary(now: Date = new Date()): Promise<NotificationStats> {
    const repository = this.dataSource.getRepository(Notification);

    // Kanal ve duruma göre sayılar tek sorguda alınır, toplamlar bellekte hesaplanır.
    const rows = await repository
      .createQueryBuilder('n')
      .select('n.channel', 'channel')
      .addSelect('n.status', 'status')
      .addSelect('COUNT(*)::int', 'count')
      .groupBy('n.channel')
      .addGroupBy('n.status')
      .getRawMany<{ channel: Channel; status: NotificationStatus; count: number }>();
    const count = (channel: Channel, status: NotificationStatus): number =>
      Number(rows.find((row) => row.channel === channel && row.status === status)?.count ?? 0);
    const byChannel = CHANNELS.map((channel) => ({
      channel,
      sent: count(channel, 'SENT'),
      pending: count(channel, 'PENDING'),
      failed: count(channel, 'FAILED'),
    }));
    const sent = byChannel.reduce((sum, row) => sum + row.sent, 0);
    const failed = byChannel.reduce((sum, row) => sum + row.failed, 0);
    const pending = byChannel.reduce((sum, row) => sum + row.pending, 0);

    const kindRows = await repository
      .createQueryBuilder('n')
      .select('n.kind', 'kind')
      .addSelect('COUNT(*)::int', 'count')
      .groupBy('n.kind')
      .orderBy('COUNT(*)', 'DESC')
      .limit(8)
      .getRawMany<{ kind: string; count: number }>();

    const days = lastDayKeys(DAYS, now);
    const recent = await repository
      .createQueryBuilder('n')
      .select('n.status', 'status')
      .addSelect('n.createdAt', 'createdAt')
      .addSelect('n.sentAt', 'sentAt')
      .where('n.createdAt >= :from', { from: windowStart(days) })
      .getRawMany<{ status: NotificationStatus; createdAt: Date; sentAt: Date | null }>();
    const sentPerDay = sumPerDay(days, recent.filter((row) => row.status === 'SENT'), (row) => new Date(row.createdAt));
    const failedPerDay = sumPerDay(days, recent.filter((row) => row.status === 'FAILED'), (row) => new Date(row.createdAt));
    const delays = recent
      .filter((row) => row.status === 'SENT' && row.sentAt)
      .map((row) => (new Date(row.sentAt!).getTime() - new Date(row.createdAt).getTime()) / 1000);

    return {
      generatedAt: now.toISOString(),
      total: sent + failed + pending,
      byChannel,
      successRate: ratio(sent, sent + failed),
      averageDeliverySeconds: delays.length ? delays.reduce((sum, value) => sum + value, 0) / delays.length : null,
      byKind: kindRows.map((row) => ({ kind: row.kind, count: Number(row.count) })),
      perDay: days.map((date, index) => ({ date, sent: sentPerDay[index], failed: failedPerDay[index] })),
    };
  }
}
