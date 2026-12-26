import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { RoutePanel } from '../components/RoutePanel';
import { ErrorNotice, Field, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { formatDateTime, formatNumber, formatTrackingNumber } from '../lib/format';
import { FAILURE_REASON_OPTIONS, RELATIONSHIP_OPTIONS } from '../lib/roles';
import type { MeView, RouteView, TaskView } from '../lib/types';

/** Kurye ekranı: atanan paketler, dağıtıma çıkış, adreste teslim ve teslim edilemedi kaydı (FR-20 – FR-23). */
export function CourierPage() {
  const client = useQueryClient();
  const me = useQuery({ queryKey: ['dispatch', 'me'], queryFn: () => api.get<MeView>('/dispatch/me') });
  const tasks = useQuery({ queryKey: ['courier-tasks'], queryFn: () => api.get<TaskView[]>('/courier/tasks'), refetchInterval: 15_000 });
  const start = useMutation({
    mutationFn: () => api.post<TaskView[]>('/courier/tasks/start'),
    onSuccess: () => client.invalidateQueries({ queryKey: ['courier-tasks'] }),
  });

  const plan = useMutation({
    mutationFn: () => api.post<RouteView>('/courier/tasks/route'),
    onSuccess: (result) => {
      setRoute(result);
      void client.invalidateQueries({ queryKey: ['courier-tasks'] });
    },
  });
  const [route, setRoute] = useState<RouteView | null>(null);

  // Hesaplanmış rota varsa, bir paket teslim edildiğinde ya da edilemediğinde harita ve sıra kendiliğinden yenilenir
  const openTaskCount = tasks.data?.filter((task) => task.status === 'ASSIGNED' || task.status === 'OUT_FOR_DELIVERY').length ?? 0;
  const onTaskFinished = () => {
    if (!route) return;
    if (openTaskCount <= 1) setRoute(null);
    else plan.mutate();
  };

  // Rota yeniden hesaplanırken bile biten paketin durağı hemen listeden ve haritadan kalkar
  const visibleRoute = useMemo(() => {
    if (!route || !tasks.data) return route;
    const open = new Set(tasks.data.filter((task) => task.status === 'ASSIGNED' || task.status === 'OUT_FOR_DELIVERY').map((task) => task.id));
    const stops = route.stops.filter((stop) => open.has(stop.taskId));
    return stops.length === route.stops.length ? route : { ...route, stops };
  }, [route, tasks.data]);

  if (me.isPending || tasks.isPending) return <Spinner />;
  if (me.error) return <ErrorNotice error={me.error} />;
  if (tasks.error) return <ErrorNotice error={tasks.error} />;

  // Sunucudaki sıra, son rota hesabındaki sayıdır; biten paketler yüzünden 9, 10 gibi boşluklu kalabilir. Gösterimde
  // açık paketler kendi aralarındaki sıraya göre 1'den başlayarak yeniden numaralanır.
  const stopNumbers = new Map(
    tasks.data
      .filter((task) => task.routeSequence !== null)
      .sort((a, b) => (a.routeSequence as number) - (b.routeSequence as number))
      .map((task, index) => [task.id, index + 1] as const),
  );
  const assigned = tasks.data.filter((task) => task.status === 'ASSIGNED');
  const active = tasks.data.filter((task) => task.status === 'OUT_FOR_DELIVERY');
  const load = tasks.data.reduce((sum, task) => sum + task.desi, 0);

  return (
    <>
      <div className="page-head">
        <div>
          <h1 style={{ fontSize: 'var(--step-5)' }}>Dağıtım</h1>
          <p className="muted">
            {me.data.branch.name}, {me.data.branch.city}. Merhaba {me.data.fullName}. Araç yükü: {formatNumber(load)} / {me.data.capacityDesi} desi.
          </p>
        </div>
        <div className="button-row">
          {assigned.length + active.length > 0 ? (
            <button className="btn btn--ghost" type="button" disabled={plan.isPending} onClick={() => plan.mutate()}>
              {plan.isPending ? 'Hesaplanıyor…' : route ? 'Rotayı yeniden hesapla' : 'Rotayı hesapla'}
            </button>
          ) : null}
          {assigned.length > 0 ? (
            <button className="btn" type="button" disabled={start.isPending} onClick={() => start.mutate()}>
              {start.isPending ? 'Başlatılıyor…' : `Dağıtıma çık (${assigned.length} paket)`}
            </button>
          ) : null}
        </div>
      </div>
      <ErrorNotice error={start.error} />
      <ErrorNotice error={plan.error} />

      <div className="stack stack--sections">
      {visibleRoute && assigned.length + active.length > 0 ? <RoutePanel route={visibleRoute} updating={plan.isPending} /> : null}
      {tasks.data.length === 0 ? (
        <div className="empty">
          <h2 style={{ fontSize: 'var(--step-2)' }}>Şu an size atanmış paket yok</h2>
          <p className="muted">Şube personeli paket atadığında burada görünür. Liste kendiliğinden yenilenir.</p>
        </div>
      ) : null}

      {active.length > 0 ? (
        <section className="stack" aria-labelledby="active-title">
          <h2 id="active-title" style={{ fontSize: 'var(--step-2)' }}>
            Dağıtımdaki paketler
          </h2>
          {active.map((task) => (
            <TaskCard key={task.id} task={task} stopNumber={stopNumbers.get(task.id) ?? null} onFinished={onTaskFinished} />
          ))}
        </section>
      ) : null}

      {assigned.length > 0 ? (
        <section className="stack" aria-labelledby="assigned-title">
          <h2 id="assigned-title" style={{ fontSize: 'var(--step-2)' }}>
            Dağıtıma çıkmayı bekleyenler
          </h2>
          {assigned.map((task) => (
            <TaskCard key={task.id} task={task} stopNumber={stopNumbers.get(task.id) ?? null} onFinished={onTaskFinished} />
          ))}
        </section>
      ) : null}
      </div>
    </>
  );
}

// Tek bir teslimat görevinin kartı: teslim ettim / teslim edilemedi formları burada açılır.
function TaskCard({ task, stopNumber, onFinished }: { task: TaskView; stopNumber: number | null; onFinished: () => void }) {
  const client = useQueryClient();
  const [mode, setMode] = useState<'deliver' | 'fail' | null>(null);
  // Teslim alan kişi varsayılan olarak alıcının adıdır; başka biri aldıysa kurye değiştirir.
  const [receivedBy, setReceivedBy] = useState(task.recipient.name);
  const [relationship, setRelationship] = useState<string>('SELF');
  const [reason, setReason] = useState<string>('RECIPIENT_ABSENT');
  const done = () => {
    onFinished();
    return client.invalidateQueries({ queryKey: ['courier-tasks'] });
  };

  const deliver = useMutation({
    mutationFn: () => api.post(`/courier/tasks/${task.id}/deliver`, { receivedBy: receivedBy.trim(), relationship }),
    onSuccess: done,
  });
  const fail = useMutation({
    mutationFn: () => api.post(`/courier/tasks/${task.id}/fail`, { reason }),
    onSuccess: done,
  });

  return (
    <article className="panel stack task">
      <div className="track-head">
        <div>
          <p className="mono">
            {stopNumber ? <span className="seq-chip">{stopNumber}. durak</span> : null}
            {formatTrackingNumber(task.trackingNumber)}
          </p>
          <p className="muted" style={{ fontSize: 'var(--step--1)' }}>
            {task.attemptNumber}. deneme, {formatNumber(task.desi)} desi
            {task.startedAt ? `, ${formatDateTime(task.startedAt)} tarihinde dağıtıma çıkıldı` : null}
          </p>
        </div>
        <span className={`badge badge--${task.status === 'ASSIGNED' ? 'waiting' : 'progress'}`}>{task.status === 'ASSIGNED' ? 'Çıkış bekliyor' : 'Dağıtımda'}</span>
      </div>
      <p>
        <strong>{task.recipient.name}</strong>
        <br />
        {task.recipient.addressLine}, {task.recipient.district}/{task.recipient.city}
        <br />
        <a href={`tel:${task.recipient.phone}`}>{task.recipient.phone}</a>
      </p>

      {task.status === 'OUT_FOR_DELIVERY' ? (
        mode === null ? (
          <div className="button-row">
            <button className="btn" type="button" onClick={() => setMode('deliver')}>
              Teslim ettim
            </button>
            <button className="btn btn--ghost" type="button" onClick={() => setMode('fail')}>
              Teslim edemedim
            </button>
          </div>
        ) : mode === 'deliver' ? (
          <form
            className="stack action-box"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (receivedBy.trim().length >= 2) deliver.mutate();
            }}
          >
            <h3>Teslim bilgisi</h3>
            <div className="grid-2">
              <Field label="Teslim alanın adı soyadı">{(props) => <input {...props} value={receivedBy} onChange={(event) => setReceivedBy(event.target.value)} />}</Field>
              <Field label="Alıcıya yakınlığı">
                {(props) => (
                  <select {...props} value={relationship} onChange={(event) => setRelationship(event.target.value)}>
                    {RELATIONSHIP_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            </div>
            <ErrorNotice error={deliver.error} />
            <div className="button-row">
              <button className="btn" type="submit" disabled={receivedBy.trim().length < 2 || deliver.isPending}>
                {deliver.isPending ? 'Kaydediliyor…' : 'Teslimi kaydet'}
              </button>
              <button className="btn btn--ghost" type="button" onClick={() => setMode(null)}>
                Vazgeç
              </button>
            </div>
          </form>
        ) : (
          <div className="stack action-box">
            <h3>Teslim edilememe nedeni</h3>
            <Field label="Neden">
              {(props) => (
                <select {...props} value={reason} onChange={(event) => setReason(event.target.value)}>
                  {FAILURE_REASON_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <p className="muted" style={{ fontSize: 'var(--step--1)' }}>
              Paket şubeye geri alınır. İlk denemede şubede yeniden atanabilir; alıcı reddederse ya da deneme hakkı biterse iade süreci başlar.
            </p>
            <ErrorNotice error={fail.error} />
            <div className="button-row">
              <button className="btn" type="button" disabled={fail.isPending} onClick={() => fail.mutate()}>
                {fail.isPending ? 'Kaydediliyor…' : 'Kaydı gönder'}
              </button>
              <button className="btn btn--ghost" type="button" onClick={() => setMode(null)}>
                Vazgeç
              </button>
            </div>
          </div>
        )
      ) : null}
    </article>
  );
}
