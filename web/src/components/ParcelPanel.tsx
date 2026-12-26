import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, FormEvent, useContext, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { formatDateTime, formatMoney, formatNumber, formatTrackingNumber } from '../lib/format';
import type { AcceptanceResult, AssignmentResult, Courier, Measurements, ParcelView, Quote } from '../lib/types';
import { ErrorNotice, Field, StatusBadge } from './ui';

/** İşlem sonrası bildirimi sayfa düzeyinde gösterir; form kapansa bile mesaj kaybolmaz. */
export type FlashTone = 'ok' | 'warn';
export const FlashContext = createContext<(message: string, tone?: FlashTone) => void>(() => undefined);

/** Şube ekranlarında her işlemden sonra yenilenmesi gereken sorgular; isteğe bağlı olarak bildirim gösterir. */
export function useRefreshParcels(message?: string) {
  const client = useQueryClient();
  const flash = useContext(FlashContext);
  return async (override?: string) => {
    await Promise.all([client.invalidateQueries({ queryKey: ['parcel'] }), client.invalidateQueries({ queryKey: ['parcels'] })]);
    const text = override ?? message;
    if (text) flash(text);
  };
}

const parseNumber = (value: string) => Number(value.replace(',', '.'));

const MeasurementRow = ({ label, value }: { label: string; value: Measurements | null }) => (
  <tr>
    <th scope="row">{label}</th>
    {value ? (
      <>
        <td>{formatNumber(value.weightKg)} kg</td>
        <td>
          {value.lengthCm} × {value.widthCm} × {value.heightCm} cm
        </td>
        <td>{formatNumber(value.desi)}</td>
        <td>{formatNumber(value.chargeableWeight)}</td>
      </>
    ) : (
      <td colSpan={4} className="muted">
        Henüz ölçülmedi
      </td>
    )}
  </tr>
);

/** Seçilen paketin bilgileri ve personelin bulunduğu şubede yapabileceği işlemler. */
export function ParcelPanel({ parcel, onClose }: { parcel: ParcelView; onClose?: () => void }) {
  return (
    <section className="panel stack" aria-label={`Paket ${parcel.trackingNumber}`}>
      <div className="track-head">
        <div>
          <p className="muted" style={{ fontSize: 'var(--step--1)' }}>
            Takip numarası
          </p>
          <p className="tracking-number mono">{formatTrackingNumber(parcel.trackingNumber)}</p>
        </div>
        <div className="button-row">
          <StatusBadge status={parcel.status} label={parcel.statusLabel} />
          {onClose ? (
            <button className="btn btn--ghost btn--sm" type="button" onClick={onClose}>
              Kapat
            </button>
          ) : null}
        </div>
      </div>
      <p className="route">
        {parcel.originCity} › {parcel.destinationCity}
      </p>

      <div className="parties">
        <dl className="party">
          <dt>Gönderen</dt>
          <dd>
            {parcel.sender.name}
            <br />
            <span className="muted">{parcel.sender.phone}</span>
          </dd>
        </dl>
        <dl className="party">
          <dt>Alıcı</dt>
          <dd>
            {parcel.recipient.name}
            <br />
            <span className="muted">{parcel.recipient.phone}</span>
            <br />
            <span className="muted">
              {parcel.recipient.addressLine}, {parcel.recipient.district}/{parcel.recipient.city}
            </span>
          </dd>
        </dl>
      </div>

      <div className="table-scroll">
        <table className="compact-table">
          <thead>
            <tr>
              <th scope="col"> </th>
              <th scope="col">Ağırlık</th>
              <th scope="col">Ölçüler</th>
              <th scope="col">Desi</th>
              <th scope="col">Ücrete esas</th>
            </tr>
          </thead>
          <tbody>
            <MeasurementRow label="Beyan edilen" value={parcel.declared} />
            <MeasurementRow label="Şubede ölçülen" value={parcel.measured} />
          </tbody>
        </table>
      </div>

      <p className="muted" style={{ fontSize: 'var(--step--1)' }}>
        {parcel.currentBranchName ? `Bulunduğu yer: ${parcel.currentBranchName}. ` : parcel.status === 'IN_TRANSIT' || parcel.status === 'RETURNING' ? 'Şu an yolda. ' : null}
        Ödenen tutar: {formatMoney(parcel.paidAmount)}.
        {parcel.deliveryAttempts > 0 ? ` Teslimat denemesi: ${parcel.deliveryAttempts}.` : null}
        {parcel.assignment ? ` Kurye: ${parcel.assignment.courierName} (${parcel.assignment.taskStatus === 'OUT_FOR_DELIVERY' ? 'dağıtımda' : 'atandı, dağıtıma çıkmadı'}).` : null}
        {parcel.holdDeadline && parcel.status === 'DELIVERY_FAILED' ? ` Şubede bekleme süresi ${formatDateTime(parcel.holdDeadline)} tarihinde dolar; alınmazsa paket göndericiye iade edilir.` : null}
      </p>

      <ParcelActions parcel={parcel} />
    </section>
  );
}

function ParcelActions({ parcel }: { parcel: ParcelView }) {
  const { actions } = parcel;
  if (actions.length === 0) {
    return <p className="notice">Bu paket için şu an bu şubede yapılabilecek bir işlem yok.</p>;
  }
  return (
    <div className="stack">
      {actions.includes('ACCEPT') ? <AcceptForm parcel={parcel} /> : null}
      {actions.includes('DEPART') || actions.includes('ARRIVE') ? <MovementButtons parcel={parcel} /> : null}
      {actions.includes('ASSIGN') ? <AssignBar trackingNumbers={[parcel.trackingNumber]} /> : null}
      {actions.includes('HANDOVER') ? <HandoverForm parcel={parcel} /> : null}
    </div>
  );
}

/** Kabul: tartım ve ölçüm girilir; ölçü beyandan yüksekse fark ücreti tahmini gösterilir (FR-16). */
function AcceptForm({ parcel }: { parcel: ParcelView }) {
  const refresh = useRefreshParcels('Paket kabul edildi. Şimdi transfere çıkış kaydı girebilirsiniz.');
  const [form, setForm] = useState({
    weightKg: String(parcel.declared.weightKg).replace('.', ','),
    lengthCm: String(parcel.declared.lengthCm),
    widthCm: String(parcel.declared.widthCm),
    heightCm: String(parcel.declared.heightCm),
  });
  const [collected, setCollected] = useState(false);

  const measured = {
    weightKg: parseNumber(form.weightKg),
    lengthCm: Number(form.lengthCm),
    widthCm: Number(form.widthCm),
    heightCm: Number(form.heightCm),
  };
  const valid =
    measured.weightKg >= 0.1 && measured.weightKg <= 100 && [measured.lengthCm, measured.widthCm, measured.heightCm].every((value) => Number.isInteger(value) && value >= 1 && value <= 200);
  const desi = valid ? Math.round(((measured.lengthCm * measured.widthCm * measured.heightCm) / 3000) * 100) / 100 : 0;
  const chargeable = valid ? Math.max(Math.round(measured.weightKg * 100) / 100, desi) : 0;
  const heavier = valid && chargeable > parcel.declared.chargeableWeight;

  // Ölçülen değerlerle güncel tarifeden fiyat sorulur; fark ücreti tahmini buradan çıkar
  const [debounced, setDebounced] = useState(measured);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(measured), 400);
    return () => clearTimeout(timer);
  }, [form]); // eslint-disable-line react-hooks/exhaustive-deps
  const preview = useQuery({
    queryKey: ['acceptance-preview', parcel.trackingNumber, debounced],
    queryFn: () => api.post<Quote>('/quotes', { originCity: parcel.originCity, destinationCity: parcel.destinationCity, ...debounced }, { auth: false }),
    enabled: heavier,
    staleTime: 60_000,
  });
  const extra = preview.data ? Math.round((preview.data.totalAmount - parcel.paidAmount) * 100) / 100 : null;
  const chargeDue = heavier && extra !== null && extra > 0;

  const accept = useMutation({
    mutationFn: () =>
      api.post<AcceptanceResult>('/dispatch/acceptances', {
        trackingNumber: parcel.trackingNumber,
        ...measured,
        // Fiyat diliminde değişiklik yoksa tahsil edilecek bir tutar da yoktur
        ...(heavier ? { additionalChargeCollected: chargeDue ? collected : true } : {}),
      }),
    onSuccess: () => refresh(),
  });

  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => {
    setForm((current) => ({ ...current, [key]: event.target.value }));
    setCollected(false);
  };
  const canSubmit = valid && !accept.isPending && (!heavier || (extra !== null && (!chargeDue || collected)));

  return (
    <form
      className="stack action-box"
      noValidate
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (canSubmit) accept.mutate();
      }}
    >
      <h3>Paketi kabul et</h3>
      <p className="muted" style={{ fontSize: 'var(--step--1)' }}>
        Paketi tartın ve ölçün, değerleri girin. Beyan edilenden büyükse fark ücretinin tahsil edilmesi gerekir.
      </p>
      <div className="grid-4">
        <Field label="Ağırlık (kg)">{(props) => <input {...props} inputMode="decimal" value={form.weightKg} onChange={set('weightKg')} />}</Field>
        <Field label="En (cm)">{(props) => <input {...props} inputMode="numeric" value={form.lengthCm} onChange={set('lengthCm')} />}</Field>
        <Field label="Boy (cm)">{(props) => <input {...props} inputMode="numeric" value={form.widthCm} onChange={set('widthCm')} />}</Field>
        <Field label="Yükseklik (cm)">{(props) => <input {...props} inputMode="numeric" value={form.heightCm} onChange={set('heightCm')} />}</Field>
      </div>
      {valid ? (
        <p className="muted" style={{ fontSize: 'var(--step--1)' }}>
          Desi {formatNumber(desi)}, ücrete esas değer {formatNumber(chargeable)} (beyan: {formatNumber(parcel.declared.chargeableWeight)}).
        </p>
      ) : (
        <p className="notice notice--warn">Ağırlık 0,1–100 kg, ölçüler 1–200 cm arasında tam sayı olmalıdır.</p>
      )}
      {heavier ? (
        preview.isPending ? (
          <p className="muted">Fark ücreti hesaplanıyor…</p>
        ) : preview.error ? (
          <ErrorNotice error={preview.error} />
        ) : chargeDue ? (
          <div className="notice notice--warn">
            <p>
              Ölçülen paket beyan edilenden büyük. Tahmini fark ücreti: <strong>{formatMoney(extra as number)}</strong>. Kesin tutar, gönderinin oluşturulduğu tarifeye göre hesaplanır.
            </p>
            <label className="check">
              <input type="checkbox" checked={collected} onChange={(event) => setCollected(event.target.checked)} />
              Fark ücretini müşteriden tahsil ettim
            </label>
          </div>
        ) : (
          <p className="notice">Ölçüm beyandan büyük, ancak ücret diliminde değişiklik yok; ek ücret alınmayacak.</p>
        )
      ) : null}
      <ErrorNotice error={accept.error} />
      <button className="btn" type="submit" disabled={!canSubmit}>
        {accept.isPending ? 'Kaydediliyor…' : 'Paketi kabul et'}
      </button>
    </form>
  );
}

// Hangi düğmelerin görüneceğine sunucu karar verir (parcel.actions); arayüz durum kurallarını tekrar etmez.
function MovementButtons({ parcel }: { parcel: ParcelView }) {
  const refresh = useRefreshParcels();
  const move = useMutation({
    mutationFn: (type: 'DEPART' | 'ARRIVE') => api.post<ParcelView>('/dispatch/movements', { trackingNumber: parcel.trackingNumber, type }),
    onSuccess: (_result, type) =>
      refresh(type === 'ARRIVE' ? `${formatTrackingNumber(parcel.trackingNumber)} bu konuma alındı.` : `${formatTrackingNumber(parcel.trackingNumber)} transfere çıkış yaptı.`),
  });
  return (
    <div className="stack action-box">
      <h3>Transfer</h3>
      <div className="button-row">
        {parcel.actions.includes('ARRIVE') ? (
          <button className="btn" type="button" disabled={move.isPending} onClick={() => move.mutate('ARRIVE')}>
            Paket bu konuma ulaştı
          </button>
        ) : null}
        {parcel.actions.includes('DEPART') ? (
          <button className="btn" type="button" disabled={move.isPending} onClick={() => move.mutate('DEPART')}>
            Transfere çıkış yap
          </button>
        ) : null}
      </div>
      <ErrorNotice error={move.error} />
    </div>
  );
}

/** Seçilen paketleri şubedeki bir kuryeye atar (FR-19). */
export function AssignBar({ trackingNumbers, onDone }: { trackingNumbers: string[]; onDone?: () => void }) {
  const refresh = useRefreshParcels();
  const flash = useContext(FlashContext);
  const [courierId, setCourierId] = useState('');
  const couriers = useQuery({ queryKey: ['couriers'], queryFn: () => api.get<Courier[]>('/couriers') });
  const me = useQuery({ queryKey: ['dispatch', 'me'], queryFn: () => api.get<{ branch: { id: string } }>('/dispatch/me') });
  const mine = (couriers.data ?? []).filter((courier) => courier.active && courier.branchId === me.data?.branch.id);
  const assign = useMutation({
    mutationFn: () => api.post<AssignmentResult>('/dispatch/assignments', { courierId, trackingNumbers }),
    onSuccess: async (result) => {
      const courierName = mine.find((courier) => courier.id === courierId)?.fullName ?? 'Kurye';
      const parts: string[] = [];
      if (result.assigned.length > 0) {
        parts.push(`${result.assigned.length} paket ${courierName} kuryesine atandı. Kurye, dağıtıma çıkışı kendi ekranından başlatır; paketler listede kurye adıyla görünür.`);
      }
      if (result.skipped.length > 0) {
        parts.push(`Atanamayan paketler: ${result.skipped.map((item) => `${formatTrackingNumber(item.trackingNumber)} (${item.message})`).join('; ')}.`);
      }
      flash(parts.join(' '), result.assigned.length > 0 ? 'ok' : 'warn');
      await refresh();
      if (result.assigned.length > 0) setCourierId('');
      onDone?.();
    },
  });
  return (
    <div className="stack action-box">
      <h3>Kuryeye ata</h3>
      {couriers.isSuccess && me.isSuccess && mine.length === 0 ? (
        <p className="notice notice--warn">Bu şubeye bağlı kurye yok. Kurye hesabını yönetici oluşturabilir.</p>
      ) : (
        <div className="inline-form">
          <Field label="Kurye">
            {(props) => (
              <select {...props} value={courierId} onChange={(event) => setCourierId(event.target.value)}>
                <option value="">Kurye seçin</option>
                {mine.map((courier) => (
                  <option key={courier.id} value={courier.id}>
                    {courier.fullName} (kapasite {courier.capacityDesi} desi)
                  </option>
                ))}
              </select>
            )}
          </Field>
          <button className="btn" type="button" disabled={!courierId || trackingNumbers.length === 0 || assign.isPending} onClick={() => assign.mutate()}>
            {assign.isPending ? 'Atanıyor…' : `${trackingNumbers.length} paketi ata`}
          </button>
        </div>
      )}
      <ErrorNotice error={assign.error} />
    </div>
  );
}

/** Şubede teslim: kimlikteki ad soyad paket kaydıyla karşılaştırılır (FR-24). */
function HandoverForm({ parcel }: { parcel: ParcelView }) {
  const refresh = useRefreshParcels(parcel.status === 'RETURNING' ? 'Paket göndericiye teslim edildi.' : 'Paket alıcıya teslim edildi.');
  const [idName, setIdName] = useState('');
  const returning = parcel.status === 'RETURNING';
  const handover = useMutation({
    mutationFn: () => api.post<ParcelView>('/dispatch/handovers', { trackingNumber: parcel.trackingNumber, idName: idName.trim() }),
    onSuccess: () => refresh(),
  });
  return (
    <form
      className="stack action-box"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (idName.trim().length >= 2) handover.mutate();
      }}
    >
      <h3>{returning ? 'Göndericiye teslim et' : 'Şubeden teslim et'}</h3>
      <p className="muted" style={{ fontSize: 'var(--step--1)' }}>
        {returning ? 'Paketi teslim alan kişinin kimliğini kontrol edin; ad soyad gönderici bilgisiyle aynı olmalıdır.' : 'Alıcının kimliğini kontrol edin; ad soyad alıcı bilgisiyle aynı olmalıdır.'}
      </p>
      <div className="inline-form">
        <Field label="Kimlikteki ad soyad">{(props) => <input {...props} value={idName} onChange={(event) => setIdName(event.target.value)} autoComplete="off" />}</Field>
        <button className="btn" type="submit" disabled={idName.trim().length < 2 || handover.isPending}>
          {handover.isPending ? 'Kaydediliyor…' : 'Kimliği doğrulandı, teslim et'}
        </button>
      </div>
      <ErrorNotice error={handover.error} />
    </form>
  );
}
