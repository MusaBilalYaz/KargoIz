#!/usr/bin/env node
// Yük testinin okuyacağı gönderileri hazırlar:  node load-tests/prepare.mjs [adet]
// Gerçek uç noktalar üzerinden (kayıt, teklif, gönderi, 3D Secure'lu ödeme) ödenmiş gönderiler açar ve
// takip kaydı oluşana kadar bekler. Takip numaraları load-tests/data/tracking-numbers.json dosyasına yazılır;
// k6 senaryosu (tracking.js) bu listeden sorgu yapar. Dosya git'e gönderilmez.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BASE, newPaidShipment, registerCustomer, sleep, trackingView, waitFor } from '../scripts/lib/api.mjs';

const count = Number(process.argv[2] ?? 25);
const dataDir = join(dirname(fileURLToPath(import.meta.url)), 'data');
mkdirSync(dataDir, { recursive: true });
mkdirSync(join(dirname(fileURLToPath(import.meta.url)), 'results'), { recursive: true });

console.log(`Gateway: ${BASE}; ${count} ödenmiş gönderi hazırlanıyor`);
const { token } = await registerCustomer('yuk');
const trackingNumbers = [];

for (let index = 1; index <= count; index += 1) {
  const { shipment } = await newPaidShipment(token);
  // Takip kaydı Kafka olayıyla açılır; görünene kadar bekle (hız sınırına takılırsa bir sonraki yoklamada tekrar dener)
  await waitFor(
    `takip kaydı ${shipment.trackingNumber}`,
    async () => {
      const { status } = await trackingView(shipment.trackingNumber);
      return { done: status === 200, value: status };
    },
    { timeoutMs: 30_000, intervalMs: 1_000 },
  );
  trackingNumbers.push(shipment.trackingNumber);
  process.stdout.write(`\r  ${index}/${count} ${shipment.trackingNumber}`);
  await sleep(200);
}

writeFileSync(join(dataDir, 'tracking-numbers.json'), `${JSON.stringify(trackingNumbers, null, 2)}\n`);
console.log(`\n✓ ${trackingNumbers.length} takip numarası load-tests/data/tracking-numbers.json dosyasına yazıldı`);
