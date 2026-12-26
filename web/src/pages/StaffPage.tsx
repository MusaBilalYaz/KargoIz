import { useQuery } from '@tanstack/react-query';
import { FormEvent, useEffect, useState } from 'react';
import { AssignBar, FlashContext, FlashTone, ParcelPanel } from '../components/ParcelPanel';
import { ErrorNotice, Field, Spinner, StatusBadge } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { formatDate, formatTrackingNumber } from '../lib/format';
import type { MeView, ParcelView } from '../lib/types';

const normalize = (value: string) => value.replace(/[\s-]/g, '').toUpperCase();

/** Şube personeli ve transfer merkezi personeli ekranı (FR-16 – FR-19, FR-24). */
export function StaffPage() {
  const [input, setInput] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [formError, setFormError] = useState<string>();
  const [checked, setChecked] = useState<string[]>([]);
  const [flash, setFlash] = useState<{ message: string; tone: FlashTone }>();

  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(undefined), 12_000);
    return () => clearTimeout(timer);
  }, [flash]);

  const me = useQuery({ queryKey: ['dispatch', 'me'], queryFn: () => api.get<MeView>('/dispatch/me') });
  const here = useQuery({ queryKey: ['parcels', 'here'], queryFn: () => api.get<ParcelView[]>('/dispatch/parcels'), refetchInterval: 15_000 });
  const incoming = useQuery({ queryKey: ['parcels', 'incoming'], queryFn: () => api.get<ParcelView[]>('/dispatch/parcels?scope=incoming'), refetchInterval: 15_000 });
  const parcel = useQuery({
    queryKey: ['parcel', selected],
    queryFn: () => api.get<ParcelView>(`/dispatch/parcels/${selected}`),
    enabled: Boolean(selected),
    retry: (count, error) => !(error instanceof ApiError && error.status >= 400 && error.status < 500) && count < 2,
  });

  const open = (trackingNumber: string) => {
    setSelected(trackingNumber);
    setInput(formatTrackingNumber(trackingNumber));
    setFormError(undefined);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = normalize(input);
    if (!/^KT[0-9]{12}$/.test(value)) {
      setFormError('Takip numarası KT ile başlar ve 12 rakamdan oluşur.');
      return;
    }
    open(value);
  };

  if (me.isPending) return <Spinner />;
  if (me.error) return <ErrorNotice error={me.error} />;
  const { branch } = me.data;
  const assignable = (here.data ?? []).filter((item) => item.actions.includes('ASSIGN'));
  const toggle = (trackingNumber: string) => setChecked((current) => (current.includes(trackingNumber) ? current.filter((item) => item !== trackingNumber) : [...current, trackingNumber]));
  const checkedAssignable = checked.filter((trackingNumber) => assignable.some((item) => item.trackingNumber === trackingNumber));
  const toggleAll = () => setChecked(checkedAssignable.length === assignable.length ? [] : assignable.map((item) => item.trackingNumber));

  return (
    <FlashContext.Provider value={(message, tone = 'ok') => setFlash({ message, tone })}>
      <div className="page-head">
        <div>
          <h1 style={{ fontSize: 'var(--step-5)' }}>{branch.type === 'HUB' ? 'Transfer merkezi' : 'Şube işlemleri'}</h1>
          <p className="muted">
            {branch.name}, {branch.city}. Merhaba {me.data.fullName}.
          </p>
        </div>
      </div>

      {flash ? (
        <p className={`notice notice--${flash.tone} flash`} role="status">
          {flash.message}
        </p>
      ) : null}

      <form className="track-form" onSubmit={submit} noValidate>
        <Field label="Takip numarasıyla paket bul" error={formError}>
          {(props) => <input {...props} value={input} onChange={(event) => setInput(event.target.value)} placeholder="KT 1234 5678 9012" autoComplete="off" spellCheck={false} />}
        </Field>
        <button className="btn" type="submit">
          Paketi getir
        </button>
      </form>

      {selected ? (
        parcel.isPending ? (
          <Spinner label="Paket aranıyor" />
        ) : parcel.error ? (
          <ErrorNotice error={parcel.error} />
        ) : (
          <ParcelPanel
            parcel={parcel.data}
            onClose={() => {
              setSelected(null);
              setInput('');
            }}
          />
        )
      ) : (
        <p className="muted">Kabul, transfer veya teslim işlemi için takip numarasını girin ya da aşağıdaki listelerden bir paket seçin. Kuryeye atamak için listeden birden fazla paketi işaretleyebilirsiniz.</p>
      )}

      <div className="two-col">
        <section className="stack" aria-labelledby="here-title">
          <h2 id="here-title" style={{ fontSize: 'var(--step-2)' }}>
            Bu konumdaki paketler
          </h2>
          {here.isPending ? (
            <Spinner />
          ) : here.error ? (
            <ErrorNotice error={here.error} />
          ) : here.data.length === 0 ? (
            <p className="muted">Şu an bu konumda paket yok.</p>
          ) : (
            <ParcelTable parcels={here.data} onOpen={open} checked={checked} onToggle={toggle} onToggleAll={toggleAll} />
          )}
          {checkedAssignable.length > 0 ? <AssignBar trackingNumbers={checkedAssignable} onDone={() => setChecked([])} /> : null}
        </section>

        <section className="stack" aria-labelledby="incoming-title">
          <h2 id="incoming-title" style={{ fontSize: 'var(--step-2)' }}>
            Bu konuma doğru yoldakiler
          </h2>
          {incoming.isPending ? (
            <Spinner />
          ) : incoming.error ? (
            <ErrorNotice error={incoming.error} />
          ) : incoming.data.length === 0 ? (
            <p className="muted">Yolda bekleyen paket yok.</p>
          ) : (
            <ParcelTable parcels={incoming.data} onOpen={open} />
          )}
        </section>
      </div>
    </FlashContext.Provider>
  );
}

function ParcelTable({
  parcels,
  onOpen,
  checked,
  onToggle,
  onToggleAll,
}: {
  parcels: ParcelView[];
  onOpen: (trackingNumber: string) => void;
  checked?: string[];
  onToggle?: (trackingNumber: string) => void;
  onToggleAll?: () => void;
}) {
  const assignableCount = parcels.filter((item) => item.actions.includes('ASSIGN')).length;
  const checkedCount = parcels.filter((item) => checked?.includes(item.trackingNumber)).length;
  return (
    <div className="table-scroll">
      <table className="compact-table compact-table--rows">
        <thead>
          <tr>
            {onToggle ? (
              <th scope="col">
                {assignableCount > 1 && onToggleAll ? (
                  <input type="checkbox" aria-label="Kuryeye atanabilir tüm paketleri seç" checked={checkedCount === assignableCount} onChange={onToggleAll} />
                ) : (
                  <span className="visually-hidden">Seç</span>
                )}
              </th>
            ) : null}
            <th scope="col">Paket</th>
            <th scope="col">Durum</th>
            <th scope="col">
              <span className="visually-hidden">İşlem</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {parcels.map((item) => (
            <tr key={item.shipmentId}>
              {onToggle ? (
                <td>
                  {item.actions.includes('ASSIGN') ? (
                    <input type="checkbox" aria-label={`${item.trackingNumber} paketini seç`} checked={checked?.includes(item.trackingNumber) ?? false} onChange={() => onToggle(item.trackingNumber)} />
                  ) : null}
                </td>
              ) : null}
              <td>
                <span className="mono">{formatTrackingNumber(item.trackingNumber)}</span>
                <div className="muted" style={{ fontSize: 'var(--step--1)' }}>
                  {item.originCity} › {item.destinationCity}
                  {item.holdDeadline && item.status === 'DELIVERY_FAILED' ? `, bekleme sonu ${formatDate(item.holdDeadline)}` : null}
                </div>
              </td>
              <td>
                <StatusBadge status={item.status} label={item.statusLabel} />
                {item.assignment ? (
                  <div className="muted" style={{ fontSize: 'var(--step--1)', marginTop: 4 }}>
                    Kurye: {item.assignment.courierName}
                    {item.assignment.taskStatus === 'OUT_FOR_DELIVERY' ? ' (dağıtımda)' : ' (atandı)'}
                  </div>
                ) : null}
              </td>
              <td className="num">
                <button className="btn btn--ghost btn--sm" type="button" onClick={() => onOpen(item.trackingNumber)}>
                  İşlem yap
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
