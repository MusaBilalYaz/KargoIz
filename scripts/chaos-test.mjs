#!/usr/bin/env node
// Kaos testi ve dayanıklılık doğrulaması (rapor 2.4 ve 6.3):  node scripts/chaos-test.mjs
//
// Çalışan sistemde servisleri bilerek durdurur ve gereksinimlerin tutup tutmadığını ölçer:
//   NFR-14  Tüm konteynerler sağlıklı
//   NFR-07  Durum değişikliği takip sorgusuna 2 sn içinde yansır
//   NFR-06  Aynı ödeme isteği ve aynı olay iki kez gelse tek etki üretir (idempotency)
//   NFR-03/04/12  Rota servisi kapalıyken dağıtım sürer, devre kesici açılıp kapanır, konum akışı çalışır
//   NFR-03/05  Bildirim servisi kapalıyken gönderiler oluşur; servis açılınca 50 olayın hepsi işlenir, kayıp ve tekrar olmaz
//
// Önkoşul: Takip sorgusunun hız sınırı yükseltilmiş olmalıdır (TRACKING_RATE_LIMIT_PER_MINUTE, bkz. load-tests/README.md);
// aksi halde 100 ms aralıklı yoklama 429 alır. Betik bittiğinde (hata olsa da) durdurduğu servisleri yeniden başlatır.
// Docker CLI gerekir. Yalnızca yerel geliştirme/test ortamı içindir; mevcut veriyi silmez, yeni gönderiler ekler.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEMO_ACCOUNTS, seedDemo } from './seed-demo.mjs';
import { BASE, ROOT, call, loadEnv, login, newPaidShipment, registerCustomer, sleep, trackingView, waitFor, waitStatus } from './lib/api.mjs';

const env = loadEnv();
const EVENT_COUNT = Number(process.env.CHAOS_EVENTS ?? 50);
const results = [];
const stopped = new Set();

// ------------------------------------------------------------------ Yardımcılar
// Docker Compose komutlarını betikten çalıştırır; servis durdurma ve başlatma bu yardımcıyla yapılır.
const compose = (args, input) =>
  execFileSync('docker', ['compose', ...args], { cwd: ROOT, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });

function containers(service) {
  const out = compose(['ps', '--all', '--format', 'json', ...(service ? [service] : [])]).trim();
  if (!out) return [];
  return out.startsWith('[') ? JSON.parse(out) : out.split('\n').map((line) => JSON.parse(line));
}

async function waitHealthy(service, timeoutMs = 90_000) {
  await waitFor(
    `${service} sağlıklı olsun`,
    async () => {
      const list = containers(service);
      const ok = list.length > 0 && list.every((c) => c.State === 'running' && (!c.Health || c.Health === 'healthy'));
      return { done: ok, value: list.map((c) => `${c.State}/${c.Health || '-'}`).join(',') };
    },
    { timeoutMs, intervalMs: 2_000 },
  );
}

function stopService(service) {
  compose(['stop', service]);
  stopped.add(service);
}

async function startService(service) {
  compose(['start', service]);
  await waitHealthy(service);
  stopped.delete(service);
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const percent = (value) => `${Math.round(value)} ms`;

async function step(nfr, name, fn) {
  const started = Date.now();
  try {
    const outcome = (await fn()) ?? {};
    const { detail = '', metrics = {} } = typeof outcome === 'string' ? { detail: outcome } : outcome;
    results.push({ nfr, name, ok: true, detail, metrics, seconds: Math.round((Date.now() - started) / 1000) });
    console.log(`  ✓ [${nfr}] ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (error) {
    results.push({ nfr, name, ok: false, detail: error.message, metrics: {}, seconds: Math.round((Date.now() - started) / 1000) });
    console.log(`  ✗ [${nfr}] ${name}: ${error.message}`);
  }
}

const adminToken = () => login(env.ADMIN_EMAIL, env.ADMIN_PASSWORD);

/** Bir gönderi için kayıtlı bildirim sayısı (yalnızca yönetici görür). */
async function notificationCount(admin, trackingNumber) {
  const { data } = await call('GET', `/api/notifications?trackingNumber=${trackingNumber}&pageSize=1`, { token: admin, expect: 200 });
  return data.total;
}

/** Sayı iki ardışık yoklamada değişmediyse oturmuş sayılır. */
async function settledNotificationCount(admin, trackingNumber, minimum = 1) {
  let previous = -1;
  return waitFor(
    `bildirimlerin oluşması (${trackingNumber})`,
    async () => {
      const count = await notificationCount(admin, trackingNumber);
      const done = count >= minimum && count === previous;
      previous = count;
      return { done, value: count };
    },
    { timeoutMs: 45_000, intervalMs: 2_000 },
  );
}

// ------------------------------------------------------------------ Adımlar
// Test başlamadan önce Gateway'in ayakta ve hız sınırının yükseltilmiş olduğu doğrulanır; yoksa sonuçlar yanıltıcı olur.
async function precheck() {
  console.log(`Gateway: ${BASE}\n`);
  await step('önkoşul', 'Gateway yanıt veriyor ve takip sorgusu hız sınırı yükseltilmiş', async () => {
    const codes = [];
    for (let i = 0; i < 25; i += 1) codes.push((await call('GET', '/api/tracking/KT000000000001')).status);
    if (codes.includes(429)) {
      throw new Error('429 alındı: .env içinde TRACKING_RATE_LIMIT_PER_MINUTE=100000 yazıp `docker compose up -d kong` çalıştırın');
    }
    if (codes.some((code) => code >= 500 || code === 0)) throw new Error(`Gateway sunucu hatası döndü: ${codes.join(',')}`);
    return '25 ardışık istek sınıra takılmadı';
  });
  if (results.at(-1)?.ok === false) throw new Error('Önkoşul sağlanmadı, test durduruldu');
}

async function health() {
  await step('NFR-14', 'Tüm konteynerler çalışıyor ve sağlıklı', async () => {
    const list = containers().filter((c) => !(c.State === 'exited' && c.ExitCode === 0)); // kafka-init gibi tek seferlik işler
    const unhealthy = list.filter((c) => c.State !== 'running' || (c.Health && c.Health !== 'healthy'));
    if (unhealthy.length > 0) throw new Error(`sağlıksız: ${unhealthy.map((c) => `${c.Service}(${c.State}/${c.Health || '-'})`).join(', ')}`);
    return `${list.length} konteyner, ${list.filter((c) => c.Health === 'healthy').length} tanesi sağlık kontrolüyle doğrulandı`;
  });
}

async function consistency(customer) {
  let last;
  await step('NFR-07', 'Gönderi "Oluşturuldu" olunca takip sorgusuna 2 sn içinde yansır (8 örnek)', async () => {
    const samples = [];
    for (let i = 0; i < 8; i += 1) {
      let createdAt = 0;
      const { shipment } = await newPaidShipment(customer.token, { statusPollMs: 100, onCreated: (at) => (createdAt = at) });
      await waitFor(
        'takip kaydının görünmesi',
        async () => {
          const { status, data } = await trackingView(shipment.trackingNumber);
          return { done: status === 200 && data.status === 'CREATED', value: status };
        },
        { timeoutMs: 15_000, intervalMs: 100 },
      );
      samples.push(Date.now() - createdAt);
      last = shipment;
    }
    const max = Math.max(...samples);
    if (max >= 2_000) throw new Error(`en yavaş örnek ${max} ms (hedef < 2000 ms); örnekler: ${samples.join(', ')} ms`);
    return { detail: `ortanca ${percent(median(samples))}, en yavaş ${percent(max)} (ölçüm çözünürlüğü ~100 ms)`, metrics: { samplesMs: samples } };
  });
  return last;
}

async function idempotency(customer, shipmentFromConsistency) {
  await step('NFR-06', 'Aynı Idempotency-Key ile tekrarlanan ödeme isteği ikinci tahsilat üretmez', async () => {
    const { shipment, payment, idempotencyKey, authentication } = await newPaidShipment(customer.token);
    const before = (await call('GET', `/api/payments/${shipment.id}`, { token: customer.token, expect: 200 })).data;
    const replay = await call('POST', '/api/payments', {
      token: customer.token,
      body: {
        shipmentId: shipment.id,
        cardNumber: '4111111111111111', expiryMonth: 12, expiryYear: 2030, cvc: '123', cardHolder: 'TEST KULLANICI',
        authenticationId: authentication.authenticationId, code: authentication.code,
      },
      headers: { 'Idempotency-Key': idempotencyKey },
    });
    const after = (await call('GET', `/api/payments/${shipment.id}`, { token: customer.token, expect: 200 })).data;
    if (replay.status !== 200 || replay.data.status !== 'PAID') throw new Error(`tekrar isteği ${replay.status} ${JSON.stringify(replay.data).slice(0, 120)}`);
    if (before.attemptsUsed !== after.attemptsUsed || after.status !== 'PAID') throw new Error('tekrar isteği yeni bir deneme/tahsilat oluşturdu');
    return `ilk ödeme ${payment.status}, tekrar isteği aynı sonucu döndü, kullanılan deneme ${after.attemptsUsed}`;
  });

  await step('NFR-06', 'Aynı olay Kafka\'ya iki kez daha yazılsa tek bildirim kalır, takip geçmişi çoğalmaz', async () => {
    const trackingNumber = shipmentFromConsistency.trackingNumber;
    const admin = await adminToken();
    const notificationsBefore = await settledNotificationCount(admin, trackingNumber);
    const eventsBefore = (await trackingView(trackingNumber)).data.events.length;

    // Gönderi konusundaki gerçek ShipmentCreated mesajını bul (anahtar<TAB>değer) ve aynen iki kez daha yayınla
    const dump = compose([
      'exec', '-T', 'kafka', '/opt/kafka/bin/kafka-console-consumer.sh', '--bootstrap-server', 'kafka:9092',
      '--topic', 'shipment.events', '--from-beginning', '--timeout-ms', '10000', '--property', 'print.key=true',
    ]);
    const message = dump.split('\n').find((line) => line.includes(trackingNumber) && line.includes('"ShipmentCreated"'));
    if (!message) throw new Error('shipment.events konusunda ShipmentCreated mesajı bulunamadı');
    compose(
      ['exec', '-T', 'kafka', '/opt/kafka/bin/kafka-console-producer.sh', '--bootstrap-server', 'kafka:9092', '--topic', 'shipment.events', '--property', 'parse.key=true'],
      `${message}\n${message}\n`,
    );
    await sleep(10_000);

    const notificationsAfter = await notificationCount(admin, trackingNumber);
    const eventsAfter = (await trackingView(trackingNumber)).data.events.length;
    if (notificationsAfter !== notificationsBefore) throw new Error(`bildirim sayısı ${notificationsBefore} → ${notificationsAfter}`);
    if (eventsAfter !== eventsBefore) throw new Error(`takip hareketi sayısı ${eventsBefore} → ${eventsAfter}`);
    return `olay 2 kez daha yayınlandı; bildirim ${notificationsAfter}, takip hareketi ${eventsAfter} değişmedi`;
  });
}

// --- Rota servisi kapalıyken dağıtım
const MEASURED = { weightKg: 2, lengthCm: 30, widthCm: 20, heightCm: 15 };

function sampleLocationLatency(token, count = 8, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${BASE.replace(/^http/, 'ws')}/api/live/ws`);
    const latencies = [];
    const finish = () => {
      clearTimeout(timer);
      socket.close();
      latencies.length > 0 ? resolve(latencies) : reject(new Error('konum mesajı gelmedi'));
    };
    const timer = setTimeout(finish, timeoutMs);
    socket.onopen = () => socket.send(JSON.stringify({ type: 'subscribe', accessToken: token, scope: 'all' }));
    socket.onerror = () => reject(new Error('WebSocket bağlantısı kurulamadı'));
    socket.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.type === 'location' && message.at) {
        latencies.push(Date.now() - Date.parse(message.at));
        if (latencies.length >= count) finish();
      }
    };
  });
}

async function routeOutage() {
  const customer = await registerCustomer('kaos-rota');
  let staff;
  let courier;
  let parcels;

  await step('hazırlık', 'Demo hesapları ve iki paket Ankara şubesine taşınır, kuryeye atanır, dağıtıma çıkar', async () => {
    const sessions = await seedDemo(BASE, { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD });
    const token = (email) => sessions[email].accessToken;
    staff = { istanbul: token('sube.istanbul@kargo.local'), ankara: token('sube.ankara@kargo.local'), hub: token('merkez@kargo.local') };
    const dispatch = (method, path, tokenValue, body) => call(method, `/api/dispatch${path}`, { token: tokenValue, body, expect: 200 });
    const move = (tokenValue, trackingNumber, type) => dispatch('POST', '/movements', tokenValue, { trackingNumber, type });

    parcels = [];
    for (let i = 0; i < 2; i += 1) {
      const { shipment } = await newPaidShipment(customer.token);
      await waitFor('paketin şubeye bildirilmesi', async () => {
        const { status } = await call('GET', `/api/dispatch/parcels/${shipment.trackingNumber}`, { token: staff.istanbul });
        return { done: status === 200, value: status };
      });
      await dispatch('POST', '/acceptances', staff.istanbul, { trackingNumber: shipment.trackingNumber, ...MEASURED });
      await move(staff.istanbul, shipment.trackingNumber, 'DEPART');
      await move(staff.hub, shipment.trackingNumber, 'ARRIVE');
      await move(staff.hub, shipment.trackingNumber, 'DEPART');
      await move(staff.ankara, shipment.trackingNumber, 'ARRIVE');
      await waitStatus(customer.token, shipment.id, 'AT_DESTINATION_BRANCH');
      parcels.push(shipment);
    }

    // Kapasitesi uygun olan ilk Ankara kuryesini bul
    const list = (await call('GET', '/api/couriers', { token: staff.ankara, expect: 200 })).data;
    for (const account of DEMO_ACCOUNTS.filter((a) => a.role === 'courier' && a.branch === 'ANK-CNK')) {
      const known = list.find((c) => c.fullName === account.fullName);
      if (!known) continue;
      const { data } = await dispatch('POST', '/assignments', staff.ankara, {
        courierId: known.id,
        trackingNumbers: parcels.map((p) => p.trackingNumber),
      });
      if (data.assigned.length === parcels.length) {
        courier = { token: sessions[account.email].accessToken, name: account.fullName, taskIds: data.assigned.map((t) => t.id) };
        break;
      }
    }
    if (!courier) throw new Error('paketleri alabilecek (kapasitesi boş) Ankara kuryesi bulunamadı');
    await call('POST', '/api/courier/tasks/start', { token: courier.token, expect: 200 });
    for (const parcel of parcels) await waitStatus(customer.token, parcel.id, 'OUT_FOR_DELIVERY');
    return `kurye ${courier.name}, ${parcels.length} paket dağıtımda`;
  });
  if (!courier) return;

  const admin = await adminToken();
  const route = () => call('POST', '/api/courier/tasks/route', { token: courier.token });
  // Yalnızca bu kesintiden sonraki loglar aranır; önceki çalıştırmaların geçişleri yanlış doğrulama üretmesin
  const outageAt = new Date().toISOString();
  const dispatchLogs = () => compose(['logs', '--no-color', '--since', outageAt, 'dispatch-service']);

  stopService('route-service');
  await sleep(2_000);

  await step('NFR-03', 'Rota servisi kapalıyken rota isteği hata vermez, liste atama sırasıyla döner', async () => {
    const times = [];
    let last;
    for (let i = 0; i < 3; i += 1) {
      const started = Date.now();
      const { status, data } = await route();
      times.push(Date.now() - started);
      if (status !== 200) throw new Error(`${i + 1}. istek ${status}`);
      last = data;
    }
    if (last.optimized !== false || last.stops.length < 2) throw new Error(`beklenen optimized=false ve ≥2 durak: ${JSON.stringify({ optimized: last.optimized, stops: last.stops.length })}`);
    return { detail: `3 istek de 200 döndü (${times.join(', ')} ms), ${last.stops.length} durak atama sırasıyla listelendi`, metrics: { timesMs: times } };
  });

  await step('NFR-04', 'Üst üste hatadan sonra devre kesici açılır; sonraki istekler beklemeden döner', async () => {
    const started = Date.now();
    const { status, data } = await route();
    const elapsed = Date.now() - started;
    if (status !== 200 || data.optimized !== false) throw new Error(`durum ${status}`);
    await sleep(1_000);
    const logs = dispatchLogs();
    if (!logs.includes('CLOSED -> OPEN')) throw new Error('dispatch-service logunda "CLOSED -> OPEN" geçişi bulunamadı');
    if (elapsed > 1_000) throw new Error(`devre açıkken istek ${elapsed} ms sürdü`);
    return { detail: `loglarda CLOSED -> OPEN görüldü; devre açıkken yanıt ${elapsed} ms`, metrics: { openCircuitResponseMs: elapsed } };
  });

  await step('NFR-12', 'Rota kapalıyken kurye konumu haritaya 2 sn içinde ulaşır', async () => {
    const latencies = await sampleLocationLatency(admin);
    const middle = median(latencies);
    const negative = latencies.some((value) => value < 0);
    if (middle >= 2_000) throw new Error(`ortanca gecikme ${middle} ms; örnekler ${latencies.join(', ')}`);
    return {
      detail: `${latencies.length} örnek, ortanca ${percent(middle)}, en yavaş ${percent(Math.max(...latencies))}${negative ? ' (negatif değer: Docker ile ana makine saati arasında fark olabilir)' : ''}`,
      metrics: { samplesMs: latencies },
    };
  });

  await step('NFR-03', 'Rota kapalıyken teslimat tamamlanır ve takip sayfasına yansır', async () => {
    await call('POST', `/api/courier/tasks/${courier.taskIds[0]}/deliver`, {
      token: courier.token,
      body: { receivedBy: 'Fatma Demir', relationship: 'FAMILY_MEMBER' },
      expect: 200,
    });
    await waitStatus(customer.token, parcels[0].id, 'DELIVERED');
    await waitFor('takip sayfasının güncellenmesi', async () => {
      const { data } = await trackingView(parcels[0].trackingNumber);
      return { done: data?.status === 'DELIVERED', value: data?.status };
    });
    return `${parcels[0].trackingNumber} teslim edildi, takip sayfasında görünüyor`;
  });

  await startService('route-service');
  await step('NFR-04', 'Rota servisi dönünce devre kesici kendiliğinden kapanır, rota yeniden optimize edilir', async () => {
    await sleep(16_000); // devre kesicinin yeniden deneme süresi 15 sn
    const { status, data } = await route();
    if (status !== 200 || data.optimized !== true) throw new Error(`beklenen optimized=true, gelen ${status} ${JSON.stringify({ optimized: data?.optimized, message: data?.message })}`);
    await sleep(1_000);
    const logs = dispatchLogs();
    if (!logs.includes('OPEN -> HALF_OPEN') || !logs.includes('HALF_OPEN -> CLOSED')) throw new Error('loglarda OPEN -> HALF_OPEN -> CLOSED geçişi bulunamadı');
    return `loglarda OPEN -> HALF_OPEN -> CLOSED görüldü; yöntem ${data.solver}, ${data.stops.length} durak`;
  });

  // Temizlik: kalan paketi de teslim et ki kuryede açık görev kalmasın
  await call('POST', `/api/courier/tasks/${courier.taskIds[1]}/deliver`, {
    token: courier.token,
    body: { receivedBy: 'Fatma Demir', relationship: 'FAMILY_MEMBER' },
  });
}

// --- Bildirim servisi kapalıyken olay birikimi
async function notificationOutage() {
  const customer = await registerCustomer('kaos-bildirim');
  const admin = await adminToken();
  let expectedPerShipment;
  const shipments = [];

  await step('hazırlık', 'Kontrol gönderisi: servis açıkken bir gönderi için kaç bildirim oluştuğu ölçülür', async () => {
    const { shipment } = await newPaidShipment(customer.token);
    expectedPerShipment = await settledNotificationCount(admin, shipment.trackingNumber);
    return `gönderi başına ${expectedPerShipment} bildirim`;
  });
  if (!expectedPerShipment) return;

  stopService('notification-service');
  await sleep(2_000);

  await step('NFR-03', `Bildirim servisi kapalıyken ${EVENT_COUNT} gönderi oluşturulur; ödeme, gönderi ve takip akışları çalışır`, async () => {
    const started = Date.now();
    for (let i = 0; i < EVENT_COUNT; i += 1) {
      const { shipment } = await newPaidShipment(customer.token);
      const { status } = await trackingView(shipment.trackingNumber).catch(() => ({ status: 0 }));
      if (status !== 200 && status !== 404) throw new Error(`takip sorgusu ${status}`);
      shipments.push(shipment);
      process.stdout.write(`\r    ${i + 1}/${EVENT_COUNT} gönderi`);
    }
    process.stdout.write('\n');
    await waitFor('son gönderinin takip kaydı', async () => {
      const { status } = await trackingView(shipments.at(-1).trackingNumber);
      return { done: status === 200, value: status };
    });
    return `${EVENT_COUNT} gönderi ${Math.round((Date.now() - started) / 1000)} sn içinde oluştu ve takipte görünüyor`;
  });

  await startService('notification-service');
  await step('NFR-05', `Servis açılınca ${EVENT_COUNT} gönderinin bildirimlerinin hepsi işlenir; kayıp ve tekrar yoktur`, async () => {
    const started = Date.now();
    const freshAdmin = await adminToken();
    await waitFor(
      'tüm bildirimlerin işlenmesi',
      async () => {
        const counts = await Promise.all(shipments.map((s) => notificationCount(freshAdmin, s.trackingNumber)));
        const done = counts.every((count) => count >= expectedPerShipment);
        return { done, value: `${counts.filter((c) => c >= expectedPerShipment).length}/${shipments.length} gönderi tamam` };
      },
      { timeoutMs: 180_000, intervalMs: 3_000 },
    );
    const drainSeconds = Math.round((Date.now() - started) / 1000);
    await sleep(5_000); // geç gelen tekrar olursa yakalansın
    const finalCounts = await Promise.all(shipments.map((s) => notificationCount(freshAdmin, s.trackingNumber)));
    const wrong = finalCounts.filter((count) => count !== expectedPerShipment);
    if (wrong.length > 0) throw new Error(`${wrong.length} gönderide bildirim sayısı ${expectedPerShipment} değil: ${finalCounts.join(',')}`);
    return {
      detail: `${shipments.length} gönderi x ${expectedPerShipment} bildirim = ${finalCounts.reduce((a, b) => a + b, 0)} kayıt, kayıp ve tekrar yok; servis açıldıktan sonra ${drainSeconds} sn içinde işlendi`,
      metrics: { shipments: shipments.length, perShipment: expectedPerShipment, drainSeconds },
    };
  });
}

// ------------------------------------------------------------------ Çalıştırma
function report() {
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} adım başarılı`);
  const dir = join(ROOT, 'load-tests', 'results');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `kaos-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), results }, null, 2)}\n`);
  console.log(`Ayrıntılı sonuç: ${file}`);
  return failed.length;
}

let exitCode = 0;
try {
  await precheck();
  await health();
  const customer = await registerCustomer('kaos');
  const created = await consistency(customer);
  if (created) await idempotency(customer, created);
  console.log('\nRota servisi kapalıyken dağıtım');
  await routeOutage();
  console.log('\nBildirim servisi kapalıyken olay birikimi');
  await notificationOutage();
  await health();
} catch (error) {
  console.error(`\nTest durdu: ${error.message}`);
  exitCode = 1;
} finally {
  for (const service of [...stopped]) {
    console.log(`\nDurdurulan servis yeniden başlatılıyor: ${service}`);
    try {
      await startService(service);
    } catch (error) {
      console.error(`${service} başlatılamadı, elle çalıştırın: docker compose start ${service} (${error.message})`);
      exitCode = 1;
    }
  }
}
if (report() > 0) exitCode = 1;
process.exit(exitCode);
