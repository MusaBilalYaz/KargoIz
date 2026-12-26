import { useMutation } from '@tanstack/react-query';
import { FormEvent, useCallback, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { EMPTY_QUOTE_INPUT, QuoteForm, QuoteInput } from '../components/QuoteForm';
import { QuoteLabel } from '../components/QuoteLabel';
import { ErrorNotice, Field } from '../components/ui';
import { ApiError, api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { EMAIL_ERROR, isValidEmail } from '../lib/validate';
import type { Party, Quote, Shipment } from '../lib/types';

// Sihirbazın üç adımı: 0 paket ve ücret, 1 gönderici/alıcı bilgileri, 2 kontrol ve oluşturma.
type Step = 0 | 1 | 2;
const STEPS = ['Paket ve ücret', 'Gönderici ve alıcı', 'Kontrol et ve oluştur'];

type PartyForm = Required<Omit<Party, 'city'>>;
type PartyErrors = Partial<Record<keyof PartyForm, string>>;

const EMPTY_PARTY: PartyForm = { name: '', phone: '', email: '', district: '', addressLine: '' };

// Boşluk, parantez ve tireyi atar; sunucuya yalnızca rakamlar (ve baştaki +) gider.
function cleanPhone(value: string) {
  return value.replace(/[\s()-]/g, '');
}

// Sunucudaki doğrulamanın aynısı istemcide de yapılır ki kullanıcı hatayı form üzerinde hemen görsün.
function validateParty(party: PartyForm): PartyErrors {
  const errors: PartyErrors = {};
  if (party.name.trim().length < 2) errors.name = 'Ad soyad en az 2 karakter olmalıdır.';
  if (!/^\+?[0-9]{10,15}$/.test(cleanPhone(party.phone))) errors.phone = 'Telefon numarası 10–15 haneli olmalıdır, örneğin 05551112233.';
  if (party.email && !isValidEmail(party.email)) errors.email = EMAIL_ERROR;
  if (party.district.trim().length < 2) errors.district = 'İlçe gerekli.';
  if (party.addressLine.trim().length < 5) errors.addressLine = 'Mahalle, sokak ve kapı numarasını yazınız.';
  return errors;
}

function toParty(party: PartyForm, city: string): Party {
  return {
    name: party.name.trim(),
    phone: cleanPhone(party.phone),
    ...(party.email ? { email: party.email.trim() } : {}),
    city,
    district: party.district.trim(),
    addressLine: party.addressLine.trim(),
  };
}

function PartyFields({ title, city, value, errors, onChange }: { title: string; city: string; value: PartyForm; errors: PartyErrors; onChange: (value: PartyForm) => void }) {
  const set = (key: keyof PartyForm) => (event: { target: { value: string } }) => onChange({ ...value, [key]: event.target.value });
  return (
    <fieldset className="fieldset stack">
      <legend>{title}</legend>
      <div className="grid-2">
        <Field label="Ad soyad" error={errors.name}>{(props) => <input {...props} value={value.name} onChange={set('name')} />}</Field>
        <Field label="Telefon" error={errors.phone}>{(props) => <input {...props} type="tel" value={value.phone} onChange={set('phone')} />}</Field>
      </div>
      <Field label="E-posta (isteğe bağlı)" error={errors.email} hint="Durum bildirimleri bu adrese gönderilir">
        {(props) => <input {...props} type="email" value={value.email} onChange={set('email')} />}
      </Field>
      <div className="grid-2">
        <Field label="İl" hint="Ücret teklifindeki il">{(props) => <input {...props} value={city} readOnly />}</Field>
        <Field label="İlçe" error={errors.district}>{(props) => <input {...props} value={value.district} onChange={set('district')} />}</Field>
      </div>
      <Field label="Açık adres" error={errors.addressLine}>
        {(props) => <textarea {...props} rows={2} value={value.addressLine} onChange={set('addressLine')} />}
      </Field>
    </fieldset>
  );
}

export function NewShipmentPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  // Ana sayfada hesaplanan teklif giriş ekranından geçerek buraya taşınabilir; süresi dolmamışsa doğrudan 2. adımdan başlanır.
  const carried = useLocation().state as { quote?: Quote; input?: QuoteInput } | null;

  const [step, setStep] = useState<Step>(carried?.quote && !carried.quote.expired ? 1 : 0);
  const [quote, setQuote] = useState<Quote | null>(carried?.quote ?? null);
  const [quoteInput, setQuoteInput] = useState<QuoteInput>(carried?.input ?? EMPTY_QUOTE_INPUT);
  const [quoteExpired, setQuoteExpired] = useState(false);
  // Gönderici alanları oturumdaki kullanıcının bilgileriyle önceden doldurulur.
  const [sender, setSender] = useState<PartyForm>({ ...EMPTY_PARTY, name: user?.fullName ?? '', phone: user?.phone ?? '', email: user?.email ?? '' });
  const [recipient, setRecipient] = useState<PartyForm>(EMPTY_PARTY);
  const [senderErrors, setSenderErrors] = useState<PartyErrors>({});
  const [recipientErrors, setRecipientErrors] = useState<PartyErrors>({});

  const create = useMutation({
    mutationFn: () =>
      api.post<Shipment>('/shipments', {
        quoteId: quote!.quoteId,
        sender: toParty(sender, quote!.originCity),
        recipient: toParty(recipient, quote!.destinationCity),
      }),
    onSuccess: (shipment) => navigate(`/gonderiler/${shipment.id}`, { replace: true }),
    // Teklif süresi dolmuş ya da daha önce kullanılmışsa kullanıcıdan ücreti yeniden hesaplaması istenir.
    onError: (error) => {
      if (error instanceof ApiError && (error.code === 'QUOTE_EXPIRED' || error.code === 'QUOTE_ALREADY_USED')) setQuoteExpired(true);
    },
  });

  // useCallback: geri sayım bileşeni bu işlevi bağımlılık olarak izlediği için her çizimde yeniden oluşturulmamalı.
  const onExpire = useCallback(() => setQuoteExpired(true), []);

  const recalculate = () => {
    setQuote(null);
    setQuoteExpired(false);
    create.reset();
    setStep(0);
  };

  const submitParties = (event: FormEvent) => {
    event.preventDefault();
    const s = validateParty(sender);
    const r = validateParty(recipient);
    setSenderErrors(s);
    setRecipientErrors(r);
    if (Object.keys(s).length === 0 && Object.keys(r).length === 0) setStep(2);
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1 style={{ fontSize: 'var(--step-5)' }}>Yeni gönderi</h1>
          <p className="muted">Gönderiyi oluşturduktan sonra ödeme ekranına yönlendirileceksiniz.</p>
        </div>
      </div>

      <ol className="stepper">
        {STEPS.map((label, index) => (
          <li key={label} aria-current={index === step ? 'step' : undefined} className={index < step ? 'is-done' : undefined}>
            {label}
          </li>
        ))}
      </ol>

      <div className="wizard">
        <div>
          {step === 0 ? (
            <div className="panel">
              <QuoteForm
                initial={quoteInput}
                submitLabel="Ücreti hesapla ve devam et"
                onQuote={(result, input) => {
                  setQuote(result);
                  setQuoteInput(input);
                  setQuoteExpired(false);
                  setStep(1);
                }}
              />
            </div>
          ) : null}

          {step === 1 && quote ? (
            <form className="panel stack" onSubmit={submitParties} noValidate style={{ gap: 32 }}>
              <PartyFields title="Gönderici" city={quote.originCity} value={sender} errors={senderErrors} onChange={setSender} />
              <PartyFields title="Alıcı" city={quote.destinationCity} value={recipient} errors={recipientErrors} onChange={setRecipient} />
              <div className="wizard__actions" style={{ marginTop: 0 }}>
                <button className="btn btn--ghost" type="button" onClick={() => setStep(0)}>
                  Paketi değiştir
                </button>
                <button className="btn" type="submit">
                  Devam et
                </button>
              </div>
            </form>
          ) : null}

          {step === 2 && quote ? (
            <div className="panel stack">
              <h3>Bilgileri kontrol edin</h3>
              <div className="parties">
                {[
                  { title: 'Gönderici', party: toParty(sender, quote.originCity) },
                  { title: 'Alıcı', party: toParty(recipient, quote.destinationCity) },
                ].map(({ title, party }) => (
                  <dl className="party" key={title}>
                    <dt>{title}</dt>
                    <dd>
                      <strong>{party.name}</strong>
                      <br />
                      {party.phone}
                      {party.email ? <><br />{party.email}</> : null}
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
              <div className="notice">
                Gönderiyi oluşturduğunuzda ödeme için 30 dakikanız olur. Ödeme onaylandıktan sonra paketinizi 7 gün içinde bir şubeye teslim etmeniz gerekir.
              </div>
              {quoteExpired ? (
                <div className="notice notice--warn" role="alert">
                  Ücret teklifinin süresi doldu. Güncel fiyatı görmek için ücreti yeniden hesaplayın; adres bilgileriniz korunur.
                </div>
              ) : (
                <ErrorNotice error={create.error} />
              )}
              <div className="wizard__actions">
                <button className="btn btn--ghost" type="button" onClick={() => setStep(1)}>
                  Bilgileri düzenle
                </button>
                {quoteExpired ? (
                  <button className="btn" type="button" onClick={recalculate}>
                    Ücreti yeniden hesapla
                  </button>
                ) : (
                  <button className="btn" type="button" onClick={() => create.mutate()} disabled={create.isPending}>
                    {create.isPending ? 'Oluşturuluyor…' : 'Gönderiyi oluştur ve öde'}
                  </button>
                )}
              </div>
            </div>
          ) : null}
        </div>

        <aside aria-label="Seçilen teklif">
          {quote ? (
            <QuoteLabel quote={{ ...quote, expired: quote.expired || quoteExpired }} onExpire={onExpire} />
          ) : (
            <div className="empty" style={{ padding: 32 }}>
              <p className="muted" style={{ margin: 0 }}>
                Ücreti hesapladığınızda teklif burada etiket olarak görünür.
              </p>
            </div>
          )}
        </aside>
      </div>
    </>
  );
}
