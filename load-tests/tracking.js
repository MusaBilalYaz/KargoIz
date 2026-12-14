// Takip sorgusu yük testi (NFR-01 ve NFR-02). Herkese açık uç nokta Gateway üzerinden, Redis önbelleğinden okunur.
//
//   PROFILE=smoke  5 sanal kullanıcı, 15 sn: senaryonun çalıştığını doğrular
//   PROFILE=load   200 eşzamanlı kullanıcı (30 sn ısınma + 90 sn sabit): NFR-01 eşiği p95 < 100 ms
//   PROFILE=scale  bekleme süresiz, VUS (varsayılan 300) kullanıcı, DURATION (varsayılan 60 sn):
//                  azami işlem hacmi ölçülür; 1 ve 3 kopya karşılaştırılır (NFR-02)
//
// Takip sorgusu IP başına dakikada 60 istekle sınırlıdır (NFR-09); tüm sanal kullanıcılar tek IP'den geldiği için
// bu test için Gateway'in TRACKING_RATE_LIMIT_PER_MINUTE değeri yükseltilmelidir (load-tests/README.md).
import http from 'k6/http';
import { check, sleep } from 'k6';
import { SharedArray } from 'k6/data';

const BASE = __ENV.BASE_URL || 'http://kong:8000';
const PROFILE = __ENV.PROFILE || 'load';

// prepare.mjs ile açılmış gerçek takip numaraları
const numbers = new SharedArray('takip numaraları', () => JSON.parse(open('./data/tracking-numbers.json')));

// Bilinmeyen numara 404 döner; bu da beklenen bir yanıttır, hata sayılmaz
http.setResponseCallback(http.expectedStatuses(200, 404));

const scenarios = {
  smoke: { executor: 'constant-vus', vus: 5, duration: '15s' },
  load: {
    executor: 'ramping-vus',
    startVUs: 0,
    stages: [
      { duration: '30s', target: 200 },
      { duration: '90s', target: 200 },
      { duration: '10s', target: 0 },
    ],
    gracefulRampDown: '5s',
  },
  scale: { executor: 'constant-vus', vus: Number(__ENV.VUS || 300), duration: __ENV.DURATION || '60s' },
};

const thresholds = {
  http_req_failed: ['rate<0.01'],
  checks: ['rate>0.99'],
};
if (PROFILE === 'load') thresholds['http_req_duration{name:tracking}'] = ['p(95)<100']; // NFR-01
if (PROFILE === 'smoke') thresholds['http_req_duration{name:tracking}'] = ['p(95)<500'];

export const options = {
  scenarios: { tracking: scenarios[PROFILE] },
  thresholds,
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

/** Önbelleği ısıtır: ölçüm başlamadan her numara bir kez sorgulanır (NFR-01 önbellekten yanıtı ölçer). */
export function setup() {
  for (const number of numbers) http.get(`${BASE}/api/tracking/${number}`, { tags: { name: 'warmup' } });
}

export default function () {
  // İsteklerin %95'i var olan, %5'i olmayan numaradır (404 yolu da ölçülür)
  const known = Math.random() < 0.95;
  const number = known
    ? numbers[Math.floor(Math.random() * numbers.length)]
    : `KT${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`;
  const response = http.get(`${BASE}/api/tracking/${number}`, { tags: { name: 'tracking' } });
  check(response, {
    'beklenen durum kodu': (r) => r.status === (known ? 200 : 404),
    'yanıtta durum var': (r) => !known || r.json('status') !== undefined,
  });
  if (PROFILE !== 'scale') sleep(0.2 + Math.random() * 0.4); // gerçek kullanıcı bekleme süresi
}
