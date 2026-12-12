import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../lib/api';
import { formatMoney } from '../lib/format';
import type { Payment, Shipment } from '../lib/types';
import { Challenge, ThreeDSecureDialog } from './ThreeDSecureDialog';
import { Countdown, ErrorNotice, Field } from './ui';

/** Ödeme sağlayıcısı simülatörünün tanıdığı test kartları (gerçek kart kabul edilmez). */
const TEST_CARDS = [
  { number: '4111 1111 1111 1111', result: 'Onaylanır' },
  { number: '4000 0000 0000 0002', result: 'Bakiye yetersiz' },
  { number: '4000 0000 0000 0127', result: 'Güvenlik kodu hatalı' },
  { number: '4000 0000 0000 0119', result: 'Geç yanıt, sonra onay' },
];

/** Sonucu kesinleşmeyen hatalarda aynı anahtarla yeniden denenir; sağlayıcı ikinci kez çekim yapmaz. */
const UNCERTAIN = new Set(['PAYMENT_RESULT_UNKNOWN', 'PAYMENT_IN_PROGRESS', 'NETWORK_ERROR', 'BILLING_UNAVAILABLE', 'PAYMENT_PROVIDER_UNAVAILABLE']);

interface CardForm {
  cardHolder: string;
  cardNumber: string;
  expiry: string;
  cvc: string;
}

function validateCard(card: CardForm): Partial<Record<keyof CardForm, string>> {
  const errors: Partial<Record<keyof CardForm, string>> = {};
  if (card.cardHolder.trim().length < 2) errors.cardHolder = 'Kart üzerindeki adı giriniz.';
  if (!/^[0-9]{12,19}$/.test(card.cardNumber.replace(/\s/g, ''))) errors.cardNumber = 'Kart numarası 12–19 haneli olmalıdır.';
  const match = /^(0[1-9]|1[0-2])\s*\/\s*([0-9]{2})$/.exec(card.expiry);
  if (!match) errors.expiry = 'AA/YY biçiminde giriniz, örneğin 12/28.';
  if (!/^[0-9]{3,4}$/.test(card.cvc)) errors.cvc = '3 veya 4 haneli olmalıdır.';
  return errors;
}

/** Tarayıcı güvenli bağlamda değilse (ör. IP ile açıldıysa) randomUUID olmayabilir. */
function newIdempotencyKey(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function groupCardNumber(value: string) {
  return value
    .replace(/\D/g, '')
    .slice(0, 19)
    .replace(/(\d{4})(?=\d)/g, '$1 ');
}

export function PaymentPanel({ shipment }: { shipment: Shipment }) {
  const queryClient = useQueryClient();
  const [card, setCard] = useState<CardForm>({ cardHolder: '', cardNumber: '', expiry: '', cvc: '' });
  const [errors, setErrors] = useState<Partial<Record<keyof CardForm, string>>>({});
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [challengeClosed, setChallengeClosed] = useState(false);
  const idempotencyKey = useRef<string | null>(null);

  const payment = useQuery({
    queryKey: ['payment', shipment.id],
    queryFn: () => api.get<Payment>(`/payments/${shipment.id}`),
    // Ödeme kaydı ShipmentRequested olayı işlendiğinde oluşur; ilk saniyelerde 404 dönebilir
    retry: (count, error) => error instanceof ApiError && error.status === 404 && count < 10,
    retryDelay: 1000,
    // Sonuç henüz kesinleşmediyse (sağlayıcı yavaş ya da sayfa yenilendi) durumu izlemeye devam et
    refetchInterval: (query) => (query.state.data?.status === 'PROCESSING' ? 2500 : false),
  });

  const cardBody = () => {
    const [month, year] = card.expiry.split('/').map((part) => Number(part.trim()));
    return {
      shipmentId: shipment.id,
      cardHolder: card.cardHolder.trim(),
      cardNumber: card.cardNumber.replace(/\s/g, ''),
      expiryMonth: month,
      expiryYear: 2000 + year,
      cvc: card.cvc,
    };
  };

  /** 1. adım: kart doğrulanır, 3D Secure kodu üretilir ve pencere açılır. */
  const authenticate = useMutation({
    mutationFn: () => api.post<Challenge>('/payments/authentications', cardBody()),
    onSuccess: (result) => {
      idempotencyKey.current = newIdempotencyKey(); // her doğrulama oturumu kendi anahtarını taşır
      setChallenge(result);
      setChallengeClosed(false);
    },
  });

  /** 2. adım: kod ile ödeme alınır. Sonucu belirsiz kalırsa aynı anahtarla yeniden sorulur. */
  const pay = useMutation({
    mutationFn: (code: string) =>
      api.post<Payment>(
        '/payments',
        { ...cardBody(), authenticationId: challenge!.authenticationId, code },
        { headers: { 'Idempotency-Key': idempotencyKey.current ?? newIdempotencyKey() } },
      ),
    onSuccess: (result) => {
      idempotencyKey.current = null;
      setChallenge(null);
      queryClient.setQueryData(['payment', shipment.id], result);
      void queryClient.invalidateQueries({ queryKey: ['shipment', shipment.id] });
    },
    onError: (error) => {
      const code = error instanceof ApiError ? error.code : '';
      // Kodla ilgili hatalarda pencere açık kalır; ödeme sonucu kesinleştiyse ya da belirsizse kapanır
      if (!code.startsWith('THREEDS_')) {
        setChallenge(null);
        if (!UNCERTAIN.has(code)) idempotencyKey.current = null;
      }
      void queryClient.invalidateQueries({ queryKey: ['payment', shipment.id] });
    },
  });

  // Ödeme onaylanınca gönderi durumu (takip numarası) güncellensin
  const paidStatus = payment.data?.status === 'PAID';
  useEffect(() => {
    if (paidStatus) void queryClient.invalidateQueries({ queryKey: ['shipment', shipment.id] });
  }, [paidStatus, queryClient, shipment.id]);

  const update = (key: keyof CardForm) => (event: { target: { value: string } }) => {
    let value = event.target.value;
    if (key === 'cardNumber') value = groupCardNumber(value);
    if (key === 'expiry') value = value.replace(/[^\d/]/g, '').replace(/^(\d{2})(\d)/, '$1/$2').slice(0, 5);
    if (key === 'cvc') value = value.replace(/\D/g, '').slice(0, 4);
    setCard((current) => ({ ...current, [key]: value }));
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found = validateCard(card);
    setErrors(found);
    if (Object.keys(found).length === 0) {
      pay.reset();
      authenticate.mutate();
    }
  };

  const status = payment.data?.status;
  const attemptsLeft = payment.data?.attemptsLeft;
  const payError = pay.error instanceof ApiError ? pay.error : null;
  const codeError = payError?.code.startsWith('THREEDS_') ? payError : null;
  const panelError = codeError ? null : payError;
  const uncertain = panelError ? UNCERTAIN.has(panelError.code) : false;
  const cardLast4 = card.cardNumber.replace(/\s/g, '').slice(-4);

  if (status === 'PAID') {
    return (
      <section className="panel stack" aria-live="polite">
        <h3>Ödeme alındı</h3>
        <p className="muted">
          {payment.data?.cardLast4 ? `Sonu ${payment.data.cardLast4} ile biten karttan ${formatMoney(payment.data.amount)} çekildi. ` : null}
          Gönderiniz onaylanıyor; takip numaranız birkaç saniye içinde burada görünecektir.
        </p>
      </section>
    );
  }

  if (status === 'PROCESSING') {
    return (
      <section className="panel stack" aria-live="polite">
        <h3>Ödeme doğrulanıyor</h3>
        <p className="muted">
          Ödeme sağlayıcısından yanıt bekleniyor. Bu sayfadan ayrılsanız bile ödeme sonuçlanır; sonuç burada ve gönderi geçmişinde görünür.
          Kartınızdan iki kez çekim yapılmaz.
        </p>
        <p className="muted" role="status">
          Durum kontrol ediliyor…
        </p>
      </section>
    );
  }

  const busy = authenticate.isPending;

  return (
    <section className="panel stack" aria-labelledby="payment-title">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', gap: 16 }}>
        <div>
          <h3 id="payment-title">Ödeme</h3>
          <p className="muted" style={{ marginTop: 4 }}>
            {formatMoney(shipment.price.total)}
            {attemptsLeft !== undefined ? `, ${attemptsLeft} deneme hakkı kaldı` : null}
          </p>
        </div>
        <div style={{ textAlign: 'right' }}>
          <p className="muted" style={{ fontSize: 'var(--step--1)' }}>
            Kalan süre
          </p>
          <Countdown deadline={shipment.paymentDeadline} />
        </div>
      </div>

      <form className="stack" onSubmit={submit} noValidate>
        <Field label="Kart üzerindeki ad" error={errors.cardHolder}>
          {(props) => <input {...props} autoComplete="cc-name" value={card.cardHolder} onChange={update('cardHolder')} />}
        </Field>
        <Field label="Kart numarası" error={errors.cardNumber}>
          {(props) => <input {...props} inputMode="numeric" autoComplete="cc-number" value={card.cardNumber} onChange={update('cardNumber')} />}
        </Field>
        <div className="grid-2">
          <Field label="Son kullanma (AA/YY)" error={errors.expiry}>
            {(props) => <input {...props} inputMode="numeric" autoComplete="cc-exp" placeholder="12/28" value={card.expiry} onChange={update('expiry')} />}
          </Field>
          <Field label="Güvenlik kodu" error={errors.cvc}>
            {(props) => <input {...props} inputMode="numeric" autoComplete="cc-csc" value={card.cvc} onChange={update('cvc')} />}
          </Field>
        </div>

        {panelError ? (
          <div className={`notice ${uncertain ? 'notice--warn' : 'notice--error'}`} role="alert">
            {panelError.code === 'PAYMENT_DECLINED'
              ? `Ödeme reddedildi: ${panelError.message}. ${Number(panelError.details?.attemptsLeft ?? 0) > 0 ? `${String(panelError.details?.attemptsLeft)} deneme hakkınız kaldı.` : 'Deneme hakkınız kalmadı, gönderi iptal edilecektir.'}`
              : uncertain
                ? 'Ödemenin sonucu henüz doğrulanamadı. Bu sayfadan ayrılsanız bile ödeme sonuçlanır; durum otomatik güncellenir ve kartınızdan iki kez çekim yapılmaz.'
                : panelError.message}
          </div>
        ) : (
          <ErrorNotice error={authenticate.error ?? (payment.error && !(payment.error instanceof ApiError && payment.error.status === 404) ? payment.error : null)} />
        )}

        <button className="btn btn--block" type="submit" disabled={busy || attemptsLeft === 0}>
          {busy ? 'Kart doğrulanıyor…' : `${formatMoney(shipment.price.total)} öde`}
        </button>
        <p className="field__hint">Kartınız doğrulandıktan sonra telefonunuza gelen 3D Secure kodunu girmeniz istenecektir.</p>
      </form>

      <details>
        <summary style={{ cursor: 'pointer', fontSize: 'var(--step--1)', fontWeight: 600 }}>Test kartları</summary>
        <p className="field__hint" style={{ margin: '8px 0' }}>
          Ödemeler simülatörde işlenir. Bir karta tıklayınca numara forma yazılır; son kullanma tarihi ileri bir tarih, güvenlik kodu herhangi 3 hane olabilir.
          3D Secure kodu SMS yerine ekranda gösterilir.
        </p>
        <ul className="test-cards">
          {TEST_CARDS.map((test) => (
            <li key={test.number}>
              <button type="button" onClick={() => setCard((current) => ({ ...current, cardNumber: test.number, expiry: current.expiry || '12/30', cvc: current.cvc || '123' }))}>
                <span className="mono">{test.number}</span>
                <span className="muted">{test.result}</span>
              </button>
            </li>
          ))}
        </ul>
      </details>

      {challenge && !challengeClosed ? (
        <ThreeDSecureDialog
          challenge={challenge}
          amount={shipment.price.total}
          cardLast4={cardLast4}
          pending={pay.isPending}
          expired={codeError ? ['THREEDS_EXPIRED', 'THREEDS_LOCKED', 'THREEDS_NOT_FOUND'].includes(codeError.code) : false}
          error={
            codeError
              ? codeError.code === 'THREEDS_CODE_INVALID'
                ? `Doğrulama kodu hatalı. ${String(codeError.details?.attemptsLeft ?? 0)} deneme hakkınız kaldı.`
                : codeError.message
              : undefined
          }
          onSubmit={(code) => pay.mutate(code)}
          onResend={() => {
            pay.reset();
            authenticate.mutate();
          }}
          onCancel={() => {
            setChallengeClosed(true);
            setChallenge(null);
            pay.reset();
          }}
        />
      ) : null}
    </section>
  );
}
