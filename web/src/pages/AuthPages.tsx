import { FormEvent, lazy, Suspense, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { ErrorNotice, Field } from '../components/ui';
import { useAuth } from '../lib/auth';
import { EMAIL_ERROR, isValidEmail } from '../lib/validate';
import { HOME_BY_ROLE } from '../lib/roles';
import type { User } from '../lib/types';

// DEMO ARACI: yalnızca VITE_DEV_QUICK_LOGIN=true ile derlenince pakete girer (bkz. DevQuickLogin.tsx).
const DevQuickLogin = import.meta.env.VITE_DEV_QUICK_LOGIN === 'true' ? lazy(() => import('../components/DevQuickLogin')) : null;

function homeFor(user: User, from?: string): string {
  if (from && from !== '/giris' && from !== '/kayit') return from;
  return HOME_BY_ROLE[user.role];
}

export function LoginPage() {
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const from = (useLocation().state as { from?: string } | null)?.from;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState(false);

  if (user) return <Navigate to={homeFor(user, from)} replace />;

  // Hem form hem hızlı giriş düğmeleri bu işlevi kullanır.
  const signIn = async (address: string, secret: string) => {
    setPending(true);
    setError(null);
    try {
      navigate(homeFor(await login(address, secret), from), { replace: true });
    } catch (caught) {
      setError(caught);
    } finally {
      setPending(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void signIn(email, password);
  };

  const quickSignIn = (address: string, secret: string) => {
    setEmail(address);
    setPassword(secret);
    void signIn(address, secret);
  };

  return (
    <>
      <div className="auth-stage">
      <div className="page-head">
        <div>
          <h1>Giriş yap</h1>
          <p className="muted">Gönderilerinizi görmek ve yeni gönderi oluşturmak için hesabınıza giriş yapın.</p>
        </div>
      </div>
      <section className="auth">
      <div className="label">
        <form className="label__section stack" onSubmit={submit}>
          <Field label="E-posta">{(props) => <input {...props} type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />}</Field>
          <Field label="Şifre">
            {(props) => <input {...props} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />}
          </Field>
          <ErrorNotice error={error} />
          <button className="btn btn--block" type="submit" disabled={pending}>
            {pending ? 'Giriş yapılıyor…' : 'Giriş yap'}
          </button>
          <p className="muted">
            Hesabınız yok mu? <Link to="/kayit">Hesap oluştur</Link>
          </p>
        </form>
      </div>
      </section>
      </div>
      {DevQuickLogin ? (
        <div className="auth-dev">
          <Suspense fallback={null}>
            <DevQuickLogin disabled={pending} onPick={quickSignIn} />
          </Suspense>
        </div>
      ) : null}
    </>
  );
}

export function RegisterPage() {
  const { user, register } = useAuth();
  const navigate = useNavigate();
  const [form, setForm] = useState({ fullName: '', email: '', phone: '', password: '' });
  const [errors, setErrors] = useState<Partial<Record<keyof typeof form, string>>>({});
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState(false);

  if (user) return <Navigate to={homeFor(user)} replace />;

  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => setForm((current) => ({ ...current, [key]: event.target.value }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const found: typeof errors = {};
    if (form.fullName.trim().length < 2) found.fullName = 'Ad soyad en az 2 karakter olmalıdır.';
    if (!isValidEmail(form.email)) found.email = EMAIL_ERROR;
    const phone = form.phone.replace(/[\s()-]/g, '');
    if (phone && !/^\+?[0-9]{10,15}$/.test(phone)) found.phone = 'Telefon numarası 10–15 haneli olmalıdır, örneğin 05551112233.';
    if (form.password.length < 8) found.password = 'Şifre en az 8 karakter olmalıdır.';
    setErrors(found);
    if (Object.keys(found).length) return;

    setPending(true);
    setError(null);
    try {
      await register({ fullName: form.fullName.trim(), email: form.email, password: form.password, ...(phone ? { phone } : {}) });
      navigate('/gonderiler/yeni', { replace: true });
    } catch (caught) {
      setError(caught);
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <div className="auth-stage">
      <div className="page-head">
        <div>
          <h1>Hesap oluştur</h1>
          <p className="muted">Gönderi oluşturmak ve paketlerinizi takip etmek için birkaç bilgi yeterli.</p>
        </div>
      </div>
      <section className="auth">
      <div className="label">
        <form className="label__section stack" onSubmit={submit} noValidate>
          <Field label="Ad soyad" error={errors.fullName}>
            {(props) => <input {...props} autoComplete="name" value={form.fullName} onChange={set('fullName')} />}
          </Field>
          <Field label="E-posta" error={errors.email}>
            {(props) => <input {...props} type="email" autoComplete="email" value={form.email} onChange={set('email')} />}
          </Field>
          <Field label="Telefon (isteğe bağlı)" error={errors.phone} hint="Kurye gerektiğinde bu numaradan size ulaşır">
            {(props) => <input {...props} type="tel" autoComplete="tel" value={form.phone} onChange={set('phone')} />}
          </Field>
          <Field label="Şifre" error={errors.password} hint="En az 8 karakter">
            {(props) => <input {...props} type="password" autoComplete="new-password" value={form.password} onChange={set('password')} />}
          </Field>
          <ErrorNotice error={error} />
          <button className="btn btn--block" type="submit" disabled={pending}>
            {pending ? 'Hesap oluşturuluyor…' : 'Hesap oluştur'}
          </button>
          <p className="muted">
            Zaten hesabınız var mı? <Link to="/giris">Giriş yap</Link>
          </p>
        </form>
      </div>
      </section>
      </div>
    </>
  );
}
