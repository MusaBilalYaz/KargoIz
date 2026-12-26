// Simüle ödeme sağlayıcısı (rapor 5.1). Gerçek bir sanal POS'un davranışını taklit eder:
// test kartına göre onay, ret veya gecikmeli yanıt verir; tahsilatlar idempotency anahtarıyla tekildir.
// Bağımlılığı yoktur, yalnızca Node.js standart kütüphanesini kullanır. Veriler bellekte tutulur.
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';

const PORT = Number(process.env.PORT ?? 4000);
const SLOW_RESPONSE_MS = Number(process.env.SLOW_RESPONSE_MS ?? 8000);

/** Test kartları: web arayüzündeki ödeme ekranında da listelenir. */
export const TEST_CARDS = {
  '4111111111111111': { behavior: 'approve', description: 'Onaylanır' },
  '5555555555554444': { behavior: 'approve', description: 'Onaylanır (Mastercard)' },
  '4000000000000002': { behavior: 'decline', code: 'INSUFFICIENT_FUNDS', message: 'Kart bakiyesi yetersiz' },
  '4000000000000069': { behavior: 'decline', code: 'EXPIRED_CARD', message: 'Kartın süresi dolmuş' },
  '4000000000000127': { behavior: 'decline', code: 'INCORRECT_CVC', message: 'Güvenlik kodu hatalı' },
  '4000000000000119': { behavior: 'slow', description: `${SLOW_RESPONSE_MS / 1000} sn gecikmeyle onaylanır (zaman aşımı senaryosu)` },
};

const charges = new Map(); // idempotencyKey -> sonuç
const chargesById = new Map(); // chargeId -> tahsilat
const refunds = new Map(); // idempotencyKey -> iade

// 3D Secure: gerçek sağlayıcıda kod kart sahibinin telefonuna SMS ile gider. Simülasyonda yanıtta döner,
// böylece arayüz "SMS'i" ekranda gösterebilir. Kart bilgisi yalnızca özet olarak tutulur.
const THREEDS_TTL_MS = Number(process.env.THREEDS_TTL_MS ?? 5 * 60_000);
const THREEDS_MAX_ATTEMPTS = 3;
const authentications = new Map(); // authenticationId -> doğrulama oturumu

const cardFingerprint = (number) => createHash('sha256').update(number).digest('hex');
const digits = (value) => String(value ?? '').replace(/\D/g, '');

/** Kartın biçimsel geçerliliği: gerçek bir 3D Secure başlamadan önce de bu kontroller yapılır. */
function checkCardFormat(card) {
  const number = digits(card?.cardNumber);
  if (!luhnValid(number)) return { code: 'INVALID_CARD', message: 'Kart numarası geçersiz' };
  const expiry = new Date(Number(card.expiryYear), Number(card.expiryMonth), 1);
  if (!(expiry > new Date())) return { code: 'EXPIRED_CARD', message: 'Kartın süresi dolmuş' };
  if (!/^[0-9]{3,4}$/.test(String(card.cvc ?? ''))) return { code: 'INVALID_CVC', message: 'Güvenlik kodu geçersiz' };
  return null;
}

/** Kart numarasının Luhn sağlama toplamı. */
export function luhnValid(number) {
  let sum = 0;
  let double = false;
  for (let i = number.length - 1; i >= 0; i -= 1) {
    let digit = Number(number[i]);
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return number.length >= 12 && sum % 10 === 0;
}

function decide(card, amountKurus) {
  const number = String(card?.cardNumber ?? '').replace(/\D/g, '');
  if (!luhnValid(number)) return { status: 'declined', code: 'INVALID_CARD', message: 'Kart numarası geçersiz' };
  const now = new Date();
  const expiry = new Date(Number(card.expiryYear), Number(card.expiryMonth), 1);
  if (!(expiry > now)) return { status: 'declined', code: 'EXPIRED_CARD', message: 'Kartın süresi dolmuş' };
  const rule = TEST_CARDS[number] ?? { behavior: 'approve' };
  if (rule.behavior === 'decline') return { status: 'declined', code: rule.code, message: rule.message };
  const chargeId = `ch_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
  chargesById.set(chargeId, { amountKurus, refundedKurus: 0 });
  return { status: 'approved', chargeId, slow: rule.behavior === 'slow' };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function send(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
}

async function readJson(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
}

async function handle(request, response) {
  const url = new URL(request.url, 'http://localhost');

  if (request.method === 'GET' && url.pathname === '/health') return send(response, 200, { status: 'ok' });
  if (request.method === 'GET' && url.pathname === '/test-cards') return send(response, 200, TEST_CARDS);

  if (request.method === 'POST' && url.pathname === '/charges') {
    const { idempotencyKey, amountKurus, card, authenticationId } = await readJson(request);
    if (!idempotencyKey || !(amountKurus > 0)) return send(response, 400, { error: 'idempotencyKey ve amountKurus zorunlu' });
    // Aynı anahtarla gelen tekrar istek: yeni tahsilat yapılmaz, ilk sonuç döner
    let result = charges.get(idempotencyKey);
    if (!result) {
      // İlk istek: 3D Secure doğrulaması bu kart için tamamlanmış ve henüz kullanılmamış olmalı
      const session = authentications.get(authenticationId);
      if (!session || !session.verified || session.consumed || session.fingerprint !== cardFingerprint(digits(card?.cardNumber))) {
        return send(response, 422, { code: 'THREEDS_REQUIRED', message: '3D Secure doğrulaması tamamlanmamış' });
      }
      session.consumed = true;
      result = decide(card, amountKurus);
      charges.set(idempotencyKey, result); // tahsilat yanıt gönderilmeden önce kaydedilir
      if (result.slow) await sleep(SLOW_RESPONSE_MS);
    }
    const { slow, ...body } = result;
    return send(response, 200, body);
  }

  if (request.method === 'POST' && url.pathname === '/3ds') {
    const { card } = await readJson(request);
    const problem = checkCardFormat(card);
    if (problem) return send(response, 422, problem);
    const authenticationId = `3ds_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const expiresAt = new Date(Date.now() + THREEDS_TTL_MS);
    authentications.set(authenticationId, {
      code,
      expiresAt,
      attemptsLeft: THREEDS_MAX_ATTEMPTS,
      verified: false,
      consumed: false,
      fingerprint: cardFingerprint(digits(card.cardNumber)),
    });
    return send(response, 200, { authenticationId, code, expiresAt: expiresAt.toISOString(), attemptsLeft: THREEDS_MAX_ATTEMPTS });
  }

  const verifyMatch = url.pathname.match(/^\/3ds\/([^/]+)\/verify$/);
  if (request.method === 'POST' && verifyMatch) {
    const session = authentications.get(decodeURIComponent(verifyMatch[1]));
    if (!session) return send(response, 404, { code: 'THREEDS_NOT_FOUND', message: 'Doğrulama oturumu bulunamadı' });
    if (session.expiresAt <= new Date()) return send(response, 410, { code: 'THREEDS_EXPIRED', message: 'Doğrulama kodunun süresi doldu' });
    if (session.attemptsLeft <= 0) return send(response, 423, { code: 'THREEDS_LOCKED', message: 'Çok fazla hatalı kod girildi' });
    const { code } = await readJson(request);
    if (String(code) !== session.code) {
      session.attemptsLeft -= 1;
      if (session.attemptsLeft <= 0) return send(response, 423, { code: 'THREEDS_LOCKED', message: 'Çok fazla hatalı kod girildi' });
      return send(response, 422, { code: 'THREEDS_CODE_INVALID', message: 'Doğrulama kodu hatalı', attemptsLeft: session.attemptsLeft });
    }
    session.verified = true;
    return send(response, 200, { verified: true });
  }

  const chargeMatch = url.pathname.match(/^\/charges\/(.+)$/);
  if (request.method === 'GET' && chargeMatch) {
    const result = charges.get(decodeURIComponent(chargeMatch[1]));
    if (!result) return send(response, 404, { error: 'Bu anahtarla tahsilat yok' });
    const { slow, ...body } = result;
    return send(response, 200, body);
  }

  if (request.method === 'POST' && url.pathname === '/refunds') {
    const { chargeId, amountKurus, idempotencyKey } = await readJson(request);
    const existing = refunds.get(idempotencyKey);
    if (existing) return send(response, 200, existing);
    const charge = chargesById.get(chargeId);
    if (!charge) return send(response, 404, { error: 'Tahsilat bulunamadı' });
    if (charge.refundedKurus + amountKurus > charge.amountKurus) return send(response, 409, { error: 'İade tutarı tahsilatı aşıyor' });
    charge.refundedKurus += amountKurus;
    const refund = { refundId: `re_${randomUUID().replace(/-/g, '').slice(0, 20)}`, chargeId, amountKurus };
    refunds.set(idempotencyKey, refund);
    return send(response, 200, refund);
  }

  return send(response, 404, { error: 'Bulunamadı' });
}

if (process.env.PROVIDER_NO_LISTEN !== 'true') {
  createServer((request, response) => {
    handle(request, response).catch((error) => send(response, 500, { error: error.message }));
  }).listen(PORT, () => console.log(JSON.stringify({ msg: `Ödeme sağlayıcısı simülatörü ${PORT} portunda` })));
}

export { handle };
