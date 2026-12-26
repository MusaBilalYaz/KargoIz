#!/usr/bin/env node
// Çalışan sistemi Gateway üzerinden uçtan uca dener:  node scripts/smoke-test.mjs
// Her adım ✓ veya ✗ ile yazdırılır; bir adım başarısız olursa betik 1 koduyla çıkar.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEMO_PASSWORD, fetchWithRetry, seedDemo } from './seed-demo.mjs';

const BASE = process.env.GATEWAY_URL ?? 'http://localhost:8000';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// .env dosyasından yönetici hesabını okur (küçük bir ayrıştırıcı; ek bağımlılık gerekmesin).
const env = Object.fromEntries(
  readFileSync(join(root, '.env'), 'utf8')
    .split(/\r?\n/)
    .map((line) => line.match(/^([A-Z0-9_]+)=(.*)$/))
    .filter(Boolean)
    .map(([, key, value]) => [key, value]),
);

// Adım başarısız olsa bile sonrakiler çalışır; sonda hata sayısına göre çıkış kodu verilir.
let failures = 0;
async function step(name, fn) {
  try {
    const detail = await fn();
    console.log(`  ✓ ${name}${detail ? ` (${detail})` : ''}`);
  } catch (error) {
    failures += 1;
    console.log(`  ✗ ${name}: ${error.message}`);
  }
}

async function call(method, path, { body, token, expect, headers = {} } = {}) {
  const response = await fetchWithRetry(`${BASE}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : undefined;
  if (expect !== undefined && response.status !== expect) {
    throw new Error(`beklenen ${expect}, gelen ${response.status}: ${text.slice(0, 200)}`);
  }
  return { status: response.status, data, headers: response.headers };
}

const unique = Date.now().toString(36);
const customer = { email: `musteri-${unique}@example.com`, password: 'Guclu-Sifre-123', fullName: 'Ayşe Yılmaz' };
let session;

console.log(`Kimlik servisi ve Gateway (${BASE})`);

await step('Müşteri kaydı', async () => {
  const { data, headers } = await call('POST', '/api/auth/register', { body: customer, expect: 201 });
  session = data;
  return `istek kimliği ${headers.get('x-request-id')}`;
});

await step('Yanlış şifre 401 döner', async () => {
  const { data } = await call('POST', '/api/auth/login', {
    body: { email: customer.email, password: 'Yanlis-Sifre-1' },
    expect: 401,
  });
  return data.code;
});

await step('Belirteçsiz istek Gateway tarafından reddedilir', async () => {
  await call('GET', '/api/users/me', { expect: 401 });
});

await step('Belirteçle kullanıcı bilgisi alınır', async () => {
  const { data } = await call('GET', '/api/users/me', { token: session.accessToken, expect: 200 });
  return `${data.email}, rol: ${data.role}`;
});

await step('Belirteç yenilenir, eski yenileme belirteci tekrar kullanılamaz', async () => {
  const old = session.refreshToken;
  const { data } = await call('POST', '/api/auth/refresh', { body: { refreshToken: old }, expect: 200 });
  const { data: reuse } = await call('POST', '/api/auth/refresh', { body: { refreshToken: old }, expect: 401 });
  session = data;
  return reuse.code;
});

await step('Müşteri personel hesabı açamaz (403)', async () => {
  const relogin = await call('POST', '/api/auth/login', {
    body: { email: customer.email, password: customer.password },
    expect: 200,
  });
  await call('POST', '/api/users', {
    token: relogin.data.accessToken,
    body: { email: `kurye-${unique}@kargo.local`, password: 'Kurye-Sifre-123', fullName: 'Mehmet Kurye', role: 'courier' },
    expect: 403,
  });
});

await step('Yönetici kurye hesabı açar', async () => {
  const admin = await call('POST', '/api/auth/login', {
    body: { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD },
    expect: 200,
  });
  const { data } = await call('POST', '/api/users', {
    token: admin.data.accessToken,
    body: { email: `kurye-${unique}@kargo.local`, password: 'Kurye-Sifre-123', fullName: 'Mehmet Kurye', role: 'courier' },
    expect: 201,
  });
  return `${data.email}, rol: ${data.role}`;
});

// ------------------------------------------------------------------ Gönderi ve ödeme sagası
// Servisler arası adımlar Kafka olaylarıyla ilerlediği için sonuçlar birkaç saniye içinde beklenir.
async function waitFor(description, probe, timeoutMs = 20_000) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeoutMs) {
    last = await probe();
    if (last.done) return last.value;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${timeoutMs / 1000} sn içinde gerçekleşmedi: ${description} (son durum: ${JSON.stringify(last?.value ?? null)})`);
}

const PARCEL = { originCity: 'İstanbul', destinationCity: 'Ankara', weightKg: 2, lengthCm: 30, widthCm: 20, heightCm: 15 };
const party = (name, city, district) => ({ name, phone: '05551112233', city, district, addressLine: 'Örnek Mah. Deneme Sok. No: 1' });
const card = (cardNumber) => ({ cardNumber, expiryMonth: 12, expiryYear: 2030, cvc: '123', cardHolder: 'AYSE YILMAZ' });
// Ödeme sağlayıcısı simülatörünün test kartları: onay, bakiye yetersiz (reddedilir), yavaş yanıt (8 sn gecikmeyle onaylanır).
const CARDS = { approve: '4111111111111111', insufficient: '4000000000000002', slow: '4000000000000119' };
let idSeq = 0;
const newKey = () => `smoke-${unique}-${++idSeq}`;

async function newShipment(token) {
  const { data: quote } = await call('POST', '/api/quotes', { body: PARCEL, expect: 201 });
  const { data: shipment } = await call('POST', '/api/shipments', {
    token,
    body: { quoteId: quote.quoteId, sender: party('Ayşe Yılmaz', 'İstanbul', 'Kadıköy'), recipient: party('Mehmet Demir', 'Ankara', 'Çankaya') },
    expect: 201,
  });
  // Ödeme kaydı, ShipmentRequested olayı Fiyat ve Ödeme servisine ulaşınca açılır
  await waitFor('ödeme kaydının açılması', async () => {
    const { status } = await call('GET', `/api/payments/${shipment.id}`, { token });
    return { done: status === 200, value: status };
  });
  return { quote, shipment };
}

// Ödeme iki adımlıdır: önce 3D Secure kodu alınır (simülasyonda yanıtta döner), sonra kodla ödeme yapılır
const authenticate = (token, shipmentId, cardNumber) =>
  call('POST', '/api/payments/authentications', { token, body: { shipmentId, ...card(cardNumber) } });

const payWith = (token, shipmentId, cardNumber, authentication, key = newKey()) =>
  call('POST', '/api/payments', {
    token,
    body: { shipmentId, ...card(cardNumber), authenticationId: authentication.authenticationId, code: authentication.code },
    headers: { 'Idempotency-Key': key },
  });

const pay = async (token, shipmentId, cardNumber, key = newKey()) => {
  const started = await authenticate(token, shipmentId, cardNumber);
  // Ödeme kapalıysa (deneme hakkı bitti, ödenmiş vb.) daha ilk adımda reddedilir
  if (started.status !== 200) return started;
  return payWith(token, shipmentId, cardNumber, started.data, key);
};

const waitStatus = (token, shipmentId, status) =>
  waitFor(`gönderinin ${status} durumuna geçmesi`, async () => {
    const { data } = await call('GET', `/api/shipments/${shipmentId}`, { token, expect: 200 });
    return { done: data.status === status, value: data.status === status ? data : data.status };
  });

console.log('\nGönderi ve ödeme sagası');

const buyer = (await call('POST', '/api/auth/login', { body: { email: customer.email, password: customer.password }, expect: 200 })).data;
let first;

await step('Ücret teklifi alınır (oturum gerekmez)', async () => {
  const { data } = await call('POST', '/api/quotes', { body: PARCEL, expect: 201 });
  return `${data.zone}, ücrete esas ${data.chargeableWeight}, toplam ${data.totalAmount} TL`;
});

await step('Gönderi "Ödeme Bekliyor" durumunda açılır, takip numarası henüz verilmez', async () => {
  first = await newShipment(buyer.accessToken);
  if (first.shipment.status !== 'PENDING_PAYMENT') throw new Error(`durum ${first.shipment.status}`);
  if (first.shipment.trackingNumber !== null) throw new Error('takip numarası ödeme öncesi görünmemeli');
  return `tutar ${first.shipment.price.total} TL`;
});

await step('Aynı teklifle ikinci gönderi açılamaz', async () => {
  const { data } = await call('POST', '/api/shipments', {
    token: buyer.accessToken,
    body: { quoteId: first.quote.quoteId, sender: party('Ayşe Yılmaz', 'İstanbul', 'Kadıköy'), recipient: party('Mehmet Demir', 'Ankara', 'Çankaya') },
    expect: 409,
  });
  return data.code;
});

await step('3D Secure: hatalı kod ödemeyi geçirmez ve deneme hakkından düşmez', async () => {
  const started = await authenticate(buyer.accessToken, first.shipment.id, CARDS.approve);
  if (started.status !== 200 || !/^\d{6}$/.test(started.data.code)) throw new Error(`kod üretilemedi: ${JSON.stringify(started.data)}`);
  const wrongCode = started.data.code === '000000' ? '111111' : '000000';
  const wrong = await payWith(buyer.accessToken, first.shipment.id, CARDS.approve, { ...started.data, code: wrongCode });
  if (wrong.status !== 422 || wrong.data.code !== 'THREEDS_CODE_INVALID') throw new Error(`beklenen THREEDS_CODE_INVALID, gelen ${wrong.status} ${wrong.data.code}`);
  const { data: payment } = await call('GET', `/api/payments/${first.shipment.id}`, { token: buyer.accessToken, expect: 200 });
  if (payment.attemptsUsed !== 0) throw new Error('hatalı kod deneme hakkından düşmemeli');
  return `kalan kod hakkı ${wrong.data.details.attemptsLeft}, ödeme deneme hakkı ${payment.attemptsLeft}`;
});

await step('Bakiyesi yetersiz kart reddedilir, deneme hakkı azalır', async () => {
  const key = newKey();
  const started = await authenticate(buyer.accessToken, first.shipment.id, CARDS.insufficient);
  const { status, data } = await payWith(buyer.accessToken, first.shipment.id, CARDS.insufficient, started.data, key);
  if (status !== 402) throw new Error(`beklenen 402, gelen ${status}`);
  const replay = await payWith(buyer.accessToken, first.shipment.id, CARDS.insufficient, started.data, key);
  const { data: payment } = await call('GET', `/api/payments/${first.shipment.id}`, { token: buyer.accessToken, expect: 200 });
  if (replay.status !== 402 || payment.attemptsUsed !== 1) throw new Error('aynı anahtarla tekrar istek yeni deneme sayılmamalı');
  return `${data.details.reason}, kalan hak ${data.details.attemptsLeft}; aynı anahtarla tekrar istek deneme sayılmadı`;
});

await step('Geç yanıt veren sağlayıcı: sonuç belirsiz (503), aynı anahtarla tekrar sorgulanınca ödeme tamamlanır', async () => {
  const key = newKey();
  const started = await authenticate(buyer.accessToken, first.shipment.id, CARDS.slow);
  const timedOut = await payWith(buyer.accessToken, first.shipment.id, CARDS.slow, started.data, key);
  if (timedOut.status !== 503) throw new Error(`beklenen 503, gelen ${timedOut.status}`);
  const { status, data } = await payWith(buyer.accessToken, first.shipment.id, CARDS.slow, started.data, key);
  if (status !== 200 || data.status !== 'PAID') throw new Error(`beklenen PAID, gelen ${status} ${data?.status ?? data?.code}`);
  return `${timedOut.data.code}, ardından ${data.status}, kullanılan deneme ${data.attemptsUsed}`;
});

await step('Ödeme olayıyla gönderi "Oluşturuldu" olur ve takip numarası atanır', async () => {
  const shipment = await waitStatus(buyer.accessToken, first.shipment.id, 'CREATED');
  if (!/^KT\d{12}$/.test(shipment.trackingNumber ?? '')) throw new Error(`takip numarası ${shipment.trackingNumber}`);
  return `${shipment.trackingNumber}, şubeye teslim son tarihi ${shipment.dropOffDeadline}`;
});

await step('Ödenmiş gönderiye ikinci ödeme yapılamaz', async () => {
  const { status, data } = await pay(buyer.accessToken, first.shipment.id, CARDS.approve);
  if (status !== 409) throw new Error(`beklenen 409, gelen ${status}`);
  return data.code;
});

await step('Müşteri iptal eder, ücret karta iade edilir (telafi adımı)', async () => {
  await call('POST', `/api/shipments/${first.shipment.id}/cancel`, { token: buyer.accessToken, expect: 200 });
  const payment = await waitFor('iadenin tamamlanması', async () => {
    const { data } = await call('GET', `/api/payments/${first.shipment.id}`, { token: buyer.accessToken, expect: 200 });
    return { done: data.status === 'REFUNDED', value: data.status === 'REFUNDED' ? data : data.status };
  });
  return `ödeme durumu ${payment.status}, ${payment.amount} TL`;
});

await step('Üç başarısız ödeme denemesinden sonra gönderi otomatik iptal edilir', async () => {
  const { shipment } = await newShipment(buyer.accessToken);
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const { status } = await pay(buyer.accessToken, shipment.id, CARDS.insufficient);
    if (status !== 402) throw new Error(`${attempt}. deneme: beklenen 402, gelen ${status}`);
  }
  const fourth = await pay(buyer.accessToken, shipment.id, CARDS.approve);
  if (fourth.status !== 409) throw new Error(`4. deneme reddedilmeli, gelen ${fourth.status}`);
  const cancelled = await waitStatus(buyer.accessToken, shipment.id, 'CANCELLED');
  return cancelled.cancelReason;
});

await step('Müşteri sayfadan ayrılsa bile yavaş ödeme kendiliğinden sonuçlanır (mutabakat görevi)', async () => {
  const { shipment } = await newShipment(buyer.accessToken);
  const timedOut = await pay(buyer.accessToken, shipment.id, CARDS.slow);
  if (timedOut.status !== 503) throw new Error(`beklenen 503, gelen ${timedOut.status}`);
  // Müşteri aynı anahtarla tekrar sormaz; servis yarım kalan ödemeyi kendisi sonuçlandırmalı
  const payment = await waitFor(
    'yarım kalan ödemenin sonuçlanması',
    async () => {
      const { data } = await call('GET', `/api/payments/${shipment.id}`, { token: buyer.accessToken, expect: 200 });
      return { done: data.status === 'PAID', value: data.status === 'PAID' ? data : data.status };
    },
    45_000,
  );
  const created = await waitStatus(buyer.accessToken, shipment.id, 'CREATED');
  return `ödeme ${payment.status}, gönderi ${created.status}`;
});

await step('Başka müşterinin gönderisi görüntülenemez', async () => {
  const other = await call('POST', '/api/auth/register', {
    body: { email: `diger-${unique}@example.com`, password: 'Guclu-Sifre-123', fullName: 'Can Öz' },
    expect: 201,
  });
  const { status } = await call('GET', `/api/shipments/${first.shipment.id}`, { token: other.data.accessToken });
  if (status !== 404) throw new Error(`beklenen 404, gelen ${status}`);
});

// ------------------------------------------------------------------ Şube, kurye ve takip
console.log('\nŞube, kurye ve takip');

let staff = {};
await step('Demo şubeleri, personel ve kurye hesapları kurulur (tekrar çalıştırılabilir)', async () => {
  const sessions = await seedDemo(BASE, { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD });
  staff = {
    istanbul: sessions['sube.istanbul@kargo.local'].accessToken,
    ankara: sessions['sube.ankara@kargo.local'].accessToken,
    izmir: sessions['sube.izmir@kargo.local'].accessToken,
    hub: sessions['merkez@kargo.local'].accessToken,
    courier: sessions['kurye.ankara@kargo.local'].accessToken,
  };
  return `${Object.keys(sessions).length} hesap, şifre ${DEMO_PASSWORD}`;
});

const MEASURED = { weightKg: 2, lengthCm: 30, widthCm: 20, heightCm: 15 };
const dispatch = (method, path, token, body, expect) => call(method, `/api/dispatch${path}`, { token, body, expect });
const move = (token, trackingNumber, type) => dispatch('POST', '/movements', token, { trackingNumber, type }, 200);

/** Ödenmiş ve şubeye bekleyen bir gönderi hazırlar; paket kaydı Şube ve Kurye servisinde açılana kadar bekler. */
async function paidShipment() {
  const { shipment } = await newShipment(buyer.accessToken);
  const paid = await pay(buyer.accessToken, shipment.id, CARDS.approve);
  if (paid.status !== 200) throw new Error(`ödeme başarısız: ${paid.status} ${JSON.stringify(paid.data)}`);
  const created = await waitStatus(buyer.accessToken, shipment.id, 'CREATED');
  await waitFor('paketin şubeye bildirilmesi', async () => {
    const { status } = await call('GET', `/api/dispatch/parcels/${created.trackingNumber}`, { token: staff.istanbul });
    return { done: status === 200, value: status };
  });
  return created;
}

/** Kabulden Ankara şubesine varışa kadar tüm transfer adımları. */
async function carryToAnkara(trackingNumber) {
  await dispatch('POST', '/acceptances', staff.istanbul, { trackingNumber, ...MEASURED }, 200);
  await move(staff.istanbul, trackingNumber, 'DEPART');
  await move(staff.hub, trackingNumber, 'ARRIVE');
  await move(staff.hub, trackingNumber, 'DEPART');
  await move(staff.ankara, trackingNumber, 'ARRIVE');
}

async function assignAndStart(trackingNumber) {
  const { data } = await dispatch('POST', '/assignments', staff.ankara, {
    courierId: (await call('GET', '/api/couriers', { token: staff.ankara, expect: 200 })).data.find((c) => c.fullName === 'Kemal Yıldız').id,
    trackingNumbers: [trackingNumber],
  }, 200);
  if (data.assigned.length !== 1) throw new Error(`atama yapılamadı: ${JSON.stringify(data.skipped)}`);
  await call('POST', '/api/courier/tasks/start', { token: staff.courier, expect: 200 });
  return data.assigned[0].id;
}

let parcel;
await step('Takip sayfası giriş istemez; yeni gönderi "Gönderi oluşturuldu" görünür, adlar maskelenir', async () => {
  parcel = await paidShipment();
  const view = await waitFor('takip kaydının açılması', async () => {
    const { status, data } = await call('GET', `/api/tracking/${parcel.trackingNumber}`);
    return { done: status === 200, value: status === 200 ? data : status };
  });
  if (view.status !== 'CREATED') throw new Error(`durum ${view.status}`);
  if (JSON.stringify(view).includes('Mehmet') || JSON.stringify(view).includes('Demir')) throw new Error('alıcı adı maskelenmeden döndü');
  return `${view.statusLabel}, alıcı ${view.recipientMasked}`;
});

await step('Müşteri şube uçlarına erişemez (403), kimliksiz istek Gateway\'de durur (401)', async () => {
  await call('GET', '/api/dispatch/parcels', { token: buyer.accessToken, expect: 403 });
  await call('GET', '/api/dispatch/parcels', { expect: 401 });
});

await step('Geçersiz ve bilinmeyen takip numarası: 400 ve 404', async () => {
  const bad = await call('GET', '/api/tracking/ABC', { expect: 400 });
  const missing = await call('GET', '/api/tracking/KT999999999999', { expect: 404 });
  return `${bad.data.code}, ${missing.data.code}`;
});

await step('Başka şehirdeki şube paketi kabul edemez (409)', async () => {
  const { data } = await dispatch('POST', '/acceptances', staff.ankara, { trackingNumber: parcel.trackingNumber, ...MEASURED }, 409);
  return data.code;
});

await step('Ölçüm beyandan büyükse fark ücreti tahsil edilmeden kabul edilmez (409)', async () => {
  const { data } = await dispatch('POST', '/acceptances', staff.istanbul, { trackingNumber: parcel.trackingNumber, ...MEASURED, lengthCm: 80 }, 409);
  return data.code;
});

await step('Kabul → transfer merkezi → varış şubesi; gönderi durumu her adımda güncellenir', async () => {
  await carryToAnkara(parcel.trackingNumber);
  await waitStatus(buyer.accessToken, parcel.id, 'AT_DESTINATION_BRANCH');
  return 'Varış şubesinde';
});

await step('Yanlış şehirdeki şubede varış kaydı yapılamaz', async () => {
  const other = await paidShipment();
  await dispatch('POST', '/acceptances', staff.istanbul, { trackingNumber: other.trackingNumber, ...MEASURED }, 200);
  await move(staff.istanbul, other.trackingNumber, 'DEPART');
  const { data } = await dispatch('POST', '/movements', staff.izmir, { trackingNumber: other.trackingNumber, type: 'ARRIVE' }, 409);
  return data.code;
});

await step('Kurye atanır, dağıtıma çıkar; teslim edilemezse paket şubeye döner', async () => {
  const taskId = await assignAndStart(parcel.trackingNumber);
  await waitStatus(buyer.accessToken, parcel.id, 'OUT_FOR_DELIVERY');
  await call('POST', `/api/courier/tasks/${taskId}/fail`, { token: staff.courier, body: { reason: 'RECIPIENT_ABSENT' }, expect: 200 });
  await waitStatus(buyer.accessToken, parcel.id, 'DELIVERY_FAILED');
});

await step('İkinci denemede adreste teslim edilir; takip sayfasında teslim alan maskelenir', async () => {
  const taskId = await assignAndStart(parcel.trackingNumber);
  await call('POST', `/api/courier/tasks/${taskId}/deliver`, { token: staff.courier, body: { receivedBy: 'Fatma Demir', relationship: 'FAMILY_MEMBER' }, expect: 200 });
  await waitStatus(buyer.accessToken, parcel.id, 'DELIVERED');
  const view = await waitFor('takip sayfasının güncellenmesi', async () => {
    const { data } = await call('GET', `/api/tracking/${parcel.trackingNumber}`, { expect: 200 });
    return { done: data.status === 'DELIVERED', value: data.status === 'DELIVERED' ? data : data.status };
  });
  const text = JSON.stringify(view);
  if (text.includes('Fatma') || text.includes('Kemal')) throw new Error('kişisel veri takip sayfasına sızdı');
  return `${view.events.length} hareket, son: ${view.events.at(-1).title}`;
});

await step('Alıcı reddederse iade başlar; paket göndericiye kimlik kontrolüyle teslim edilir', async () => {
  const returning = await paidShipment();
  await carryToAnkara(returning.trackingNumber);
  const taskId = await assignAndStart(returning.trackingNumber);
  await call('POST', `/api/courier/tasks/${taskId}/fail`, { token: staff.courier, body: { reason: 'REFUSED' }, expect: 200 });
  await waitStatus(buyer.accessToken, returning.id, 'RETURNING');
  await move(staff.ankara, returning.trackingNumber, 'DEPART');
  await move(staff.hub, returning.trackingNumber, 'ARRIVE');
  await move(staff.hub, returning.trackingNumber, 'DEPART');
  await move(staff.istanbul, returning.trackingNumber, 'ARRIVE');
  const wrong = await dispatch('POST', '/handovers', staff.istanbul, { trackingNumber: returning.trackingNumber, idName: 'Mehmet Demir' }, 422);
  await dispatch('POST', '/handovers', staff.istanbul, { trackingNumber: returning.trackingNumber, idName: 'Ayşe Yılmaz' }, 200);
  await waitStatus(buyer.accessToken, returning.id, 'RETURNED_TO_SENDER');
  return `yanlış kimlik: ${wrong.data.code}`;
});

await step('Alıcı paketi şubeden kimliğiyle teslim alabilir', async () => {
  const pickup = await paidShipment();
  await carryToAnkara(pickup.trackingNumber);
  await dispatch('POST', '/handovers', staff.ankara, { trackingNumber: pickup.trackingNumber, idName: 'Mehmet Demir' }, 200);
  await waitStatus(buyer.accessToken, pickup.id, 'DELIVERED');
});

// ------------------------------------------------------------------ Bildirim, rota ve canlı konum
console.log('\nBildirim, rota ve canlı konum');

let admin;
let live = {};
const notifications = async (query = '') => (await call('GET', `/api/notifications?pageSize=100${query}`, { token: admin, expect: 200 })).data.items;
const findNotification = (list, predicate) => list.find(predicate);

await step('Yönetici giriş yapar; müşteri bildirim kayıtlarını göremez (403), kimliksiz istek 401 alır', async () => {
  admin = (await call('POST', '/api/auth/login', { body: { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD }, expect: 200 })).data.accessToken;
  await call('GET', '/api/notifications', { token: buyer.accessToken, expect: 403 });
  await call('GET', '/api/notifications', { expect: 401 });
  await call('GET', '/api/live/couriers', { token: buyer.accessToken, expect: 403 });
  await call('GET', '/api/live/couriers', { expect: 401 });
});

await step('Gönderi oluşunca göndericiye e-posta kaydı düşer ve gönderilir (FR-26, FR-27)', async () => {
  const shipment = await paidShipment();
  live.shipment = shipment;
  const record = await waitFor('gönderi bildiriminin gönderilmesi', async () => {
    const list = await notifications('&channel=EMAIL');
    const found = findNotification(list, (n) => n.kind === 'SHIPMENT_CREATED' && n.trackingNumber === shipment.trackingNumber);
    return { done: found?.status === 'SENT', value: found?.status ?? null };
  });
  const list = await notifications('&channel=EMAIL');
  const mail = findNotification(list, (n) => n.kind === 'SHIPMENT_CREATED' && n.trackingNumber === shipment.trackingNumber);
  if (mail.recipient !== customer.email) throw new Error(`alıcı ${mail.recipient}`);
  if (list.filter((n) => n.kind === 'SHIPMENT_CREATED' && n.trackingNumber === shipment.trackingNumber).length !== 1) throw new Error('mükerrer bildirim');
  return `${mail.subject}`;
});

await step('Kurye rotasını ister: kapasiteye uyan duraklar sıralanır, Rota servisi yanıt verir (FR-31, FR-32)', async () => {
  await carryToAnkara(live.shipment.trackingNumber);
  const courierId = (await call('GET', '/api/couriers', { token: staff.ankara, expect: 200 })).data.find((c) => c.fullName === 'Kemal Yıldız').id;
  const { data } = await dispatch('POST', '/assignments', staff.ankara, { courierId, trackingNumbers: [live.shipment.trackingNumber] }, 200);
  if (data.assigned.length !== 1) throw new Error(`atama yapılamadı: ${JSON.stringify(data.skipped)}`);
  const route = (await call('POST', '/api/courier/tasks/route', { token: staff.courier, expect: 200 })).data;
  if (route.stops.length < 1) throw new Error('rota boş');
  if (!route.optimized) throw new Error(`rota optimize edilemedi: ${route.message}`);
  // Yol çizgisi OSRM'e (internet) bağlıdır; ulaşılamazsa düz çizgi gelir ve test başarısız sayılmaz.
  if (!Array.isArray(route.geometry) || route.geometry.length < route.stops.length + 2) throw new Error('rota çizgisi yok');
  return `${route.stops.length} durak, ${route.totalDistanceKm} km, yöntem ${route.solver}, çizgi ${route.pathSource === 'ROAD' ? 'karayolu' : 'düz (yol servisine ulaşılamadı)'}`;
});

await step('Dağıtıma çıkışta alıcıya canlı izleme bağlantısı SMS ile gider (FR-29)', async () => {
  await call('POST', '/api/courier/tasks/start', { token: staff.courier, expect: 200 });
  await waitStatus(buyer.accessToken, live.shipment.id, 'OUT_FOR_DELIVERY');
  const sms = await waitFor('canlı izleme SMS\'inin gönderilmesi', async () => {
    const list = await notifications('&channel=SMS');
    const found = findNotification(list, (n) => n.kind === 'TRACKING_LINK' && n.trackingNumber === live.shipment.trackingNumber && n.status === 'SENT');
    return { done: Boolean(found), value: found ?? null };
  }, 30_000);
  const match = sms.body.match(/\/takip\/KT\d+\?k=([A-Za-z0-9._-]+)/);
  if (!match) throw new Error(`SMS metninde bağlantı yok: ${sms.body}`);
  live.token = match[1];
  if (!/\*\*\*/.test(sms.recipient)) throw new Error('telefon numarası kayıtta maskelenmemiş');
  return `numara ${sms.recipient}`;
});

await step('Bağlantı giriş istemeden açılır; kurye adı kısaltılır, adres koordinatı döner', async () => {
  const { data } = await call('GET', `/api/live/links/${live.token}`, { expect: 200 });
  if (data.status !== 'ACTIVE') throw new Error(`durum ${data.status}`);
  if (!/^\S+ \S\.$/.test(data.courierName)) throw new Error(`kurye adı kısaltılmamış: ${data.courierName}`);
  if (!data.destination) throw new Error('varış noktası yok');
  await call('GET', '/api/live/links/gecersiz-belirtec', { expect: 404 });
  return data.courierName;
});

await step('Simülatör konum gönderir; bağlantıdan ve göndericinin hesabından görünür (FR-28)', async () => {
  const view = await waitFor('kurye konumunun görünmesi', async () => {
    const { data } = await call('GET', `/api/live/links/${live.token}`, { expect: 200 });
    return { done: data.location !== null, value: data.location ?? null };
  }, 60_000);
  const own = await call('GET', `/api/live/shipments/${live.shipment.id}`, { token: buyer.accessToken, expect: 200 });
  if (!own.data.location) throw new Error('göndericinin görünümünde konum yok');
  return `${view.lat}, ${view.lng}`;
});

await step('Yönetici tüm aktif kuryeleri tek listede görür (FR-30); başka müşteri bu paketi izleyemez', async () => {
  const list = (await call('GET', '/api/live/couriers', { token: admin, expect: 200 })).data;
  const courier = list.find((c) => c.stops.some((stop) => stop.trackingNumber === live.shipment.trackingNumber));
  if (!courier) throw new Error('kurye yönetici listesinde yok');
  const stranger = (await call('POST', '/api/auth/register', { body: { email: `yabanci-${unique}@example.com`, password: 'Guclu-Sifre-123', fullName: 'Başka Müşteri' }, expect: 201 })).data;
  await call('GET', `/api/live/shipments/${live.shipment.id}`, { token: stranger.accessToken, expect: 403 });
  return `${courier.courierName}, ${courier.stops.length} durak`;
});

await step('Teslimattan sonra bağlantı kapanır (410), gönderici ve alıcı bilgilendirilir', async () => {
  const task = (await call('GET', '/api/courier/tasks', { token: staff.courier, expect: 200 })).data.find((t) => t.trackingNumber === live.shipment.trackingNumber);
  await call('POST', `/api/courier/tasks/${task.id}/deliver`, { token: staff.courier, body: { receivedBy: 'Mehmet Demir', relationship: 'SELF' }, expect: 200 });
  await waitStatus(buyer.accessToken, live.shipment.id, 'DELIVERED');
  const closed = await waitFor('bağlantının kapanması', async () => {
    const { status, data } = await call('GET', `/api/live/links/${live.token}`);
    return { done: status === 410, value: status };
  });
  const response = await call('GET', `/api/live/links/${live.token}`, { expect: 410 });
  if (response.data.details?.status !== 'DELIVERED') throw new Error(`kapanış durumu ${response.data.details?.status}`);
  const sent = await waitFor('teslim bildirimlerinin gönderilmesi', async () => {
    const list = (await notifications()).filter((n) => n.kind === 'DELIVERED' && n.trackingNumber === live.shipment.trackingNumber && n.status === 'SENT');
    return { done: list.length === 2, value: list.map((n) => n.channel) };
  }, 30_000);
  const couriers = (await call('GET', '/api/live/couriers', { token: admin, expect: 200 })).data;
  if (couriers.some((c) => c.stops.some((stop) => stop.trackingNumber === live.shipment.trackingNumber))) throw new Error('teslim edilen paket kurye durağı olarak kalmış');
  return `bildirimler: ${sent.join(', ')}`;
});

console.log('\nYönetici istatistikleri');

await step('Gönderi, ödeme ve bildirim özetleri yalnızca yöneticiye açılır ve dolu gelir', async () => {
  for (const name of ['shipments', 'payments', 'notifications']) {
    await call('GET', `/api/admin/stats/${name}`, { token: buyer.accessToken, expect: 403 });
    await call('GET', `/api/admin/stats/${name}`, { expect: 401 });
  }
  const shipments = (await call('GET', '/api/admin/stats/shipments', { token: admin, expect: 200 })).data;
  const payments = (await call('GET', '/api/admin/stats/payments', { token: admin, expect: 200 })).data;
  const notified = (await call('GET', '/api/admin/stats/notifications', { token: admin, expect: 200 })).data;
  if (shipments.total < 1 || shipments.byStatus.length !== 12 || shipments.perDay.length !== 14) throw new Error('gönderi özeti eksik');
  if (payments.collectedKurus < 1 || payments.netKurus !== payments.collectedKurus - payments.refundedKurus) throw new Error('ödeme özeti tutarsız');
  if (notified.total < 1 || notified.byChannel.length !== 2) throw new Error('bildirim özeti eksik');
  return `${shipments.total} gönderi, net ${(payments.netKurus / 100).toFixed(2)} TL, ${notified.total} bildirim`;
});

console.log(failures === 0 ? '\nTüm adımlar başarılı.' : `\n${failures} adım başarısız.`);
process.exit(failures === 0 ? 0 : 1);
