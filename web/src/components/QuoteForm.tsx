import { useMutation, useQuery } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { api } from '../lib/api';
import type { Province, Quote } from '../lib/types';
import { ErrorNotice, Field } from './ui';

export interface QuoteInput {
  originCity: string;
  destinationCity: string;
  weightKg: string;
  lengthCm: string;
  widthCm: string;
  heightCm: string;
}

export const EMPTY_QUOTE_INPUT: QuoteInput = {
  originCity: 'İstanbul',
  destinationCity: 'Ankara',
  weightKg: '2',
  lengthCm: '30',
  widthCm: '20',
  heightCm: '15',
};

type QuoteErrors = Partial<Record<keyof QuoteInput, string>>;

export function validateQuote(input: QuoteInput): QuoteErrors {
  const errors: QuoteErrors = {};
  const weight = Number(input.weightKg.replace(',', '.'));
  if (!Number.isFinite(weight) || weight < 0.1 || weight > 100) errors.weightKg = 'Ağırlık 0,1 ile 100 kg arasında olmalı.';
  for (const key of ['lengthCm', 'widthCm', 'heightCm'] as const) {
    const value = Number(input[key]);
    if (!Number.isInteger(value) || value < 1 || value > 200) errors[key] = '1–200 cm, tam sayı';
  }
  return errors;
}

export function useProvinces() {
  return useQuery({
    queryKey: ['provinces'],
    queryFn: () => api.get<Province[]>('/quotes/provinces', { auth: false }),
    staleTime: Infinity,
  });
}

/** İl seçimi, ağırlık ve ölçülerden ücret teklifi alan form (FR-04). */
export function QuoteForm({
  initial = EMPTY_QUOTE_INPUT,
  submitLabel = 'Ücreti hesapla',
  onQuote,
}: {
  initial?: QuoteInput;
  submitLabel?: string;
  onQuote: (quote: Quote, input: QuoteInput) => void;
}) {
  const [input, setInput] = useState(initial);
  const [errors, setErrors] = useState<QuoteErrors>({});
  const provinces = useProvinces();
  const quote = useMutation({
    mutationFn: (value: QuoteInput) =>
      api.post<Quote>(
        '/quotes',
        {
          originCity: value.originCity,
          destinationCity: value.destinationCity,
          weightKg: Number(value.weightKg.replace(',', '.')),
          lengthCm: Number(value.lengthCm),
          widthCm: Number(value.widthCm),
          heightCm: Number(value.heightCm),
        },
        { auth: false },
      ),
    onSuccess: (result, value) => onQuote(result, value),
  });

  const set = (key: keyof QuoteInput) => (event: { target: { value: string } }) => setInput((current) => ({ ...current, [key]: event.target.value }));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found = validateQuote(input);
    setErrors(found);
    if (Object.keys(found).length === 0) quote.mutate(input);
  };

  const provinceOptions = provinces.data?.map((province) => (
    <option key={province.name} value={province.name}>
      {province.name}
    </option>
  ));

  return (
    <form className="stack" onSubmit={submit} noValidate>
      <div className="grid-2">
        <Field label="Çıkış ili">
          {(props) => (
            <select {...props} value={input.originCity} onChange={set('originCity')} disabled={!provinces.data}>
              {provinceOptions ?? <option>{input.originCity}</option>}
            </select>
          )}
        </Field>
        <Field label="Varış ili">
          {(props) => (
            <select {...props} value={input.destinationCity} onChange={set('destinationCity')} disabled={!provinces.data}>
              {provinceOptions ?? <option>{input.destinationCity}</option>}
            </select>
          )}
        </Field>
      </div>
      <Field label="Ağırlık (kg)" hint="0,1 ile 100 kg arası" error={errors.weightKg}>
        {(props) => <input {...props} inputMode="decimal" value={input.weightKg} onChange={set('weightKg')} required />}
      </Field>
      <div className="grid-3">
        <Field label="En (cm)" error={errors.lengthCm}>{(props) => <input {...props} inputMode="numeric" value={input.lengthCm} onChange={set('lengthCm')} required />}</Field>
        <Field label="Boy (cm)" error={errors.widthCm}>{(props) => <input {...props} inputMode="numeric" value={input.widthCm} onChange={set('widthCm')} required />}</Field>
        <Field label="Yükseklik (cm)" error={errors.heightCm}>{(props) => <input {...props} inputMode="numeric" value={input.heightCm} onChange={set('heightCm')} required />}</Field>
      </div>
      <p className="field__hint">Ücret, gerçek ağırlık ile hacimsel ağırlıktan (desi = en × boy × yükseklik / 3000) büyük olana göre belirlenir.</p>
      <ErrorNotice error={quote.error ?? provinces.error} />
      <button className="btn btn--block" type="submit" disabled={quote.isPending}>
        {quote.isPending ? 'Hesaplanıyor…' : submitLabel}
      </button>
    </form>
  );
}
