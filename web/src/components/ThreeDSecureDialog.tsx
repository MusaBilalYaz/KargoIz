import { FormEvent, useEffect, useRef, useState } from 'react';
import { formatMoney } from '../lib/format';
import { Countdown } from './ui';

export interface Challenge {
  authenticationId: string;
  code: string;
  expiresAt: string;
}

/**
 * 3D Secure doğrulama penceresi. Gerçek sistemde kod, bankanın kart sahibine gönderdiği SMS ile gelir;
 * bu projede sağlayıcı simülatörü kodu üretir ve "gelen SMS" olarak aşağıda gösterilir.
 */
export function ThreeDSecureDialog({
  challenge,
  amount,
  cardLast4,
  pending,
  error,
  expired,
  onSubmit,
  onResend,
  onCancel,
}: {
  challenge: Challenge;
  amount: number;
  cardLast4: string;
  pending: boolean;
  error?: string;
  /** Kod süresi doldu ya da kilitlendi: yeni kod istemek gerekir. */
  expired: boolean;
  onSubmit: (code: string) => void;
  onResend: () => void;
  onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [code, setCode] = useState('');
  const [timedOut, setTimedOut] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    setCode('');
    setTimedOut(false);
  }, [challenge.authenticationId]);

  const needsNewCode = expired || timedOut;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (code.length === 6 && !needsNewCode) onSubmit(code);
  };

  return (
    <dialog ref={dialog} className="tds" aria-labelledby="tds-title" onCancel={(event) => { event.preventDefault(); if (!pending) onCancel(); }}>
      <form className="tds__body" onSubmit={submit}>
        <header className="tds__head">
          <span className="tds__lock" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="4" y="10" width="16" height="11" rx="2" />
              <path d="M8 10V7a4 4 0 0 1 8 0v3" />
            </svg>
          </span>
          <div>
            <h2 id="tds-title">3D Secure doğrulaması</h2>
            <p className="muted">
              Sonu {cardLast4} ile biten kartınızla yapılacak {formatMoney(amount)} tutarındaki ödemeyi onaylayın.
            </p>
          </div>
        </header>

        <div className="tds__sms" role="note" aria-label="Simüle edilmiş SMS">
          <p className="tds__sms-label">Telefonunuza gelen SMS (simülasyon)</p>
          <p>
            KargoIz ödemeniz için doğrulama kodunuz: <strong className="tds__code mono">{challenge.code}</strong>. Kodu kimseyle paylaşmayın.
          </p>
        </div>

        <div className="field">
          <label htmlFor="tds-code">SMS ile gelen 6 haneli kod</label>
          <input
            id="tds-code"
            className="tds__input mono"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            disabled={pending || needsNewCode}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
            aria-invalid={error ? true : undefined}
            aria-describedby="tds-help"
            autoFocus
          />
          <span id="tds-help" className="field__hint">
            {needsNewCode ? 'Bu kod artık geçerli değil.' : <>Kodun kalan geçerlilik süresi: <Countdown plain deadline={challenge.expiresAt} onExpire={() => setTimedOut(true)} /></>}
          </span>
        </div>

        {error ? (
          <div className="notice notice--error" role="alert">
            {error}
          </div>
        ) : null}

        <div className="tds__actions">
          {needsNewCode ? (
            <button className="btn" type="button" onClick={onResend}>
              Yeni kod gönder
            </button>
          ) : (
            <button className="btn" type="submit" disabled={pending || code.length !== 6}>
              {pending ? 'Ödeme işleniyor…' : `${formatMoney(amount)} onayla`}
            </button>
          )}
          <button className="btn btn--ghost" type="button" onClick={onCancel} disabled={pending}>
            Vazgeç
          </button>
        </div>
      </form>
    </dialog>
  );
}
