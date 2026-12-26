import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { ErrorNotice, Spinner, StatusBadge } from '../components/ui';
import { api } from '../lib/api';
import { formatDate, formatMoney, formatTrackingNumber, statusTone, StatusTone } from '../lib/format';
import type { Shipment } from '../lib/types';

const FILTERS: { key: string; label: string; tones: StatusTone[] | null }[] = [
  { key: 'all', label: 'Tümü', tones: null },
  { key: 'waiting', label: 'Ödeme bekleyen', tones: ['waiting'] },
  { key: 'active', label: 'Süreçte', tones: ['progress', 'attention'] },
  { key: 'done', label: 'Teslim edilen', tones: ['done'] },
  { key: 'closed', label: 'İptal ve iade', tones: ['closed'] },
];

export function ShipmentsPage() {
  const navigate = useNavigate();
  const [filter, setFilter] = useState('all');
  const shipments = useQuery({
    queryKey: ['shipments'],
    queryFn: () => api.get<Shipment[]>('/shipments'),
    // Durum değişiklikleri Kafka üzerinden geldiği için liste 15 saniyede bir kendini yeniler.
    refetchInterval: 15_000,
  });

  // Filtre düğmeleri durum yerine renk grubuna bakar (devam eden, tamamlanan, dikkat gerektiren...).
  const tones = FILTERS.find((item) => item.key === filter)?.tones;
  const visible = (shipments.data ?? []).filter((shipment) => !tones || tones.includes(statusTone(shipment.status)));

  return (
    <>
      <div className="page-head">
        <div>
          <h1 style={{ fontSize: 'var(--step-5)' }}>Gönderilerim</h1>
          <p className="muted">Oluşturduğunuz gönderiler, son durumlarıyla birlikte.</p>
        </div>
        <Link className="btn" to="/gonderiler/yeni">
          Yeni gönderi oluştur
        </Link>
      </div>

      {shipments.isPending ? (
        <Spinner />
      ) : shipments.error ? (
        <ErrorNotice error={shipments.error} />
      ) : shipments.data.length === 0 ? (
        <div className="empty">
          <h2 style={{ fontSize: 'var(--step-2)' }}>Henüz gönderiniz yok</h2>
          <p className="muted">İlk gönderinizi oluşturduğunuzda durumunu ve takip numarasını burada görebilirsiniz.</p>
          <Link className="btn" to="/gonderiler/yeni">
            İlk gönderinizi oluşturun
          </Link>
        </div>
      ) : (
        <>
          <div className="filters" role="group" aria-label="Duruma göre filtrele">
            {FILTERS.map((item) => (
              <button key={item.key} type="button" aria-pressed={filter === item.key} onClick={() => setFilter(item.key)}>
                {item.label}
              </button>
            ))}
          </div>
          {visible.length === 0 ? (
            <p className="muted">Bu filtreye uyan gönderi yok.</p>
          ) : (
            <table className="shipment-table">
              <thead>
                <tr>
                  <th scope="col">Güzergâh</th>
                  <th scope="col" className="hide-sm">
                    Takip numarası
                  </th>
                  <th scope="col">Durum</th>
                  <th scope="col" className="hide-sm">
                    Tarih
                  </th>
                  <th scope="col" className="num">
                    Tutar
                  </th>
                </tr>
              </thead>
              <tbody>
                {visible.map((shipment) => (
                  <tr key={shipment.id} onClick={() => navigate(`/gonderiler/${shipment.id}`)}>
                    <td>
                      <Link to={`/gonderiler/${shipment.id}`} className="route" style={{ color: 'inherit', textDecoration: 'none' }}>
                        {shipment.originCity} › {shipment.destinationCity}
                      </Link>
                      <div className="muted" style={{ fontSize: 'var(--step--1)' }}>
                        Alıcı: {shipment.recipient.name}
                      </div>
                    </td>
                    <td className="hide-sm mono">{shipment.trackingNumber ? formatTrackingNumber(shipment.trackingNumber) : <span className="muted" style={{ fontFamily: 'var(--font-body)' }}>Ödeme sonrası</span>}</td>
                    <td>
                      <StatusBadge status={shipment.status} label={shipment.statusLabel} />
                    </td>
                    <td className="hide-sm muted">{formatDate(shipment.createdAt)}</td>
                    <td className="num">{formatMoney(shipment.price.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </>
  );
}
