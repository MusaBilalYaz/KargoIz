import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { DeliveryGauge, hasGaugeStage } from '../components/DeliveryGauge';
import { LiveTracker } from '../components/LiveTracker';
import { PaymentPanel } from '../components/PaymentPanel';
import { TrackingTimeline } from '../components/TrackingTimeline';
import { Barcode, Countdown, ErrorNotice, Spinner, StatusBadge, TrackingNumber } from '../components/ui';
import { api } from '../lib/api';
import { formatDateTime, formatMoney, formatNumber } from '../lib/format';
import type { Payment, Shipment, ShipmentStatus, TrackingView } from '../lib/types';

const CANCELLABLE: ShipmentStatus[] = ['PENDING_PAYMENT', 'CREATED'];

export function ShipmentDetailPage() {
  const { id = '' } = useParams();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);

  const shipment = useQuery({
    queryKey: ['shipment', id],
    queryFn: () => api.get<Shipment>(`/shipments/${id}`),
    // Ödeme sonrası durum değişikliği olaylarla, birkaç saniye içinde gelir
    refetchInterval: (query) => (query.state.data?.status === 'PENDING_PAYMENT' ? 3000 : 15_000),
  });

  // Yolculuk geçmişi, herkese açık takip sayfasıyla aynı kaynaktan (Takip servisi) gelir; takip numarası
  // ödeme onayından sonra atanır. Kayıt henüz oluşmadıysa aşağıda gönderi durum geçmişi gösterilir.
  const trackingNumber = shipment.data?.trackingNumber;
  const tracking = useQuery({
    queryKey: ['tracking', trackingNumber],
    queryFn: () => api.get<TrackingView>(`/tracking/${trackingNumber}`, { auth: false }),
    enabled: Boolean(trackingNumber),
    refetchInterval: 15_000,
    retry: false,
  });

  const isClosed = shipment.data?.status === 'CANCELLED';
  const refund = useQuery({
    queryKey: ['payment', id],
    queryFn: () => api.get<Payment>(`/payments/${id}`),
    enabled: isClosed,
    retry: false,
  });

  const cancel = useMutation({
    mutationFn: () => api.post<Shipment>(`/shipments/${id}/cancel`),
    onSuccess: (result) => {
      queryClient.setQueryData(['shipment', id], result);
      void queryClient.invalidateQueries({ queryKey: ['shipments'] });
      void queryClient.invalidateQueries({ queryKey: ['payment', id] });
      setConfirming(false);
    },
  });

  if (shipment.isPending) return <Spinner />;
  if (shipment.error) {
    return (
      <div className="stack">
        <ErrorNotice error={shipment.error} />
        <p>
          <Link to="/gonderiler">Gönderilerime dön</Link>
        </p>
      </div>
    );
  }

  const data = shipment.data;
  const history = [...data.history].reverse();

  return (
    <>
      <div className="page-head">
        <div>
          <Link className="backlink" to="/gonderiler">
            Gönderilerim
          </Link>
          <h1 style={{ fontSize: 'var(--step-5)', marginTop: 8 }}>Gönderi ayrıntısı</h1>
          <p className="muted">{formatDateTime(data.createdAt)} tarihinde oluşturuldu</p>
        </div>
      </div>

      <div className="detail">
        <div className="stack" style={{ gap: 32 }}>
          <article className="label" aria-label="Gönderi etiketi">
            <div className="label__section">
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16, alignItems: 'start' }}>
                <div className="label__route">
                  <span>{data.originCity}</span>
                  <span className="label__route-arrow" aria-hidden="true">
                    ›
                  </span>
                  <span className="visually-hidden">ile</span>
                  <span>{data.destinationCity}</span>
                </div>
                <StatusBadge status={data.status} label={data.statusLabel} />
              </div>
              <dl className="label__meta">
                <div>
                  <dt>Ağırlık</dt>
                  <dd>{formatNumber(data.parcel.weightKg)} kg</dd>
                </div>
                <div>
                  <dt>Ölçüler</dt>
                  <dd>
                    {data.parcel.lengthCm}×{data.parcel.widthCm}×{data.parcel.heightCm} cm
                  </dd>
                </div>
                <div>
                  <dt>Desi</dt>
                  <dd>{formatNumber(data.parcel.desi)}</dd>
                </div>
                <div>
                  <dt>Tutar</dt>
                  <dd>{formatMoney(data.price.total)}</dd>
                </div>
              </dl>
            </div>
            <div className="label__perforation" aria-hidden="true" />
            <div className="label__section">
              {data.trackingNumber ? (
                <>
                  <Barcode value={data.trackingNumber} label={`Takip numarası barkodu ${data.trackingNumber}`} />
                  <TrackingNumber value={data.trackingNumber} />
                </>
              ) : (
                <p className="muted">Takip numarası ödeme onaylandığında oluşturulur.</p>
              )}
            </div>
          </article>

          {data.status === 'OUT_FOR_DELIVERY' ? <LiveTracker source={{ kind: 'shipment', id: data.id }} quiet /> : null}

          <section className="panel">
            <div className="parties">
              {[
                { title: 'Gönderici', party: data.sender },
                { title: 'Alıcı', party: data.recipient },
              ].map(({ title, party }) => (
                <dl className="party" key={title}>
                  <dt>{title}</dt>
                  <dd>
                    <strong>{party.name}</strong>
                    <br />
                    {party.phone}
                    {party.email ? (
                      <>
                        <br />
                        {party.email}
                      </>
                    ) : null}
                  </dd>
                  <dt>Adres</dt>
                  <dd>
                    {party.addressLine}
                    <br />
                    {party.district} / {party.city}
                  </dd>
                </dl>
              ))}
            </div>
          </section>
        </div>

        <aside className="detail__side">
          {data.status === 'PENDING_PAYMENT' ? <PaymentPanel shipment={data} /> : null}

          {data.status === 'CREATED' && data.dropOffDeadline ? (
            <section className="panel stack">
              <h3>Paketinizi şubeye teslim edin</h3>
              <p className="muted">
                Ödemeniz alınmıştır. Paketinizi {formatDateTime(data.dropOffDeadline)} tarihine kadar dilediğiniz şubemize teslim edebilirsiniz. Bu süre içinde
                teslim edilmeyen gönderiler iptal edilir ve ücret kartınıza iade edilir.
              </p>
              <p>
                Kalan süre: <Countdown plain deadline={data.dropOffDeadline} />
              </p>
            </section>
          ) : null}

          {isClosed ? (
            <section className="panel stack">
              <h3>Gönderi iptal edildi</h3>
              {data.cancelReason ? <p className="muted">{data.cancelReason}.</p> : null}
              {refund.data?.status === 'REFUNDED' ? (
                <div className="notice notice--ok">
                  {formatMoney(refund.data.amount)} {refund.data.cardLast4 ? `sonu ${refund.data.cardLast4} ile biten kartınıza` : 'kartınıza'} iade edildi.
                </div>
              ) : refund.data?.status === 'PAID' ? (
                <div className="notice">İadeniz işleniyor; tamamlandığında burada görünecektir.</div>
              ) : null}
            </section>
          ) : null}

          {hasGaugeStage(data.status) ? (
            <section className="panel" aria-label="Teslimat durumu">
              <DeliveryGauge status={data.status} />
            </section>
          ) : null}

          {tracking.data && tracking.data.events.length > 0 ? (
            <TrackingTimeline events={tracking.data.events} title="Gönderi geçmişi" />
          ) : (
            <section className="panel">
              <h3>Gönderi geçmişi</h3>
              <ol className="timeline">
                {history.map((entry) => (
                  <li key={`${entry.status}-${entry.at}`}>
                    <div className="timeline__title">{entry.label}</div>
                    <div className="timeline__meta">
                      {formatDateTime(entry.at)}
                      {entry.note ? `, ${entry.note}` : null}
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          )}

          {CANCELLABLE.includes(data.status) ? (
            <section className="panel stack">
              {confirming ? (
                <>
                  <p>
                    <strong>Gönderiyi iptal etmek istediğinizden emin misiniz?</strong>
                  </p>
                  <p className="muted">{data.status === 'CREATED' ? 'Ödediğiniz tutar kartınıza iade edilir.' : 'Bekleyen ödeme kapatılır.'} Bu işlem geri alınamaz.</p>
                  <ErrorNotice error={cancel.error} />
                  <div style={{ display: 'flex', gap: 12 }}>
                    <button className="btn btn--danger" type="button" onClick={() => cancel.mutate()} disabled={cancel.isPending}>
                      {cancel.isPending ? 'İptal ediliyor…' : 'Gönderiyi iptal et'}
                    </button>
                    <button className="btn btn--ghost" type="button" onClick={() => setConfirming(false)}>
                      Vazgeç
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p className="muted">Paket şubeye teslim edilene kadar gönderiyi iptal edebilirsiniz.</p>
                  <button className="btn btn--ghost" type="button" onClick={() => setConfirming(true)}>
                    Gönderiyi iptal et
                  </button>
                </>
              )}
            </section>
          ) : null}

        </aside>
      </div>
    </>
  );
}
