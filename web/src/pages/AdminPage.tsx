import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { AdminTabs } from '../components/AdminTabs';
import { ErrorNotice, Field, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { isValidEmail } from '../lib/validate';
import type { Branch, Courier, StaffMember, User } from '../lib/types';

/** Yönetici ekranı: şubeler, personel ve kurye hesapları (FR-15). */
export function AdminPage() {
  const branches = useQuery({ queryKey: ['branches'], queryFn: () => api.get<Branch[]>('/branches') });
  const staff = useQuery({ queryKey: ['staff-members'], queryFn: () => api.get<StaffMember[]>('/staff-members') });
  const couriers = useQuery({ queryKey: ['couriers'], queryFn: () => api.get<Courier[]>('/couriers') });

  return (
    <>
      <div className="page-head">
        <div>
          <h1 style={{ fontSize: 'var(--step-5)' }}>Yönetim</h1>
          <p className="muted">Şubeleri, transfer merkezlerini ve şube çalışanlarını buradan tanımlayın.</p>
        </div>
      </div>
      <AdminTabs />

      {branches.isPending ? (
        <Spinner />
      ) : branches.error ? (
        <ErrorNotice error={branches.error} />
      ) : (
        <div className="two-col two-col--even">
          <div className="stack">
            <BranchList branches={branches.data} />
            <BranchForm />
          </div>
          <div className="stack">
            <AccountForm branches={branches.data} />
            <PeopleList branches={branches.data} staff={staff.data ?? []} couriers={couriers.data ?? []} />
          </div>
        </div>
      )}
    </>
  );
}

// Etkin/pasif düğmesi şubeyi siler değil yalnızca devre dışı bırakır; geçmiş kayıtlar bozulmaz.
function BranchList({ branches }: { branches: Branch[] }) {
  const client = useQueryClient();
  const toggle = useMutation({
    mutationFn: (branch: Branch) => api.post<Branch>(`/branches/${branch.id}/active`, { active: !branch.active }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['branches'] }),
  });
  return (
    <section className="panel stack">
      <h2 style={{ fontSize: 'var(--step-2)' }}>Şubeler ve transfer merkezleri</h2>
      {branches.length === 0 ? (
        <p className="muted">Henüz tanımlı şube yok. Aşağıdaki formla ilk şubeyi ekleyin.</p>
      ) : (
        <div className="table-scroll">
          <table className="compact-table compact-table--rows">
            <thead>
              <tr>
                <th scope="col">Ad</th>
                <th scope="col">Tür</th>
                <th scope="col">Şehir</th>
                <th scope="col">
                  <span className="visually-hidden">İşlem</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {branches.map((branch) => (
                <tr key={branch.id}>
                  <td>
                    {branch.name}
                    <div className="muted mono" style={{ fontSize: 'var(--step--1)' }}>
                      {branch.code}
                    </div>
                  </td>
                  <td>{branch.type === 'HUB' ? 'Transfer merkezi' : 'Şube'}</td>
                  <td>{branch.city}</td>
                  <td className="num">
                    <button className="btn btn--ghost btn--sm" type="button" disabled={toggle.isPending} onClick={() => toggle.mutate(branch)}>
                      {branch.active ? 'Pasifleştir' : 'Etkinleştir'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ErrorNotice error={toggle.error} />
    </section>
  );
}

// Yeni şube formu. Kısa kodun benzersizliğini ve ayrıntılı doğrulamayı sunucu yapar; burada yalnızca boş gönderim engellenir.
function BranchForm() {
  const client = useQueryClient();
  const empty = { code: '', name: '', type: 'BRANCH', city: '', address: '' };
  const [form, setForm] = useState(empty);
  const create = useMutation({
    mutationFn: () => api.post<Branch>('/branches', { ...form, code: form.code.trim(), name: form.name.trim(), city: form.city.trim(), address: form.address.trim() }),
    onSuccess: async () => {
      setForm(empty);
      await client.invalidateQueries({ queryKey: ['branches'] });
    },
  });
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => setForm((current) => ({ ...current, [key]: event.target.value }));
  const complete = form.code.trim().length >= 2 && form.name.trim().length >= 2 && form.city.trim().length >= 2 && form.address.trim().length >= 5;
  return (
    <form
      className="panel stack"
      noValidate
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (complete) create.mutate();
      }}
    >
      <h2 style={{ fontSize: 'var(--step-2)' }}>Yeni şube veya merkez</h2>
      <div className="grid-2">
        <Field label="Ad">{(props) => <input {...props} value={form.name} onChange={set('name')} placeholder="Kadıköy Şubesi" />}</Field>
        <Field label="Kısa kod" hint="Örnek: IST-KDK">
          {(props) => <input {...props} value={form.code} onChange={set('code')} placeholder="IST-KDK" />}
        </Field>
      </div>
      <div className="grid-2">
        <Field label="Tür">
          {(props) => (
            <select {...props} value={form.type} onChange={set('type')}>
              <option value="BRANCH">Şube (kabul ve teslim)</option>
              <option value="HUB">Transfer merkezi</option>
            </select>
          )}
        </Field>
        <Field label="Şehir">{(props) => <input {...props} value={form.city} onChange={set('city')} placeholder="İstanbul" />}</Field>
      </div>
      <Field label="Adres">{(props) => <input {...props} value={form.address} onChange={set('address')} />}</Field>
      <ErrorNotice error={create.error} />
      {create.isSuccess ? (
        <p className="notice notice--ok" role="status">
          Şube kaydedildi.
        </p>
      ) : null}
      <button className="btn" type="submit" disabled={!complete || create.isPending}>
        {create.isPending ? 'Kaydediliyor…' : 'Şubeyi kaydet'}
      </button>
    </form>
  );
}

/** Kimlik servisinde hesabı açar, ardından Şube ve Kurye servisinde şubeye bağlar. */
function AccountForm({ branches }: { branches: Branch[] }) {
  const client = useQueryClient();
  const empty = { fullName: '', email: '', password: '', role: 'staff', branchId: '' };
  const [form, setForm] = useState(empty);
  const [created, setCreated] = useState<string>();
  const eligible = branches.filter((branch) => branch.active && (form.role === 'staff' || branch.type === 'BRANCH'));

  const create = useMutation({
    mutationFn: async () => {
      const user = await api.post<User>('/users', { email: form.email.trim(), password: form.password, fullName: form.fullName.trim(), role: form.role });
      const binding = { userId: user.id, fullName: user.fullName, branchId: form.branchId };
      await api.post(form.role === 'courier' ? '/couriers' : '/staff-members', binding);
      return user;
    },
    onSuccess: async (user) => {
      setCreated(`${user.fullName} için ${form.role === 'courier' ? 'kurye' : 'personel'} hesabı oluşturuldu ve şubeye bağlandı.`);
      setForm(empty);
      await Promise.all([client.invalidateQueries({ queryKey: ['staff-members'] }), client.invalidateQueries({ queryKey: ['couriers'] })]);
    },
  });
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => {
    setCreated(undefined);
    setForm((current) => ({ ...current, [key]: event.target.value, ...(key === 'role' ? { branchId: '' } : {}) }));
  };
  const complete = form.fullName.trim().length >= 2 && isValidEmail(form.email.trim()) && form.password.length >= 8 && form.branchId !== '';

  return (
    <form
      className="panel stack"
      noValidate
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (complete) create.mutate();
      }}
    >
      <h2 style={{ fontSize: 'var(--step-2)' }}>Personel veya kurye hesabı oluştur</h2>
      <div className="grid-2">
        <Field label="Ad soyad">{(props) => <input {...props} value={form.fullName} onChange={set('fullName')} autoComplete="off" />}</Field>
        <Field label="Görev">
          {(props) => (
            <select {...props} value={form.role} onChange={set('role')}>
              <option value="staff">Şube veya merkez personeli</option>
              <option value="courier">Kurye</option>
            </select>
          )}
        </Field>
      </div>
      <div className="grid-2">
        <Field label="E-posta">{(props) => <input {...props} type="email" value={form.email} onChange={set('email')} autoComplete="off" />}</Field>
        <Field label="Geçici şifre" hint="En az 8 karakter">
          {(props) => <input {...props} type="password" value={form.password} onChange={set('password')} autoComplete="new-password" />}
        </Field>
      </div>
      <Field label="Bağlı olduğu şube">
        {(props) => (
          <select {...props} value={form.branchId} onChange={set('branchId')}>
            <option value="">Şube seçin</option>
            {eligible.map((branch) => (
              <option key={branch.id} value={branch.id}>
                {branch.name} ({branch.city})
              </option>
            ))}
          </select>
        )}
      </Field>
      <ErrorNotice error={create.error} />
      {created ? (
        <p className="notice notice--ok" role="status">
          {created}
        </p>
      ) : null}
      <button className="btn" type="submit" disabled={!complete || create.isPending}>
        {create.isPending ? 'Oluşturuluyor…' : 'Hesabı oluştur'}
      </button>
    </form>
  );
}

// Personel ve kuryeler tek tabloda gösterilir; şube adı kimlikten bulunur.
function PeopleList({ branches, staff, couriers }: { branches: Branch[]; staff: StaffMember[]; couriers: Courier[] }) {
  const nameOf = (id: string) => branches.find((branch) => branch.id === id)?.name ?? '—';
  if (staff.length + couriers.length === 0) return null;
  return (
    <section className="panel stack">
      <h2 style={{ fontSize: 'var(--step-2)' }}>Çalışanlar</h2>
      <div className="table-scroll">
        <table className="compact-table compact-table--rows">
          <thead>
            <tr>
              <th scope="col">Ad soyad</th>
              <th scope="col">Görev</th>
              <th scope="col">Şube</th>
            </tr>
          </thead>
          <tbody>
            {staff.map((person) => (
              <tr key={person.userId}>
                <td>{person.fullName}</td>
                <td>Personel</td>
                <td>{nameOf(person.branchId)}</td>
              </tr>
            ))}
            {couriers.map((person) => (
              <tr key={person.userId}>
                <td>{person.fullName}</td>
                <td>Kurye</td>
                <td>{nameOf(person.branchId)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
