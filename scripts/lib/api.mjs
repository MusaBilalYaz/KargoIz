// Yük testi hazırlığı (load-tests/prepare.mjs) ve kaos testi (scripts/chaos-test.mjs) için ortak yardımcılar:
// Gateway çağrısı, bekleme döngüsü ve ödenmiş gönderi üreten akış. Yalnızca yerel geliştirme/test içindir.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const BASE = process.env.GATEWAY_URL ?? 'http://localhost:8000';

/** .env dosyasını okur (yalnızca yönetici hesabı için gerekir; değerler ekrana yazdırılmaz). */
export function loadEnv() {
  return Object.fromEntries(
    readFileSync(join(ROOT, '.env'), 'utf8')
      .split(/\r?\n/)
      .map((line) => line.match(/^([A-Z0-9_]+)=(.*)$/))
      .filter(Boolean)
      .map(([, key, value]) => [key, value]),
  );
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Gateway'e istek atar. expect verilirse farklı durum kodu hata fırlatır. Yanıt JSON değilse data boş kalır. */
export async function call(method, path, { body, token, expect, headers = {} } = {}) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }
  if (expect !== undefined && response.status !== expect) {
    throw new Error(`${method} ${path}: beklenen ${expect}, gelen ${response.status}: ${text.slice(0, 200)}`);
  }
  return { status: response.status, data };
}

/** probe() { done, value } dönene kadar yoklar; süre dolarsa son durumla birlikte hata fırlatır. */
export async function waitFor(description, probe, { timeoutMs = 20_000, intervalMs = 500 } = {}) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeoutMs) {
    last = await probe();
    if (last.done) return last.value;
    await sleep(intervalMs);
  }
  throw new Error(`${timeoutMs / 1000} sn içinde gerçekleşmedi: ${description} (son durum: ${JSON.stringify(last?.value ?? null)})`);
}

// ------------------------------------------------------------------ Gönderi akışı
export const PARCEL = { originCity: 'İstanbul', destinationCity: 'Ankara', weightKg: 2, lengthCm: 30, widthCm: 20, heightCm: 15 };
export const party = (name, city, district) => ({ name, phone: '05551112233', city, district, addressLine: 'Örnek Mah. Deneme Sok. No: 1' });
// Ödeme sağlayıcı simülatörünün yalnızca test kartı: her zaman onaylanır
export const APPROVE_CARD = { cardNumber: '4111111111111111', expiryMonth: 12, expiryYear: 2030, cvc: '123', cardHolder: 'TEST KULLANICI' };

export async function registerCustomer(prefix) {
  const email = `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}@example.com`;
  const { data } = await call('POST', '/api/auth/register', {
    body: { email, password: 'Guclu-Sifre-123', fullName: 'Test Müşterisi' },
    expect: 201,
  });
  return { email, token: data.accessToken };
}

export async function login(email, password) {
  const { data } = await call('POST', '/api/auth/login', { body: { email, password }, expect: 200 });
  return data.accessToken;
}

/** Ücret teklifi herkese açıktır ve IP başına dakikada 60 istekle sınırlıdır; sınıra takılırsa bekleyip yeniden dener. */
async function quote() {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const { status, data } = await call('POST', '/api/quotes', { body: PARCEL });
    if (status === 201) return data;
    if (status !== 429) throw new Error(`teklif alınamadı: ${status}`);
    await sleep(8_000);
  }
  throw new Error('teklif hız sınırı nedeniyle alınamadı');
}

let sequence = 0;

/**
 * Teklif alır, gönderi açar, 3D Secure kodunu alıp ödemeyi tamamlar ve gönderi "Oluşturuldu" olunca döner.
 * onCreated: gönderinin "Oluşturuldu" olduğu görüldüğü anı (ms) bildirir; olay zincirinin gecikmesini ölçmek için
 * kullanılır. statusPollMs bu anın ölçüm çözünürlüğünü belirler.
 */
export async function newPaidShipment(token, { onCreated, statusPollMs = 500 } = {}) {
  const offer = await quote();
  const { data: shipment } = await call('POST', '/api/shipments', {
    token,
    body: { quoteId: offer.quoteId, sender: party('Ayşe Yılmaz', 'İstanbul', 'Kadıköy'), recipient: party('Mehmet Demir', 'Ankara', 'Çankaya') },
    expect: 201,
  });
  // Ödeme kaydı, ShipmentRequested olayı Fiyat ve Ödeme servisine ulaşınca açılır
  await waitFor('ödeme kaydının açılması', async () => {
    const { status } = await call('GET', `/api/payments/${shipment.id}`, { token });
    return { done: status === 200, value: status };
  });
  const { data: authentication } = await call('POST', '/api/payments/authentications', {
    token,
    body: { shipmentId: shipment.id, ...APPROVE_CARD },
    expect: 200,
  });
  const key = `test-${Date.now().toString(36)}-${++sequence}`;
  const paid = await call('POST', '/api/payments', {
    token,
    body: { shipmentId: shipment.id, ...APPROVE_CARD, authenticationId: authentication.authenticationId, code: authentication.code },
    headers: { 'Idempotency-Key': key },
    expect: 200,
  });
  const created = await waitStatus(token, shipment.id, 'CREATED', 30_000, statusPollMs);
  onCreated?.(Date.now(), created);
  return { shipment: created, payment: paid.data, idempotencyKey: key, authentication };
}

export function waitStatus(token, shipmentId, status, timeoutMs = 30_000, intervalMs = 500) {
  return waitFor(
    `gönderinin ${status} durumuna geçmesi`,
    async () => {
      const { data } = await call('GET', `/api/shipments/${shipmentId}`, { token, expect: 200 });
      return { done: data.status === status, value: data.status === status ? data : data.status };
    },
    { timeoutMs, intervalMs },
  );
}

/** Takip sayfası verisi; kayıt henüz açılmadıysa veya hız sınırına takıldıysa done=false. */
export async function trackingView(trackingNumber) {
  const { status, data } = await call('GET', `/api/tracking/${trackingNumber}`);
  return { status, data };
}
