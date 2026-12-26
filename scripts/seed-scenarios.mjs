#!/usr/bin/env node
// Çok kullanıcılı, çok kuryeli ve çok hatlı bir deneme verisi üretir:
//   node scripts/seed-scenarios.mjs
// - 4 müşteri, 8 kurye (3 şehir), gönderen/alıcı için ayrı ad ve adresler
// - Hatlar: İstanbul↔Ankara, Ankara↔İzmir, İzmir↔İstanbul (transfer merkezi Eskişehir üzerinden)
// - Gönderiler her aşamada: ödeme bekleyen, şubede, transferde, merkezde, varış şubesinde, dağıtımda, teslim edilmiş, teslim edilememiş
// - Birkaç kurye aynı anda dağıtımda; ikisi için görevler atanmış ama dağıtıma çıkılmamış
// Her çalıştırmada yeni gönderiler eklenir (mevcut veriyi silmez). Kurye kapasitesi dolarsa ilgili kurye atlanır.
// Her şey gerçek uç noktalar üzerinden yapılır; yalnızca yerel geliştirme içindir.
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

async function call(method, path, { body, token, expect, headers = {} } = {}) {
  const response = await fetchWithRetry(`${BASE}${path}`, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : undefined;
  if (expect !== undefined && response.status !== expect) throw new Error(`${method} ${path}: beklenen ${expect}, gelen ${response.status}: ${text.slice(0, 200)}`);
  return { status: response.status, data };
}

// Kafka olayları asenkron işlendiği için bir durumun oluşmasını yoklayarak bekler.
async function waitFor(description, probe, timeoutMs = 30_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const result = await probe();
    if (result.done) return result.value;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`${timeoutMs / 1000} sn içinde gerçekleşmedi: ${description}`);
}

// ------------------------------------------------------------------ Veri havuzları
const CUSTOMERS = [
  { email: 'musteri@kargo.local', fullName: 'Ayşe Yılmaz', city: 'İstanbul', district: 'Kadıköy', addressLine: 'Caferağa Mah. Moda Cad. No: 41 D: 3' },
  { email: 'musteri2@kargo.local', fullName: 'Burak Koç', city: 'Ankara', district: 'Çankaya', addressLine: 'Oran Mah. Kuzey Sok. No: 9' },
  { email: 'musteri3@kargo.local', fullName: 'Selma Aksoy', city: 'İzmir', district: 'Karşıyaka', addressLine: 'Bostanlı Mah. Cemal Gürsel Cad. No: 120' },
  { email: 'musteri4@kargo.local', fullName: 'Tarık Uslu', city: 'İstanbul', district: 'Beşiktaş', addressLine: 'Levent Mah. Büyükdere Cad. No: 80' },
];

const PEOPLE = [
  'Mehmet Demir', 'Zeynep Acar', 'Ali Veli Kara', 'Elif Sönmez', 'Hasan Polat', 'Gül Aydın', 'Can Öztürk', 'Ayten Er', 'Mert Bulut', 'Dilara Çelik',
  'Oğuz Tekin', 'Seda Yavuz', 'Kaan Erdem', 'Nihan Güneş', 'Emre Doğan', 'Pınar Kurt', 'Volkan Arı', 'Hülya Toprak', 'Sinan Bozkurt', 'Ebru Çiftçi',
  'Tolga Akın', 'Merve Şen', 'Barış Korkmaz', 'İrem Taş', 'Yusuf Aslan', 'Nazlı Karaca', 'Okan Yurt', 'Derya Işık', 'Furkan Eren', 'Sibel Güler',
  'Ramazan Ölmez', 'Aslı Turan', 'Cengiz Ateş', 'Burcu Önal', 'Levent Sarı', 'Esra Özer', 'Kadir Başaran', 'Tuğba Yıldırım', 'Erkan Coşkun', 'Melek Duman',
];

const ADDRESSES = {
  Ankara: [
    ['Çankaya', 'Kızılay Mah. Atatürk Blv. No: 21'], ['Keçiören', 'Etlik Mah. Fatih Cad. No: 8'], ['Yenimahalle', 'Batıkent Mah. İstasyon Sok. No: 14'],
    ['Mamak', 'Mutlu Mah. Gül Sok. No: 3'], ['Etimesgut', 'Eryaman Mah. Çınar Cad. No: 27'], ['Altındağ', 'Ulus Mah. Hisarpark Cad. No: 6'],
    ['Çankaya', 'Bahçelievler Mah. 7. Cad. No: 12'], ['Sincan', 'Fatih Mah. Lale Sok. No: 9'], ['Gölbaşı', 'İncek Mah. Göksu Sok. No: 17'],
    ['Pursaklar', 'Merkez Mah. Yıldırım Cad. No: 33'], ['Yenimahalle', 'Demetevler Mah. 1. Cad. No: 52'], ['Çankaya', 'Ayrancı Mah. Turan Güneş Blv. No: 70'],
    ['Keçiören', 'Aktepe Mah. Kuşcağız Sok. No: 4'], ['Mamak', 'Tuzluçayır Mah. Karabük Sok. No: 11'], ['Etimesgut', 'Elvankent Mah. Park Sok. No: 5'],
  ],
  İzmir: [
    ['Konak', 'Alsancak Mah. Kıbrıs Şehitleri Cad. No: 58'], ['Karşıyaka', 'Mavişehir Mah. Anadolu Cad. No: 16'], ['Bornova', 'Kazımdirik Mah. Ankara Cad. No: 99'],
    ['Buca', 'Şirinyer Mah. Menderes Cad. No: 24'], ['Bayraklı', 'Adalet Mah. Manas Blv. No: 35'], ['Çiğli', 'Atatürk Mah. 1. Sok. No: 7'],
    ['Gaziemir', 'Atıfbey Mah. Sarnıç Cad. No: 13'], ['Narlıdere', 'Sahilevleri Mah. Gazi Cad. No: 2'], ['Konak', 'Güzelyalı Mah. Mithatpaşa Cad. No: 140'],
    ['Karşıyaka', 'Yamanlar Mah. Ordu Cad. No: 21'], ['Bornova', 'Evka 3 Mah. Mustafa Kemal Cad. No: 48'], ['Buca', 'Kozağaç Mah. Yıldız Sok. No: 6'],
    ['Çiğli', 'Balatçık Mah. Çiçek Sok. No: 19'], ['Bayraklı', 'Mansuroğlu Mah. Mavişehir Cad. No: 77'],
  ],
  İstanbul: [
    ['Kadıköy', 'Fenerbahçe Mah. Bağdat Cad. No: 310'], ['Üsküdar', 'Acıbadem Mah. Çeçen Sok. No: 15'], ['Beşiktaş', 'Etiler Mah. Nispetiye Cad. No: 64'],
    ['Şişli', 'Mecidiyeköy Mah. Büyükdere Cad. No: 101'], ['Bakırköy', 'Ataköy Mah. 9. Kısım Sok. No: 8'], ['Ataşehir', 'Atatürk Mah. Ihlamur Sok. No: 22'],
    ['Maltepe', 'Cevizli Mah. Bağdat Cad. No: 44'], ['Pendik', 'Kurtköy Mah. Ankara Cad. No: 30'], ['Beylikdüzü', 'Cumhuriyet Mah. Sahil Yolu No: 12'],
    ['Esenyurt', 'Kıraç Mah. İstiklal Sok. No: 29'], ['Fatih', 'Aksaray Mah. Turgut Özal Cad. No: 18'], ['Sarıyer', 'Maslak Mah. Eski Büyükdere Cad. No: 5'],
    ['Kartal', 'Soğanlık Mah. Sahil Yolu No: 61'], ['Zeytinburnu', 'Sümer Mah. Vatan Cad. No: 37'],
  ],
};
const CITIES = ['İstanbul', 'Ankara', 'İzmir'];
// Ebatlar (cm) ve ağırlık: desi çeşitliliği için küçük, orta ve büyük paketler
const SIZES = [
  { weightKg: 1, lengthCm: 25, widthCm: 18, heightCm: 10 },
  { weightKg: 2, lengthCm: 30, widthCm: 20, heightCm: 15 },
  { weightKg: 4, lengthCm: 40, widthCm: 30, heightCm: 20 },
  { weightKg: 7, lengthCm: 50, widthCm: 40, heightCm: 30 },
  { weightKg: 3, lengthCm: 35, widthCm: 25, heightCm: 25 },
];
const COURIERS = {
  İstanbul: { primary: 'kurye.istanbul@kargo.local', second: 'kurye.istanbul2@kargo.local' },
  Ankara: { primary: 'kurye.ankara@kargo.local', second: 'kurye.ankara2@kargo.local', idle: 'kurye.ankara3@kargo.local' },
  İzmir: { primary: 'kurye.izmir@kargo.local', second: 'kurye.izmir2@kargo.local' },
};
const STAFF = { İstanbul: 'sube.istanbul@kargo.local', Ankara: 'sube.ankara@kargo.local', İzmir: 'sube.izmir@kargo.local', hub: 'merkez@kargo.local' };

// ------------------------------------------------------------------ Hazırlık
console.log('Hesaplar ve şubeler hazırlanıyor...');
const sessions = await seedDemo(BASE, { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD });
const staff = Object.fromEntries(Object.entries(STAFF).map(([key, email]) => [key, sessions[email].accessToken]));

const buyers = [];
for (const customer of CUSTOMERS) {
  const registered = await call('POST', '/api/auth/register', { body: { email: customer.email, password: DEMO_PASSWORD, fullName: customer.fullName } });
  if (![201, 409].includes(registered.status)) throw new Error(`müşteri kaydı başarısız (${customer.email}): ${registered.status}`);
  const login = await call('POST', '/api/auth/login', { body: { email: customer.email, password: DEMO_PASSWORD }, expect: 200 });
  buyers.push({ ...customer, token: login.data.accessToken });
}

const courierList = (await call('GET', '/api/couriers', { token: staff.Ankara, expect: 200 })).data;
const courierIdOf = (email) => {
  const account = sessions[email]?.user?.id;
  const found = courierList.find((courier) => courier.userId === account);
  if (!found) throw new Error(`kurye kaydı bulunamadı: ${email}`);
  return found.id;
};

const dispatch = (method, path, token, body) => call(method, `/api/dispatch${path}`, { token, body, expect: 200 });
const move = (token, trackingNumber, type) => dispatch('POST', '/movements', token, { trackingNumber, type });

/** Kart sahibi adı için Türkçe harfleri ASCII karşılıklarına çevirir. */
const ascii = (text) => text.replace(/[çÇğĞıİöÖşŞüÜ]/g, (c) => ({ ç: 'c', Ç: 'C', ğ: 'g', Ğ: 'G', ı: 'i', İ: 'I', ö: 'o', Ö: 'O', ş: 's', Ş: 'S', ü: 'u', Ü: 'U' })[c]);

let counter = 0;
const next = () => counter++;
const pick = (list, index) => list[index % list.length];

/** Verilen çiftteki bir gönderiyi (ödeme beklemede) açar. */
async function openShipment(origin, destination, { size = pick(SIZES, next()) } = {}) {
  const i = next();
  const buyer = buyers.filter((b) => b.city === origin)[i % buyers.filter((b) => b.city === origin).length] ?? pick(buyers, i);
  const [district, addressLine] = pick(ADDRESSES[destination], i * 7 + 3);
  const recipientName = pick(PEOPLE, i * 3 + 1);
  const { data: quote } = await call('POST', '/api/quotes', { body: { originCity: origin, destinationCity: destination, ...size }, expect: 201 });
  const { data: shipment } = await call('POST', '/api/shipments', {
    token: buyer.token,
    body: {
      quoteId: quote.quoteId,
      sender: { name: buyer.fullName, phone: '05551112233', city: origin, district: buyer.district, addressLine: buyer.addressLine },
      recipient: { name: recipientName, phone: '05443334455', city: destination, district, addressLine },
    },
    expect: 201,
  });
  await waitFor('ödeme kaydı', async () => ({ done: (await call('GET', `/api/payments/${shipment.id}`, { token: buyer.token })).status === 200 }));
  return { ...shipment, buyer, origin, destination, size };
}

async function paidShipment(origin, destination, options) {
  const shipment = await openShipment(origin, destination, options);
  const card = { cardNumber: '4111111111111111', expiryMonth: 12, expiryYear: 2030, cvc: '123', cardHolder: ascii(shipment.buyer.fullName).toUpperCase() };
  const auth = (await call('POST', '/api/payments/authentications', { token: shipment.buyer.token, body: { shipmentId: shipment.id, ...card }, expect: 200 })).data;
  await call('POST', '/api/payments', {
    token: shipment.buyer.token,
    body: { shipmentId: shipment.id, ...card, authenticationId: auth.authenticationId, code: auth.code },
    headers: { 'Idempotency-Key': `scenario-${Date.now()}-${next()}` },
    expect: 200,
  });
  const created = await waitFor('gönderinin oluşması', async () => {
    const { data } = await call('GET', `/api/shipments/${shipment.id}`, { token: shipment.buyer.token, expect: 200 });
    return { done: data.status === 'CREATED', value: data };
  });
  await waitFor('paketin şubeye bildirilmesi', async () => ({ done: (await call('GET', `/api/dispatch/parcels/${created.trackingNumber}`, { token: staff[origin] })).status === 200 }));
  return { ...shipment, trackingNumber: created.trackingNumber };
}

const accept = (parcel) => dispatch('POST', '/acceptances', staff[parcel.origin], { trackingNumber: parcel.trackingNumber, ...parcel.size });
const depart = async (parcel) => { await accept(parcel); await move(staff[parcel.origin], parcel.trackingNumber, 'DEPART'); };
const toHub = async (parcel) => { await depart(parcel); await move(staff.hub, parcel.trackingNumber, 'ARRIVE'); };
const toDestination = async (parcel) => { await toHub(parcel); await move(staff.hub, parcel.trackingNumber, 'DEPART'); await move(staff[parcel.destination], parcel.trackingNumber, 'ARRIVE'); };

const courierToken = (email) => sessions[email].accessToken;
const assign = async (destination, courierEmail, parcels) => {
  const { data } = await dispatch('POST', '/assignments', staff[destination], { courierId: courierIdOf(courierEmail), trackingNumbers: parcels.map((p) => p.trackingNumber) });
  if (data.skipped?.length) console.log(`    (atlanan: ${data.skipped.map((s) => `${s.trackingNumber ?? ''} ${s.reason ?? s.code ?? ''}`).join('; ')})`);
  return data.assigned;
};
const planRoute = (email) => call('POST', '/api/courier/tasks/route', { token: courierToken(email), expect: 200 });
const start = (email) => call('POST', '/api/courier/tasks/start', { token: courierToken(email), expect: 200 });
const otherCity = (city, offset = 1) => CITIES[(CITIES.indexOf(city) + offset) % CITIES.length];

const report = [];
const note = (label, parcel) => {
  report.push([parcel?.trackingNumber ?? '(ödeme sonrası atanır)', label]);
  process.stdout.write('.');
};
// Tek bir senaryo başarısız olursa (ör. kurye kapasitesi dolmuş) betiğin geri kalanı yine de çalışsın.
async function guarded(label, work) {
  try {
    await work();
  } catch (error) {
    console.log(`\n  (${label} atlandı: ${error.message})`);
  }
}

console.log('Senaryolar hazırlanıyor; yaklaşık 2-4 dakika sürer...');

// 1) Hat başına, farklı aşamalarda duran gönderiler
for (const origin of CITIES) {
  const destination = otherCity(origin);
  note(`Ödeme bekliyor (${origin} › ${destination})`, await openShipment(origin, destination));
  note(`Oluşturuldu, ${origin} şubesine teslim bekliyor (${origin} › ${destination})`, await paidShipment(origin, destination));
  const accepted = await paidShipment(origin, destination);
  await accept(accepted);
  note(`${origin} şubesinde kabul edildi (${origin} › ${destination})`, accepted);
  const departed = await paidShipment(origin, otherCity(origin, 2));
  await depart(departed);
  note(`Transfer merkezine yolda (${origin} › ${departed.destination})`, departed);
  const atHub = await paidShipment(origin, destination);
  await toHub(atHub);
  note(`Transfer merkezinde (${origin} › ${destination})`, atHub);
}

// 2) Varış şubesinde, kurye ataması bekleyenler
for (const city of CITIES) {
  for (let k = 0; k < 2; k++) {
    const origin = otherCity(city, k + 1);
    const parcel = await paidShipment(origin, city);
    await toDestination(parcel);
    note(`${city} şubesinde, kurye ataması bekliyor (${origin} › ${city})`, parcel);
  }
}

// 3) Teslim edilenler ve teslim edilemeyenler (ana kuryelerle; ardından onların dağıtım yükü kurulur)
for (const city of CITIES) {
  const { primary } = COURIERS[city];
  await guarded(`${city} teslimat geçmişi`, async () => {
    for (let k = 0; k < 2; k++) {
      const origin = otherCity(city, k + 1);
      const parcel = await paidShipment(origin, city);
      await toDestination(parcel);
      const [task] = await assign(city, primary, [parcel]);
      await start(primary);
      await call('POST', `/api/courier/tasks/${task.id}/deliver`, { token: courierToken(primary), body: { receivedBy: pick(PEOPLE, next() * 5), relationship: k ? 'NEIGHBOR' : 'FAMILY_MEMBER' }, expect: 200 });
      note(`Teslim edildi (${origin} › ${city})`, parcel);
    }
    const missed = await paidShipment(otherCity(city), city);
    await toDestination(missed);
    const [failedTask] = await assign(city, primary, [missed]);
    await start(primary);
    await call('POST', `/api/courier/tasks/${failedTask.id}/fail`, { token: courierToken(primary), body: { reason: 'RECIPIENT_ABSENT' }, expect: 200 });
    note(`Teslim edilemedi, şubede yeniden atama bekliyor (${otherCity(city)} › ${city})`, missed);
  });
}

// 4) Aynı anda dağıtımda olan kuryeler: her şehirde iki kurye, farklı yük ve farklı hatlardan gelen paketler
const OUT_PLAN = [
  { city: 'Ankara', courier: COURIERS.Ankara.primary, count: 6, deliverFirst: true },
  { city: 'Ankara', courier: COURIERS.Ankara.second, count: 4, deliverFirst: false },
  { city: 'İstanbul', courier: COURIERS.İstanbul.primary, count: 5, deliverFirst: true },
  { city: 'İstanbul', courier: COURIERS.İstanbul.second, count: 3, deliverFirst: false },
  { city: 'İzmir', courier: COURIERS.İzmir.primary, count: 4, deliverFirst: false },
];
for (const plan of OUT_PLAN) {
  await guarded(`${plan.courier} dağıtımı`, async () => {
    const parcels = [];
    for (let k = 0; k < plan.count; k++) {
      const parcel = await paidShipment(otherCity(plan.city, (k % 2) + 1), plan.city);
      await toDestination(parcel);
      parcels.push(parcel);
    }
    const assigned = await assign(plan.city, plan.courier, parcels);
    await planRoute(plan.courier);
    await start(plan.courier);
    parcels.forEach((parcel) => note(`Dağıtımda: ${plan.courier.split('@')[0]} (${parcel.origin} › ${plan.city})`, parcel));
    if (plan.deliverFirst && assigned[0]) {
      // Rotanın başındaki paket teslim edilir; kalan duraklarda numara boşluğu oluşur (canlı harita sınaması)
      const route = (await call('GET', '/api/courier/tasks', { token: courierToken(plan.courier), expect: 200 })).data;
      const first = route.filter((task) => task.status === 'OUT_FOR_DELIVERY').sort((a, b) => (a.routeSequence ?? 99) - (b.routeSequence ?? 99))[0];
      if (first) await call('POST', `/api/courier/tasks/${first.id}/deliver`, { token: courierToken(plan.courier), body: { receivedBy: pick(PEOPLE, next() * 11), relationship: 'SELF' }, expect: 200 });
    }
  });
}

// 5) Atanmış ama dağıtıma çıkmamış kuryeler
for (const [city, courier, count] of [['Ankara', COURIERS.Ankara.idle, 3], ['İzmir', COURIERS.İzmir.second, 2]]) {
  await guarded(`${courier} atamaları`, async () => {
    const parcels = [];
    for (let k = 0; k < count; k++) {
      const parcel = await paidShipment(otherCity(city, (k % 2) + 1), city);
      await toDestination(parcel);
      parcels.push(parcel);
    }
    await assign(city, courier, parcels);
    parcels.forEach((parcel) => note(`Kuryeye atandı, dağıtıma çıkmadı: ${courier.split('@')[0]} (${parcel.origin} › ${city})`, parcel));
  });
}

console.log('\n\nHazır. Takip numaraları (http://localhost:3000/takip/<numara>):');
for (const [number, label] of report) console.log(`  ${number.padEnd(16)} ${label}`);
console.log('\nHesaplar (şifre hepsinde: ' + DEMO_PASSWORD + '):');
for (const customer of CUSTOMERS) console.log(`  ${customer.email.padEnd(30)} müşteri   ${customer.fullName}, ${customer.city}`);
console.log('  Yönetici haritası: http://localhost:3000/yonetim/harita (kuryeler simülatör tarafından hareket ettirilir)');
