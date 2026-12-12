import { ReactNode, useEffect, useId, useState } from 'react';
import { translateValidation } from '../lib/validation';
import { ApiError } from '../lib/api';
import { formatTrackingNumber, remaining, statusTone } from '../lib/format';
import type { ShipmentStatus } from '../lib/types';

/**
 * Takip numarasından türetilen dekoratif barkod. Aynı numara her zaman aynı deseni verir;
 * gerçek bir Code128 değildir, etikete kimlik kazandırmak için kullanılır.
 */
export function Barcode({ value, label }: { value: string; label?: string }) {
  const bars: { x: number; w: number }[] = [];
  let x = 0;
  for (const char of `*${value}*`) {
    const code = char.charCodeAt(0);
    for (let bit = 0; bit < 5; bit++) {
      const width = ((code >> bit) & 1) + 1 + ((code + bit) % 3 === 0 ? 1 : 0);
      if (bit % 2 === 0) bars.push({ x, w: width });
      x += width + 1;
    }
    x += 2;
  }
  return (
    <svg className="barcode" viewBox={`0 0 ${x} 40`} preserveAspectRatio="none" role="img" aria-label={label ?? `Barkod ${value}`}>
      {bars.map((bar, index) => (
        <rect key={index} x={bar.x} y={0} width={bar.w} height={40} fill="currentColor" />
      ))}
    </svg>
  );
}

export function TrackingNumber({ value }: { value: string }) {
  return <p className="tracking-number mono">{formatTrackingNumber(value)}</p>;
}

export function StatusBadge({ status, label }: { status: ShipmentStatus; label: string }) {
  return <span className={`badge badge--${statusTone(status)}`}>{label}</span>;
}

export function Field({
  label,
  error,
  hint,
  children,
}: {
  label: string;
  error?: string;
  hint?: string;
  children: (props: { id: string; 'aria-invalid'?: true; 'aria-describedby'?: string }) => ReactNode;
}) {
  const id = useId();
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children({ id, ...(error ? { 'aria-invalid': true as const } : {}), ...(describedBy ? { 'aria-describedby': describedBy } : {}) })}
      {error ? (
        <span className="field__error" id={`${id}-error`}>
          {error}
        </span>
      ) : hint ? (
        <span className="field__hint" id={`${id}-hint`}>
          {hint}
        </span>
      ) : null}
    </div>
  );
}

/** Sunucunun döndürdüğü hatayı kullanıcıya gösterir; sunucu hatalarında destek için iz kimliğini de ekler. */
export function ErrorNotice({ error }: { error: unknown }) {
  if (!error) return null;
  const apiError = error instanceof ApiError ? error : null;
  const fieldErrors = Array.isArray(apiError?.details?.errors) ? (apiError.details.errors as string[]).map(translateValidation) : [];
  const isValidation = apiError?.code === 'VALIDATION_FAILED';
  const message = isValidation ? 'Girdiğiniz bilgilerde düzeltilmesi gereken yerler var:' : (apiError?.message ?? 'Beklenmeyen bir hata oluştu.');
  // İz kimliği yalnızca destek gerektiren (sunucu/ağ) hatalarda anlamlıdır; doğrulama hatasında gürültüdür
  const showTrace = apiError?.traceId && !isValidation && (apiError.status >= 500 || apiError.status === 0);
  return (
    <div className="notice notice--error" role="alert">
      {message}
      {fieldErrors.length > 0 ? (
        <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
          {fieldErrors.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      ) : null}
      {showTrace ? <span className="muted"> (Destek kodu: <span className="mono">{apiError.traceId?.slice(0, 12)}</span>)</span> : null}
    </div>
  );
}

/** Saniyede bir güncellenen geri sayım. */
export function Countdown({ deadline, onExpire, plain }: { deadline: string; onExpire?: () => void; plain?: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const expired = new Date(deadline).getTime() <= now;
  useEffect(() => {
    if (expired) onExpire?.();
  }, [expired, onExpire]);
  return <span className={plain ? "tabular" : "countdown"}>{remaining(deadline, now)}</span>;
}

export function Spinner({ label = 'Yükleniyor' }: { label?: string }) {
  return (
    <p className="muted" role="status">
      {label}…
    </p>
  );
}
