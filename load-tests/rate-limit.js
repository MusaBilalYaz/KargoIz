// Gateway hız sınırı (NFR-09): takip sorgusunda IP başına dakikada 60 istek; aşımda 429 döner.
// Bu senaryo VARSAYILAN sınırla (TRACKING_RATE_LIMIT_PER_MINUTE=60) çalıştırılmalıdır; sınır yükseltilmişse başarısız olur.
import http from 'k6/http';
import { check } from 'k6';

const BASE = __ENV.BASE_URL || 'http://kong:8000';

// Bu senaryo 404 (numara yok) ve 429 (sınır) yanıtlarını bilerek üretir; ikisi de hata sayılmaz
http.setResponseCallback(http.expectedStatuses(200, 404, 429));
const REQUESTS = 130; // Kong sınırı dakika penceresiyle sayar; iki pencereye bölünse bile 429 görülmesi için sınırın iki katından fazla

export const options = {
  scenarios: { limit: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '1m' } },
  thresholds: { checks: ['rate==1'] },
};

export default function () {
  const codes = [];
  for (let i = 0; i < REQUESTS; i += 1) {
    const response = http.get(`${BASE}/api/tracking/KT000000000001`, { tags: { name: 'limit' } });
    codes.push(response.status);
  }
  const limited = codes.filter((code) => code === 429).length;
  const passed = codes.filter((code) => code !== 429).length;
  console.log(`${REQUESTS} istekten ${passed} tanesi geçti, ${limited} tanesi 429 aldı`);
  check(codes, {
    'ilk istek sınırlanmadı': (c) => c[0] !== 429,
    'sınır aşılınca 429 döndü': () => limited > 0,
    'en fazla 120 istek geçti (iki dakika penceresi)': () => passed <= 120,
  });
}
