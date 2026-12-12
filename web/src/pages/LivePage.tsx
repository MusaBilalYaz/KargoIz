import { useParams } from 'react-router';
import { LiveTracker } from '../components/LiveTracker';

/** Alıcının SMS ile aldığı süreli bağlantı: giriş gerektirmez, yalnızca paket dağıtımdayken açıktır (FR-29). */
export function LivePage() {
  const { token = '' } = useParams();
  return (
    <>
      <div className="page-head">
        <div>
          <h1 style={{ fontSize: 'var(--step-5)' }}>Kuryenizi canlı izleyin</h1>
          <p className="muted">Paketiniz dağıtımdayken kuryenin konumu burada görünür. Teslimat tamamlanınca bu bağlantı kapanır.</p>
        </div>
      </div>
      <LiveTracker source={{ kind: 'link', token }} />
    </>
  );
}
