#!/usr/bin/env node
// Arayüzü ve rotaları denemek için farklı aşamalarda örnek gönderiler üretir:
//   node scripts/seed-shipments.mjs
// Önce demo şubeleri/hesapları kurar (seed-demo), sonra "musteri@kargo.local" müşterisi adına gönderiler açar,
// öder ve gerçek uç noktalar üzerinden ilerletir. Her çalıştırmada yeni gönderiler eklenir.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEMO_PASSWORD, fetchWithRetry, seedDemo } from './seed-demo.mjs';

const BASE = process.env.GATEWAY_URL ?? 'http://localhost:8000';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// .env dosyasından yönetici hesabını okumak için küçük bir ayrıştırıcı; dotenv bağımlılığı eklememek için elle yazıldı.
const env = Object.fromEntries(
  readFileSync(join(root, '.env'), 'utf8')
    .split(/\r?\n/)
    .map((line) => line.match(/^([A-Z0-9_]+)=(.*)$/))
    .filter(Boolean)
    .map(([, key, value]) => [key, value]),
);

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
    throw new Error(`${method} ${path}: beklenen ${expect}, gelen ${response.status}: ${text.slice(0, 200)}`);
  }
  return { status: response.status, data };
}

// Olaylar Kafka ile asenkron işlendiği için bir durumun oluşmasını yoklayarak bekler.
async function waitFor(description, probe, timeoutMs = 20_000) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeoutMs) {
    last = await probe();
    if (last.done) return last.value;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${timeoutMs / 1000} sn içinde gerçekleşmedi: ${description}`);
}

const PARCEL = { originCity: 'İstanbul', destinationCity: 'Ankara', weightKg: 2, lengthCm: 30, widthCm: 20, heightCm: 15 };
// Şubede ölçülen değerler beyanla aynı seçildi; böylece fark ücreti çıkmaz.
const MEASURED = { weightKg: 2, lengthCm: 30, widthCm: 20, heightCm: 15 };
const party = (name, city, district, addressLine = 'Örnek Mah. Deneme Sok. No: 1') => ({ name, phone: '05551112233', city, district, addressLine });
// Farklı ilçe ve sokaklar: rota ve harita demosunda duraklar aynı noktaya yığılmasın (koordinat ilçe ve adresten türetilir).
const RECIPIENTS = [
  ['Mehmet Demir', 'Çankaya', 'Kızılay Mah. Atatürk Blv. No: 21'],
  ['Zeynep Acar', 'Keçiören', 'Etlik Mah. Fatih Cad. No: 8'],
  ['Ali Veli Kara', 'Yenimahalle', 'Batıkent Mah. İstasyon Sok. No: 14'],
  ['Elif Sönmez', 'Mamak', 'Mutlu Mah. Gül Sok. No: 3'],
  ['Hasan Polat', 'Etimesgut', 'Eryaman Mah. Çınar Cad. No: 27'],
  ['Gül Aydın', 'Altındağ', 'Ulus Mah. Hisarpark Cad. No: 6'],
  ['Can Öztürk', 'Çankaya', 'Bahçelievler Mah. 7. Cad. No: 12'],
  ['Ayten Er', 'Sincan', 'Fatih Mah. Lale Sok. No: 9'],
];
// Alıcı listesinde sırayla ilerlemek için sayaç.
let n = 0;

const customer = { email: 'musteri@kargo.local', password: DEMO_PASSWORD, fullName: 'Ayşe Yılmaz' };
// Müşteri önceki çalıştırmada kaydolduysa 409 gelir; bu normaldir, betik tekrar çalıştırılabilir.
const registered = await call('POST', '/api/auth/register', { body: customer });
if (![201, 409].includes(registered.status)) throw new Error(`müşteri kaydı başarısız: ${registered.status}`);
const buyer = (await call('POST', '/api/auth/login', { body: { email: customer.email, password: customer.password }, expect: 200 })).data.accessToken;

const sessions = await seedDemo(BASE, { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD });
const staff = {
  istanbul: sessions['sube.istanbul@kargo.local'].accessToken,
  ankara: sessions['sube.ankara@kargo.local'].accessToken,
  hub: sessions['merkez@kargo.local'].accessToken,
  courier: sessions['kurye.ankara@kargo.local'].accessToken,
};
const courierId = (await call('GET', '/api/couriers', { token: staff.ankara, expect: 200 })).data.find((c) => c.fullName === 'Kemal Yıldız').id;

const dispatch = (method, path, token, body) => call(method, `/api/dispatch${path}`, { token, body, expect: 200 });
const move = (token, trackingNumber, type) => dispatch('POST', '/movements', token, { trackingNumber, type });

// Teklif alır, gönderiyi açar ve ödeme kaydının oluşmasını bekler (kayıt Kafka olayıyla gelir).
async function openShipment() {
  const [name, district, addressLine] = RECIPIENTS[n++ % RECIPIENTS.length];
  const { data: quote } = await call('POST', '/api/quotes', { body: PARCEL, expect: 201 });
  const { data: shipment } = await call('POST', '/api/shipments', {
    token: buyer,
    body: { quoteId: quote.quoteId, sender: party('Ayşe Yılmaz', 'İstanbul', 'Kadıköy'), recipient: party(name, 'Ankara', district, addressLine) },
    expect: 201,
  });
  await waitFor('ödeme kaydı', async () => ({ done: (await call('GET', `/api/payments/${shipment.id}`, { token: buyer })).status === 200 }));
  return shipment;
}

// Kartla ödemeyi tamamlar (3D Secure kodu simülasyonda yanıtta döner), sonra gönderinin "Oluşturuldu"ya
// geçmesini ve paketin şubeye bildirilmesini bekler.
async function paidShipment() {
  const shipment = await openShipment();
  const card = { cardNumber: '4111111111111111', expiryMonth: 12, expiryYear: 2030, cvc: '123', cardHolder: 'AYSE YILMAZ' };
  const auth = (await call('POST', '/api/payments/authentications', { token: buyer, body: { shipmentId: shipment.id, ...card }, expect: 200 })).data;
  await call('POST', '/api/payments', {
    token: buyer,
    body: { shipmentId: shipment.id, ...card, authenticationId: auth.authenticationId, code: auth.code },
    headers: { 'Idempotency-Key': `seed-${Date.now()}-${n}` },
    expect: 200,
  });
  const created = await waitFor('gönderinin oluşması', async () => {
    const { data } = await call('GET', `/api/shipments/${shipment.id}`, { token: buyer, expect: 200 });
    return { done: data.status === 'CREATED', value: data };
  });
  await waitFor('paketin şubeye bildirilmesi', async () => ({
    done: (await call('GET', `/api/dispatch/parcels/${created.trackingNumber}`, { token: staff.istanbul })).status === 200,
  }));
  return created;
}

const accept = (no) => dispatch('POST', '/acceptances', staff.istanbul, { trackingNumber: no, ...MEASURED });
// Yardımcılar: kabul, transfer merkezine, varış şubesine. Her biri bir öncekini de yapar.
const toHub = async (no) => { await accept(no); await move(staff.istanbul, no, 'DEPART'); await move(staff.hub, no, 'ARRIVE'); };
const toAnkara = async (no) => { await toHub(no); await move(staff.hub, no, 'DEPART'); await move(staff.ankara, no, 'ARRIVE'); };
const assign = async (no) => {
  const { data } = await dispatch('POST', '/assignments', staff.ankara, { courierId, trackingNumbers: [no] });
  if (data.assigned.length !== 1) throw new Error(`atama yapılamadı: ${JSON.stringify(data.skipped)}`);
  return data.assigned[0].id;
};
const start = () => call('POST', '/api/courier/tasks/start', { token: staff.courier, expect: 200 });

const report = [];
const add = (label, shipment) => report.push([label, shipment.trackingNumber ?? '(ödeme sonrası atanır)']);

console.log('Örnek gönderiler hazırlanıyor (birkaç saniye sürer)...');
add('Ödeme bekliyor', await openShipment());

add('Oluşturuldu: İstanbul şubesine teslim bekleniyor', await paidShipment());

let s = await paidShipment();
await accept(s.trackingNumber);
add('İstanbul şubesinde kabul edildi', s);

s = await paidShipment();
await accept(s.trackingNumber); await move(staff.istanbul, s.trackingNumber, 'DEPART');
add('Transfer merkezine yolda', s);

s = await paidShipment();
await toHub(s.trackingNumber);
add('Transfer merkezinde', s);

s = await paidShipment();
await toAnkara(s.trackingNumber);
add('Ankara şubesinde: kurye ataması bekliyor', s);

s = await paidShipment();
await toAnkara(s.trackingNumber);
const failedTask = await assign(s.trackingNumber);
await start();
await call('POST', `/api/courier/tasks/${failedTask}/fail`, { token: staff.courier, body: { reason: 'RECIPIENT_ABSENT' }, expect: 200 });
add('Teslim edilemedi (1. deneme), şubede yeniden atama bekliyor', s);

s = await paidShipment();
await toAnkara(s.trackingNumber);
const deliveredTask = await assign(s.trackingNumber);
await start();
await call('POST', `/api/courier/tasks/${deliveredTask}/deliver`, { token: staff.courier, body: { receivedBy: 'Fatma Demir', relationship: 'FAMILY_MEMBER' }, expect: 200 });
add('Teslim edildi', s);

// Kurye kapasitesi (20 desi) dolduysa bu iki örnek atlanır; önceki çalıştırmalardan kalan görevler yer tutar.
try {
  s = await paidShipment();
  await toAnkara(s.trackingNumber);
  await assign(s.trackingNumber);
  await start();
  add('Dağıtımda (kurye ekranında açık görev)', s);

  s = await paidShipment();
  await toAnkara(s.trackingNumber);
  await assign(s.trackingNumber);
  add('Kuryeye atandı, dağıtıma çıkmadı', s);
} catch (error) {
  console.log(`  (kurye örnekleri atlandı: ${error.message})`);
}

console.log('\nHazır. Takip numaraları (http://localhost:3000/takip/<numara>):');
for (const [label, no] of report) console.log(`  ${no.padEnd(16)} ${label}`);
console.log(`\nMüşteri girişi: ${customer.email} / ${DEMO_PASSWORD}  (gönderilerim: http://localhost:3000)`);
