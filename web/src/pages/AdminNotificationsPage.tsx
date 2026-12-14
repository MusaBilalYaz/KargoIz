import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { AdminTabs } from '../components/AdminTabs';
import { Pager } from '../components/Pager';
import { ErrorNotice, Field, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { formatDateTime, formatTrackingNumber } from '../lib/format';
import type { NotificationPage } from '../lib/types';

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

const PAGE_SIZE = 20;

const AUDIENCE_LABELS = { USER: 'Kullanıcı', SENDER: 'Gönderici', RECIPIENT: 'Alıcı' } as const;
const STATUS_LABELS = { PENDING: 'Bekliyor', SENT: 'Gönderildi', FAILED: 'Gönderilemedi' } as const;
const STATUS_TONE = { PENDING: 'waiting', SENT: 'done', FAILED: 'attention' } as const;

/** Gönderilen ve bekleyen tüm e-posta ve SMS kayıtları (FR-27). */
export function AdminNotificationsPage() {
  const [status, setStatus] = useState('');
  const [channel, setChannel] = useState('');
  const [trackingInput, setTrackingInput] = useState('');
  const [tracking, setTracking] = useState('');
  const [page, setPage] = useState(1);

  // Yazarken her tuşta istek atılmasın; yazma durunca süzülür ve ilk sayfaya dönülür
  useEffect(() => {
    const timer = setTimeout(() => {
      setTracking(trackingInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [trackingInput]);

  const query = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE), ...(status ? { status } : {}), ...(channel ? { channel } : {}), ...(tracking ? { trackingNumber: tracking } : {}) }).toString();
  const filtered = Boolean(status || channel || tracking);

  const notifications = useQuery({
    queryKey: ['notifications', status, channel, tracking, page],
    queryFn: () => api.get<NotificationPage>(`/notifications?${query}`),
    refetchInterval: 5000,
    // Sayfa değişirken tablo boşalıp zıplamasın
    placeholderData: keepPreviousData,
  });
  const data = notifications.data;

  // Kayıtlar azalırsa (ör. filtre değişimi) olmayan bir sayfada kalınmasın
  useEffect(() => {
    if (data && data.items.length === 0 && data.total > 0 && page > 1) setPage(Math.ceil(data.total / data.pageSize));
  }, [data, page]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1 style={{ fontSize: 'var(--step-5)' }}>Yönetim</h1>
          <p className="muted">Gönderilen e-posta ve SMS bildirimlerini ve gönderimi bekleyenleri izleyin. SMS gönderimi simülasyondur; e-postalar Mailpit&apos;te görünür.</p>
        </div>
      </div>
      <AdminTabs />

      <div className="filters">
        <Field label="Durum">
          {(props) => (
            <select {...props} value={status} onChange={(event) => {
                setStatus(event.target.value);
                setPage(1);
              }}>
              <option value="">Tümü</option>
              <option value="SENT">Gönderildi</option>
              <option value="PENDING">Bekliyor</option>
              <option value="FAILED">Gönderilemedi</option>
            </select>
          )}
        </Field>
        <Field label="Kanal">
          {(props) => (
            <select {...props} value={channel} onChange={(event) => {
                setChannel(event.target.value);
                setPage(1);
              }}>
              <option value="">Tümü</option>
              <option value="EMAIL">E-posta</option>
              <option value="SMS">SMS</option>
            </select>
          )}
        </Field>
        <Field label="Takip numarası">
          {(props) => <input {...props} type="search" value={trackingInput} onChange={(event) => setTrackingInput(event.target.value)} placeholder="KT 1234 5678 9012" autoComplete="off" spellCheck={false} />}
        </Field>
      </div>

      {notifications.isPending ? (
        <Spinner />
      ) : notifications.error ? (
        <ErrorNotice error={notifications.error} />
      ) : data && data.items.length === 0 ? (
        <div className="empty">
          <p>{filtered ? 'Bu filtreyle eşleşen bildirim yok.' : 'Henüz bildirim yok.'}</p>
          <p className="muted">{filtered ? 'Filtreleri değiştirin ya da temizleyin.' : 'Bir gönderi oluşturduğunuzda veya durumu değiştiğinde bildirimler burada listelenir.'}</p>
        </div>
      ) : (
        <div className="panel table-scroll">
          <table className="compact-table compact-table--rows">
            <thead>
              <tr>
                <th scope="col">Zaman</th>
                <th scope="col">Bildirim</th>
                <th scope="col">Kanal</th>
                <th scope="col">Alıcı</th>
                <th scope="col">Gönderi</th>
                <th scope="col">Durum</th>
              </tr>
            </thead>
            <tbody>
              {data?.items.map((item) => (
                <tr key={item.id}>
                  <td>{formatDateTime(item.createdAt)}</td>
                  <td>
                    <details>
                      <summary>{KIND_LABELS[item.kind] ?? item.kind}</summary>
                      <p className="notification-body">{item.subject ? <strong>{item.subject}</strong> : null}{item.subject ? '\n' : ''}{item.body ?? 'İçerik gönderim sırasında oluşturulur.'}</p>
                      {item.lastError ? <p className="muted">Son hata: {item.lastError} ({item.attempts}. deneme)</p> : null}
                    </details>
                  </td>
                  <td>{item.channel === 'EMAIL' ? 'E-posta' : 'SMS'}</td>
                  <td>
                    {AUDIENCE_LABELS[item.audience]}
                    {item.recipient ? <span className="muted"> · {item.recipient}</span> : null}
                  </td>
                  <td className="mono">{item.trackingNumber ? formatTrackingNumber(item.trackingNumber) : '–'}</td>
                  <td>
                    <span className={`badge badge--${STATUS_TONE[item.status]}`}>{STATUS_LABELS[item.status]}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data ? <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} label="Bildirim sayfaları" /> : null}
    </>
  );
}
