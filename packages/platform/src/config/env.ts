/** Zorunlu ortam değişkenini okur; yoksa servis açılışta anlaşılır bir hatayla durur. */
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`Ortam değişkeni tanımlı değil: ${name}`);
  }
  return value;
}

export function optionalEnv(name: string, fallback: string): string {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}

/** Sayısal ortam değişkeni; rapordaki süreler ve deneme sayıları bu yolla ayarlanır. */
export function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new Error(`Ortam değişkeni sayı değil: ${name}=${raw}`);
  }
  return value;
}
