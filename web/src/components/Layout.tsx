import { ReactNode, useState } from 'react';
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useAuth } from '../lib/auth';
import { applyTheme, currentTheme, Theme } from '../lib/theme';
import { ROLE_LABELS } from '../lib/roles';
import type { Role } from '../lib/types';
import { Spinner } from './ui';

const THEME_OPTIONS: { value: Theme; label: string; icon: ReactNode }[] = [
  {
    value: 'light',
    label: 'Aydınlık',
    icon: (
      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
      </svg>
    ),
  },
  {
    value: 'dark',
    label: 'Karanlık',
    icon: (
      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
      </svg>
    ),
  },
];

// Seçilen tema tarayıcıda saklanır; depolama kapalıysa yalnızca o oturumda geçerli olur.
function ThemeSwitch() {
  const [theme, setTheme] = useState<Theme>(currentTheme);
  const choose = (next: Theme) => {
    applyTheme(next);
    setTheme(next);
  };
  return (
    <div className="theme-switch" role="group" aria-label="Görünüm">
      {THEME_OPTIONS.map((item) => (
        <button key={item.value} type="button" aria-pressed={theme === item.value} onClick={() => choose(item.value)} title={item.label}>
          {item.icon}
          <span>{item.label}</span>
        </button>
      ))}
    </div>
  );
}

// Sayfa iskeleti: üst menü rol bilgisine göre değişir; "içeriğe geç" bağlantısı klavye kullanıcıları içindir.
export function Layout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  return (
    <div className="shell">
      <a className="visually-hidden" href="#icerik">
        İçeriğe geç
      </a>
      <header className="topbar">
        <div className="container topbar__inner">
          <Link to="/" className="wordmark">
            <img className="wordmark__logo" src="/logo-96.png" alt="" width="32" height="32" />
            KargoIz
          </Link>
          <nav className="topnav" aria-label="Ana menü">
            {user?.role === 'customer' ? (
              <>
                <NavLink to="/gonderiler" end>
                  Gönderilerim
                </NavLink>
                <NavLink to="/gonderiler/yeni">Yeni gönderi</NavLink>
              </>
            ) : null}
            {user?.role === 'staff' ? <NavLink to="/sube">Şube işlemleri</NavLink> : null}
            {user?.role === 'courier' ? <NavLink to="/kurye">Dağıtım</NavLink> : null}
            {user?.role === 'admin' ? <NavLink to="/yonetim">Yönetim</NavLink> : null}
            <NavLink to="/takip">Gönderi takibi</NavLink>
          </nav>
          <div className="usermenu">
            {user ? (
              <>
                <span className="usermenu__name">
                  {user.fullName} <span aria-hidden="true">/</span> {ROLE_LABELS[user.role]}
                </span>
                <button
                  className="linkbtn"
                  type="button"
                  onClick={async () => {
                    await logout();
                    navigate('/');
                  }}
                >
                  Çıkış yap
                </button>
              </>
            ) : (
              <>
                <Link to="/giris" style={{ color: '#fff' }}>
                  Giriş yap
                </Link>
                <Link to="/kayit" className="btn" style={{ background: 'var(--signal)', borderColor: 'var(--signal)', color: '#0f1b3d', minHeight: 36 }}>
                  Hesap oluştur
                </Link>
              </>
            )}
          </div>
          <ThemeSwitch />
        </div>
      </header>
      <main id="icerik">
        <div className="container">
          <Outlet />
        </div>
      </main>
      <footer className="footer">
        <div className="container footer__inner">
          <span>BLM5126 İleri Yazılım Mimarisi dönem projesi</span>
        </div>
      </footer>
    </div>
  );
}

/** Oturum gerektiren sayfaları korur; giriş sonrası kullanıcıyı geldiği sayfaya geri götürür. */
export function RequireAuth({ roles, children }: { roles?: Role[]; children: ReactNode }) {
  const { user, restoring } = useAuth();
  const location = useLocation();
  if (restoring) return <Spinner label="Oturum açılıyor" />;
  if (!user) return <Navigate to="/giris" replace state={{ from: location.pathname }} />;
  if (roles && !roles.includes(user.role)) return <Navigate to="/" replace />;
  return <>{children}</>;
}
