// Rota optimizasyonu süresi (NFR-13): 30 teslimatlık liste için yanıt 5 saniyenin altında olmalıdır.
// Rota servisi yalnızca iç ağdan çağrılır; bu senaryo doğrudan servise gider (Gateway yolu yoktur).
// Önce tek kullanıcıyla 10 istek (temel süre), ardından 4 eşzamanlı kullanıcıyla 20 sn (yük altında süre).
import http from 'k6/http';
import { check } from 'k6';

const ROUTE_URL = __ENV.ROUTE_URL || 'http://route-service:3000';
const STOPS = Number(__ENV.STOPS || 30);
const DEMAND = 3; // desi; 30 durak x 3 = 90 desi, araç kapasitesi (150) içinde kalır

export const options = {
  scenarios: {
    single: { executor: 'per-vu-iterations', vus: 1, iterations: 10, exec: 'optimize', maxDuration: '2m' },
    concurrent: { executor: 'constant-vus', vus: 4, duration: '20s', startTime: '40s', exec: 'optimize' },
  },
  thresholds: {
    'http_req_duration{name:optimize}': ['p(95)<5000'], // NFR-13
    http_req_failed: ['rate<0.01'],
    checks: ['rate>0.99'],
  },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'max'],
};

// Tekrarlanabilir olması için sabit tohumlu sahte rastgele sayı üreteci
function generator(seed) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

// Ankara içinde rastgele konumlanmış duraklar; depo Kızılay
const random = generator(42);
const stops = Array.from({ length: STOPS }, (_, index) => ({
  id: `durak-${index + 1}`,
  lat: 39.8 + random() * 0.25,
  lng: 32.65 + random() * 0.4,
  demand: DEMAND,
}));
const body = JSON.stringify({ depot: { lat: 39.9208, lng: 32.8541 }, stops, vehicleCapacity: 150, timeLimitSeconds: 2 });

export function optimize() {
  const response = http.post(`${ROUTE_URL}/optimize`, body, {
    headers: { 'Content-Type': 'application/json' },
    tags: { name: 'optimize' },
  });
  check(response, {
    'durum 200': (r) => r.status === 200,
    'tüm duraklar sıraya alındı': (r) => r.status === 200 && r.json('orderedStopIds').length === STOPS,
  });
}
