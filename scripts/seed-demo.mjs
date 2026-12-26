#!/usr/bin/env node
// Demo verisini kurar: şubeler, transfer merkezi, personel ve kurye hesapları.
//   node scripts/seed-demo.mjs
// Betik tekrar çalıştırılabilir; var olan kayıtları atlar. Demo hesaplarının şifresi herkese açık
// bir örnektir ve yalnızca yerel geliştirme içindir.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const DEMO_PASSWORD = 'Demo-Sifre-123';

export const DEMO_BRANCHES = [
  { code: 'IST-KDK', name: 'Kadıköy Şubesi', type: 'BRANCH', city: 'İstanbul', address: 'Caferağa Mah. Moda Cad. No: 12, Kadıköy' },
  { code: 'ANK-CNK', name: 'Çankaya Şubesi', type: 'BRANCH', city: 'Ankara', address: 'Kızılay Mah. Atatürk Bulvarı No: 48, Çankaya' },
  { code: 'IZM-KSK', name: 'Konak Şubesi', type: 'BRANCH', city: 'İzmir', address: 'Alsancak Mah. Kıbrıs Şehitleri Cad. No: 7, Konak' },
  { code: 'HUB-ESK', name: 'Eskişehir Transfer Merkezi', type: 'HUB', city: 'Eskişehir', address: 'Organize Sanayi Bölgesi 3. Cad. No: 1' },
];

/** E-posta, ad, rol, bağlı olduğu şube kodu. */
export const DEMO_ACCOUNTS = [
  { email: 'sube.istanbul@kargo.local', fullName: 'Deniz Kaya', role: 'staff', branch: 'IST-KDK' },
  { email: 'sube.ankara@kargo.local', fullName: 'Ece Arslan', role: 'staff', branch: 'ANK-CNK' },
  { email: 'sube.izmir@kargo.local', fullName: 'Burak Şahin', role: 'staff', branch: 'IZM-KSK' },
  { email: 'merkez@kargo.local', fullName: 'Murat Aktarma', role: 'staff', branch: 'HUB-ESK' },
  { email: 'kurye.ankara@kargo.local', fullName: 'Kemal Yıldız', role: 'courier', branch: 'ANK-CNK' },
  { email: 'kurye.istanbul@kargo.local', fullName: 'Selin Demirci', role: 'courier', branch: 'IST-KDK' },
  // Çok kuryeli görünümü (liste, harita, filtre ihtiyacı) denemek için ek kuryeler
  { email: 'kurye.ankara2@kargo.local', fullName: 'Burcu Tan', role: 'courier', branch: 'ANK-CNK' },
  { email: 'kurye.ankara3@kargo.local', fullName: 'Orhan Kılıç', role: 'courier', branch: 'ANK-CNK' },
  { email: 'kurye.istanbul2@kargo.local', fullName: 'Murat Yalçın', role: 'courier', branch: 'IST-KDK' },
  { email: 'kurye.izmir@kargo.local', fullName: 'Gizem Ak', role: 'courier', branch: 'IZM-KSK' },
  { email: 'kurye.izmir2@kargo.local', fullName: 'Cem Özkan', role: 'courier', branch: 'IZM-KSK' },
];

/**
 * Gateway giriş uçlarında IP başına dakikada 20 istek sınırı uygular (NFR-09 ile birlikte güvenlik önlemi).
 * Betikler çok sayıda hesapla giriş yaptığı için 429 alındığında Retry-After süresi kadar bekleyip yeniden dener.
 */
export async function fetchWithRetry(url, init, attempts = 4) {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(url, init);
    if (response.status !== 429 || attempt >= attempts) return response;
    const seconds = Math.min(Math.max(Number(response.headers.get('retry-after')) || 15, 1), 65);
    console.log(`  (istek sınırı: ${seconds} sn bekleniyor)`);
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000 + 250));
  }
}

async function request(base, method, path, { token, body } = {}) {
  const response = await fetchWithRetry(`${base}${path}`, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : undefined };
}

const must = (result, expected, what) => {
  if (!expected.includes(result.status)) {
    throw new Error(`${what} başarısız (${result.status}): ${JSON.stringify(result.data)}`);
  }
  return result;
};

/** Demo verisini kurar ve hesapların oturumlarını döner: { 'e-posta': { accessToken, user } }. */
export async function seedDemo(base, admin, log = () => {}) {
  const adminSession = must(await request(base, 'POST', '/api/auth/login', { body: admin }), [200], 'Yönetici girişi').data;
  const token = adminSession.accessToken;

  const existing = must(await request(base, 'GET', '/api/branches', { token }), [200], 'Şube listesi').data;
  const branches = new Map(existing.map((branch) => [branch.code, branch]));
  for (const definition of DEMO_BRANCHES) {
    if (branches.has(definition.code)) continue;
    const created = must(await request(base, 'POST', '/api/branches', { token, body: definition }), [201], `${definition.code} şubesi`).data;
    branches.set(created.code, created);
    log(`şube oluşturuldu: ${created.name}`);
  }

  const sessions = {};
  for (const account of DEMO_ACCOUNTS) {
    const create = await request(base, 'POST', '/api/users', {
      token,
      body: { email: account.email, password: DEMO_PASSWORD, fullName: account.fullName, role: account.role },
    });
    if (create.status !== 201 && create.status !== 409) must(create, [201], `${account.email} hesabı`);
    const login = must(
      await request(base, 'POST', '/api/auth/login', { body: { email: account.email, password: DEMO_PASSWORD } }),
      [200],
      `${account.email} girişi`,
    ).data;
    sessions[account.email] = login;
    const binding = {
      userId: login.user.id,
      fullName: account.fullName,
      branchId: branches.get(account.branch).id,
    };
    const path = account.role === 'courier' ? '/api/couriers' : '/api/staff-members';
    const bound = await request(base, 'POST', path, { token, body: binding });
    if (bound.status === 201) log(`hesap şubeye bağlandı: ${account.email} → ${account.branch}`);
    else must(bound, [409], `${account.email} şube ataması`);
  }
  return sessions;
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const env = Object.fromEntries(
    readFileSync(join(root, '.env'), 'utf8')
      .split(/\r?\n/)
      .map((line) => line.match(/^([A-Z0-9_]+)=(.*)$/))
      .filter(Boolean)
      .map(([, key, value]) => [key, value]),
  );
  const base = process.env.GATEWAY_URL ?? 'http://localhost:8000';
  try {
    await seedDemo(base, { email: env.ADMIN_EMAIL ?? 'admin@kargo.local', password: env.ADMIN_PASSWORD }, (line) => console.log(`  ${line}`));
    console.log(`\nDemo verisi hazır. Hesaplar (şifre hepsinde: ${DEMO_PASSWORD}):`);
    for (const account of DEMO_ACCOUNTS) console.log(`  ${account.email.padEnd(30)} ${account.role.padEnd(8)} ${account.branch}`);
  } catch (error) {
    console.error(`Hata: ${error.message}`);
    process.exit(1);
  }
}
