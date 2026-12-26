import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { AdminTabs } from '../components/AdminTabs';
import { BarList, ColumnChart, StatTile } from '../components/charts';
import { ErrorNotice, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { formatMoney, formatNumber } from '../lib/format';
import type { NotificationStats, PaymentStats, ShipmentStats } from '../lib/types';

const REFRESH_MS = 10_000;

const percent = (value: number | null) => (value === null ? 'Veri yok' : `%${formatNumber(Math.round(value * 1000) / 10)}`);
const tl = (kurus: number) => formatMoney(kurus / 100);

const DECLINE_LABELS: Record<string, string> = {
  INSUFFICIENT_FUNDS: 'Kart bakiyesi yetersiz',
  EXPIRED_CARD: 'Kartın süresi dolmuş',
  INCORRECT_CVC: 'Güvenlik kodu hatalı',
  INVALID_CVC: 'Güvenlik kodu geçersiz',
  INVALID_CARD: 'Kart numarası geçersiz',
};
const PAYMENT_STATUS_LABELS = {
  PAID: 'Ödendi',
  REFUNDED: 'İade edildi',
  PENDING: 'Ödeme bekliyor',
  PROCESSING: 'İşleniyor',
  FAILED: 'Başarısız',
  CANCELLED: 'İptal edildi',
} as const;
const KIND_LABELS: Record<string, string> = {
  WELCOME: 'Hoş geldiniz',
  SHIPMENT_CREATED: 'Gönderi oluşturuldu',
  SHIPMENT_CANCELLED: 'Gönderi iptal edildi',
  REFUND_ISSUED: 'Ücret iadesi',
  ADDITIONAL_CHARGE: 'Ölçüm farkı ücreti',
  OUT_FOR_DELIVERY: 'Dağıtıma çıktı',
  TRACKING_LINK: 'Canlı izleme bağlantısı',
  DELIVERED: 'Teslim edildi',
  DELIVERY_FAILED: 'Teslim edilemedi',
  RETURN_INITIATED: 'İade başladı',
  RETURNED_TO_SENDER: 'Göndericiye iade edildi',
};

function Section({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <section className="stats-section">
      <header>
        <h2>{title}</h2>
        <p className="muted">{description}</p>
      </header>
      {children}
    </section>
  );
}

/** Bir servis yanıt vermese de diğer bölümler görünsün diye her bölüm kendi sorgusunu ve hatasını taşır. */
function useStats<T>(key: string, path: string) {
  return useQuery({ queryKey: ['stats', key], queryFn: () => api.get<T>(path), refetchInterval: REFRESH_MS });
}

// Her bölüm kendi servisinin istatistik ucunu çağırır: gönderi, ödeme ve bildirim ayrı servislerde hesaplanır,
// birleştirme tarayıcıda yapılır. Biri kapalıysa yalnızca o bölüm hata gösterir.
function ShipmentSection() {
  const query = useStats<ShipmentStats>('shipments', '/admin/stats/shipments');
  if (query.isPending) return <Spinner />;
  if (query.error) return <ErrorNotice error={query.error} />;
  const stats = query.data;
  return (
    <>
      <div className="stat-tiles">
        <StatTile label="Toplam gönderi" value={formatNumber(stats.total)} />
        <StatTile label="Yoldaki gönderi" value={formatNumber(stats.active)} hint="Teslim, iade veya iptal olmamış" />
        <StatTile label="Teslim oranı" value={percent(stats.deliveredShare)} hint="Ödemesi alınmış gönderiler içinde" />
      </div>
      <div className="stats-grid">
        <BarList
          title="Durum dağılımı"
          rows={stats.byStatus.map((row) => ({ key: row.status, label: row.label, value: row.count }))}
          empty="Henüz gönderi yok."
        />
        <ColumnChart
          title="Günlük yeni gönderi"
          description="Son 14 gün, Türkiye saatine göre."
          days={stats.perDay.map((row) => row.date)}
          series={[{ key: 'created', name: 'Yeni gönderi', color: 'var(--viz-1)', values: stats.perDay.map((row) => row.created) }]}
          format={(value) => formatNumber(Math.round(value))}
          emptyText="Son 14 günde gönderi oluşturulmadı."
        />
        <BarList
          title="En yoğun hatlar"
          rows={stats.topRoutes.map((row) => ({ key: `${row.originCity}-${row.destinationCity}`, label: `${row.originCity} → ${row.destinationCity}`, value: row.count }))}
          empty="Henüz hat verisi yok."
        />
        <BarList
          title="İptal nedenleri"
          rows={stats.cancelReasons.map((row) => ({ key: row.reason, label: row.label, value: row.count }))}
          empty="İptal edilen gönderi yok."
        />
      </div>
    </>
  );
}

// Tutarlar sunucudan kuruş olarak gelir, ekranda liraya çevrilir.
function PaymentSection() {
  const query = useStats<PaymentStats>('payments', '/admin/stats/payments');
  if (query.isPending) return <Spinner />;
  if (query.error) return <ErrorNotice error={query.error} />;
  const stats = query.data;
  return (
    <>
      <div className="stat-tiles">
        <StatTile label="Net tahsilat" value={tl(stats.netKurus)} hint={`${tl(stats.collectedKurus)} tahsil, ${tl(stats.refundedKurus)} iade`} />
        <StatTile label="Ödeme onay oranı" value={percent(stats.attemptSuccessRate)} hint="Onaylanan / sonuçlanan denemeler" />
        <StatTile label="Ölçüm farkı ücreti" value={tl(stats.additionalChargeKurus)} hint={`${formatNumber(stats.additionalChargeCount)} gönderi`} />
      </div>
      <div className="stats-grid">
        <ColumnChart
          title="Günlük tahsilat"
          description="Ödemesi alınan tutarlar, son 14 gün. İade edilenler tahsilat gününde sayılır."
          days={stats.perDay.map((row) => row.date)}
          series={[{ key: 'collected', name: 'Tahsilat', color: 'var(--viz-1)', values: stats.perDay.map((row) => row.collectedKurus / 100) }]}
          format={(value) => formatMoney(value)}
          emptyText="Son 14 günde tahsilat yok."
        />
        <BarList
          title="Ödeme durumları"
          rows={stats.byStatus.map((row) => ({
            key: row.status,
            label: PAYMENT_STATUS_LABELS[row.status],
            value: row.count,
            text: row.amountKurus > 0 ? `${row.count} · ${tl(row.amountKurus)}` : String(row.count),
          }))}
          empty="Henüz ödeme kaydı yok."
        />
        <BarList
          title="Reddedilme nedenleri"
          description="Kart bankasının ya da ödeme sağlayıcının verdiği kodlar."
          rows={stats.declineReasons.map((row) => ({ key: row.code, label: DECLINE_LABELS[row.code] ?? row.code, value: row.count }))}
          empty="Reddedilen ödeme denemesi yok."
        />
      </div>
    </>
  );
}

// Gönderim süresi, bildirimin kuyruğa yazılmasından gönderilmesine geçen süredir (paketin teslim süresi değildir).
function NotificationSection() {
  const query = useStats<NotificationStats>('notifications', '/admin/stats/notifications');
  if (query.isPending) return <Spinner />;
  if (query.error) return <ErrorNotice error={query.error} />;
  const stats = query.data;
  const seconds = stats.averageDeliverySeconds;
  return (
    <>
      <div className="stat-tiles">
        <StatTile label="Toplam bildirim" value={formatNumber(stats.total)} />
        <StatTile label="Gönderim başarısı" value={percent(stats.successRate)} hint="Gönderilen / sonuçlanan, bekleyenler hariç" />
        <StatTile label="Ortalama gönderim süresi" value={seconds === null ? 'Veri yok' : `${formatNumber(Math.round(seconds * 10) / 10)} sn`} hint="Oluşturulmasından gönderilmesine, son 14 gün" />
      </div>
      <div className="stats-grid">
        <ColumnChart
          title="Günlük bildirim"
          description="Oluşturulan bildirimler, sonuçlarına göre. Son 14 gün."
          days={stats.perDay.map((row) => row.date)}
          series={[
            { key: 'sent', name: 'Gönderildi', color: 'var(--viz-1)', values: stats.perDay.map((row) => row.sent) },
            { key: 'failed', name: 'Gönderilemedi', color: 'var(--viz-bad)', values: stats.perDay.map((row) => row.failed) },
          ]}
          format={(value) => formatNumber(Math.round(value))}
          emptyText="Son 14 günde bildirim yok."
        />
        <section className="viz" aria-label="Kanallara göre bildirimler">
          <h3>Kanallara göre sonuçlar</h3>
          <div className="table-scroll">
            <table className="compact-table">
              <thead>
                <tr>
                  <th scope="col">Kanal</th>
                  <th scope="col">Gönderildi</th>
                  <th scope="col">Bekliyor</th>
                  <th scope="col">Gönderilemedi</th>
                </tr>
              </thead>
              <tbody>
                {stats.byChannel.map((row) => (
                  <tr key={row.channel}>
                    <th scope="row">{row.channel === 'EMAIL' ? 'E-posta' : 'SMS'}</th>
                    <td>{formatNumber(row.sent)}</td>
                    <td>{formatNumber(row.pending)}</td>
                    <td>{formatNumber(row.failed)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        <BarList
          title="Bildirim türleri"
          rows={stats.byKind.map((row) => ({ key: row.kind, label: KIND_LABELS[row.kind] ?? row.kind, value: row.count }))}
          empty="Henüz bildirim yok."
        />
      </div>
    </>
  );
}

/** Gözlem araçları kendi portlarında çalışır; adres tarayıcının açıldığı makineye göre kurulur. */
function ToolLinks() {
  const host = window.location.hostname;
  const links = [
    { href: `http://${host}:3001`, name: 'Grafana', text: 'Panolar ve loglar' },
    { href: `http://${host}:16686`, name: 'Jaeger', text: 'Bir isteğin servisler arasındaki yolu' },
    { href: `http://${host}:9090`, name: 'Prometheus', text: 'Ham metrikler ve servis sağlığı' },
    { href: `http://${host}:8080`, name: 'Kafka arayüzü', text: 'Olay konuları ve ölü mektup kuyrukları' },
  ];
  return (
    <ul className="tool-links">
      {links.map((link) => (
        <li key={link.name}>
          <a href={link.href} target="_blank" rel="noreferrer">
            {link.name}
          </a>
          <span className="muted">{link.text}</span>
        </li>
      ))}
    </ul>
  );
}

/** Yönetici istatistikleri: gönderi, ödeme ve bildirim servislerinin özetleri. */
export function AdminStatsPage() {
  return (
    <>
      <div className="page-head">
        <div>
          <h1 style={{ fontSize: 'var(--step-5)' }}>Yönetim</h1>
          <p className="muted">Gönderi, ödeme ve bildirim özetleri her 10 saniyede yenilenir. Teknik izleme için aşağıdaki araçları kullanın.</p>
        </div>
      </div>
      <AdminTabs />

      <Section title="Gönderiler" description="Gönderi servisinin kayıtlarından.">
        <ShipmentSection />
      </Section>
      <Section title="Ödemeler" description="Fiyat ve Ödeme servisinin kayıtlarından. Tutarlar KDV dahildir.">
        <PaymentSection />
      </Section>
      <Section title="Bildirimler" description="Bildirim servisinin kayıtlarından.">
        <NotificationSection />
      </Section>
      <Section title="İzleme araçları" description="Ayrıntılı metrik, log ve iz incelemesi için.">
        <ToolLinks />
      </Section>
    </>
  );
}
