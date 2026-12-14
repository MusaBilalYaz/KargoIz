/**
 * GELİŞTİRME ARACI: giriş ekranında tek tıkla demo hesaplarıyla oturum açar.
 *
 * Yalnızca derleme sırasında VITE_DEV_QUICK_LOGIN=true verildiğinde pakete girer (bkz. AuthPages.tsx);
 * değilse bu dosya, stili ve içindeki şifreler çıktıya hiç eklenmez. Nihai sürümde .env dosyasında
 * DEV_QUICK_LOGIN=false yapıp `docker compose up -d --build web` çalıştırmak yeterlidir. Dilerseniz bu
 * dosyayı, ../styles/dev.css dosyasını ve AuthPages.tsx içindeki "DevQuickLogin" satırlarını silebilirsiniz.
 */
import '../styles/dev.css';

/** seed-demo.mjs ve seed-shipments.mjs betiklerinin kurduğu herkese açık demo şifresi. */
const DEMO_PASSWORD = 'Demo-Sifre-123';
const ADMIN_EMAIL = import.meta.env.VITE_DEV_ADMIN_EMAIL || 'admin@kargo.local';
const ADMIN_PASSWORD = import.meta.env.VITE_DEV_ADMIN_PASSWORD || '';

interface DevAccount {
  label: string;
  email: string;
  password: string;
}

const GROUPS: { title: string; accounts: DevAccount[] }[] = [
  {
    title: 'Müşteri ve yönetim',
    accounts: [
      { label: 'Müşteri', email: 'musteri@kargo.local', password: DEMO_PASSWORD },
      { label: 'Müşteri 2', email: 'musteri2@kargo.local', password: DEMO_PASSWORD },
      { label: 'Yönetici', email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    ],
  },
  {
    title: 'Şube personeli',
    accounts: [
      { label: 'İstanbul', email: 'sube.istanbul@kargo.local', password: DEMO_PASSWORD },
      { label: 'Ankara', email: 'sube.ankara@kargo.local', password: DEMO_PASSWORD },
      { label: 'İzmir', email: 'sube.izmir@kargo.local', password: DEMO_PASSWORD },
      { label: 'Transfer merkezi', email: 'merkez@kargo.local', password: DEMO_PASSWORD },
    ],
  },
  {
    title: 'Kurye',
    accounts: [
      { label: 'İstanbul', email: 'kurye.istanbul@kargo.local', password: DEMO_PASSWORD },
      { label: 'Ankara', email: 'kurye.ankara@kargo.local', password: DEMO_PASSWORD },
      { label: 'Ankara 2', email: 'kurye.ankara2@kargo.local', password: DEMO_PASSWORD },
      { label: 'İzmir', email: 'kurye.izmir@kargo.local', password: DEMO_PASSWORD },
    ],
  },
];

export default function DevQuickLogin({ disabled, onPick }: { disabled: boolean; onPick: (email: string, password: string) => void }) {
  return (
    <aside className="devlogin" aria-label="Geliştirme için hızlı giriş">
      <header className="devlogin__head">
        <strong>Hızlı giriş</strong>
        <span className="devlogin__tag">Yalnızca geliştirme</span>
      </header>
      {GROUPS.map((group) => (
        <div className="devlogin__group" key={group.title}>
          <span className="devlogin__title">{group.title}</span>
          <div className="devlogin__buttons">
            {group.accounts.map((account) => {
              const missing = account.password === '';
              return (
                <button
                  key={account.email}
                  type="button"
                  className="devlogin__btn"
                  disabled={disabled || missing}
                  title={missing ? 'Yönetici şifresi derlemeye verilmedi (.env ADMIN_PASSWORD)' : account.email}
                  onClick={() => onPick(account.email, account.password)}
                >
                  {account.label}
                </button>
              );
            })}
          </div>
        </div>
      ))}
      <p className="devlogin__note muted">Müşteri hesabı için bir kez <code>node scripts/seed-shipments.mjs</code> çalıştırın.</p>
    </aside>
  );
}
