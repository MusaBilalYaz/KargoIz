import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { AdminTabs } from '../components/AdminTabs';
import { ErrorNotice, Field, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { formatDateTime, formatTrackingNumber } from '../lib/format';
import type { NotificationRecord } from '../lib/types';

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

const AUDIENCE_LABELS = { USER: 'Kullanıcı', SENDER: 'Gönderici', RECIPIENT: 'Alıcı' } as const;
const STATUS_LABELS = { PENDING: 'Bekliyor', SENT: 'Gönderildi', FAILED: 'Gönderilemedi' } as const;
const STATUS_TONE = { PENDING: 'waiting', SENT: 'done', FAILED: 'attention' } as const;

/** Gönderilen ve bekleyen tüm e-posta ve SMS kayıtları (FR-27). */
export function AdminNotificationsPage() {
  const [status, setStatus] = useState('');
  const [channel, setChannel] = useState('');
  const query = new URLSearchParams({ limit: '100', ...(status ? { status } : {}), ...(channel ? { channel } : {}) }).toString();

  const notifications = useQuery({
    queryKey: ['notifications', status, channel],
    queryFn: () => api.get<NotificationRecord[]>(`/notifications?${query}`),
    refetchInterval: 5000,
  });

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
            <select {...props} value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="">Tümü</option>
              <option value="SENT">Gönderildi</option>
              <option value="PENDING">Bekliyor</option>
              <option value="FAILED">Gönderilemedi</option>
            </select>
          )}
        </Field>
        <Field label="Kanal">
          {(props) => (
            <select {...props} value={channel} onChange={(event) => setChannel(event.target.value)}>
              <option value="">Tümü</option>
              <option value="EMAIL">E-posta</option>
              <option value="SMS">SMS</option>
            </select>
          )}
        </Field>
      </div>

      {notifications.isPending ? (
        <Spinner />
      ) : notifications.error ? (
        <ErrorNotice error={notifications.error} />
      ) : notifications.data.length === 0 ? (
        <div className="empty">
          <p>Bu filtreyle eşleşen bildirim yok.</p>
          <p className="muted">Bir gönderi oluşturduğunuzda veya durumu değiştiğinde bildirimler burada listelenir.</p>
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
              {notifications.data.map((item) => (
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
    </>
  );
}
