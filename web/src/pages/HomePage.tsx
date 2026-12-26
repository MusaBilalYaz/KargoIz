import { FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { QuoteForm, QuoteInput } from '../components/QuoteForm';
import { QuoteLabel } from '../components/QuoteLabel';
import { useAuth } from '../lib/auth';
import { HOME_BY_ROLE } from '../lib/roles';
import type { Quote } from '../lib/types';

/** Ana sayfadan hızlı takip: giriş gerektirmez. */
function TrackBox() {
  const navigate = useNavigate();
  const [value, setValue] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const normalized = value.replace(/[\s-]/g, '').toUpperCase();
    navigate(normalized ? `/takip/${normalized}` : '/takip');
  };
  return (
    <form className="track-box" onSubmit={submit}>
      <label htmlFor="hizli-takip">Takip numaranız mı var?</label>
      <div className="track-box__row">
        <input id="hizli-takip" value={value} onChange={(event) => setValue(event.target.value)} placeholder="KT 1234 5678 9012" autoComplete="off" spellCheck={false} />
        <button className="btn btn--ghost" type="submit">
          Gönderiyi takip et
        </button>
      </div>
    </form>
  );
}

export function HomePage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [result, setResult] = useState<{ quote: Quote; input: QuoteInput } | null>(null);

  // Giriş yapmış kullanıcı sihirbaza gider; yapmamışsa giriş sonrası dönmek üzere hedef saklanır. Hesaplanan teklif kaybolmasın diye taşınır.
  const startShipment = () => {
    const state = result ? { quote: result.quote, input: result.input } : undefined;
    if (user) navigate('/gonderiler/yeni', { state });
    else navigate('/giris', { state: { from: '/gonderiler/yeni' } });
  };

  return (
    <>
      <section className="hero">
        <div className="hero__copy">
          <h1>Paketinizi gönderin, yolculuğunu adım adım izleyin.</h1>
          <p>
            Ücreti hemen öğrenin, gönderinizi birkaç dakikada oluşturun. Şubeye tesliminden alıcıya ulaşana kadar her aşama gönderi geçmişine işlenir.
          </p>
          <div className="hero__actions">
            {user?.role === 'customer' ? (
              <>
                <Link className="btn" to="/gonderiler/yeni">
                  Yeni gönderi oluştur
                </Link>
                <Link className="btn btn--ghost" to="/gonderiler">
                  Gönderilerim
                </Link>
              </>
            ) : user ? (
              <Link className="btn" to={HOME_BY_ROLE[user.role]}>
                {user.role === 'staff' ? 'Şube işlemlerine git' : user.role === 'courier' ? 'Dağıtım ekranına git' : 'Yönetim paneline git'}
              </Link>
            ) : (
              <>
                <Link className="btn" to="/kayit">
                  Hesap oluştur
                </Link>
                <Link className="btn btn--ghost" to="/giris">
                  Giriş yap
                </Link>
              </>
            )}
          </div>
          <TrackBox />
        </div>

        <div aria-live="polite">
          {result ? (
            <div className="stack">
              <QuoteLabel quote={result.quote}>
                <div className="stack" style={{ gap: 10 }}>
                  {user && user.role !== 'customer' ? null : (
                    <button className="btn btn--block" type="button" onClick={startShipment}>
                      Bu fiyatla gönderi oluştur
                    </button>
                  )}
                  <button className="btn btn--ghost btn--block" type="button" onClick={() => setResult(null)}>
                    Başka bir paket hesapla
                  </button>
                </div>
              </QuoteLabel>
            </div>
          ) : (
            <div className="label">
              <div className="label__section">
                <h2 style={{ fontSize: 'var(--step-2)', marginBottom: 20 }}>Ücret hesapla</h2>
                <QuoteForm onQuote={(quote, input) => setResult({ quote, input })} />
              </div>
            </div>
          )}
        </div>
      </section>

      <ol className="steps" aria-label="Gönderi nasıl oluşturulur">
        <li>
          <h3>Ücreti öğrenin, gönderiyi oluşturun</h3>
          <p className="muted">İlleri, ağırlığı ve ölçüleri girin. Teklif 15 dakika geçerlidir; gönderici ve alıcı bilgilerini ekleyip kaydedin.</p>
        </li>
        <li>
          <h3>Kartla ödeyin</h3>
          <p className="muted">Ödeme için 30 dakikanız ve 3 deneme hakkınız vardır. Ödeme onaylanınca takip numaranız oluşturulur.</p>
        </li>
        <li>
          <h3>Paketi şubeye teslim edin</h3>
          <p className="muted">Paketinizi 7 gün içinde dilediğiniz şubeye teslim edin. Bundan sonraki her hareket gönderi geçmişinde görünür.</p>
        </li>
      </ol>
    </>
  );
}
