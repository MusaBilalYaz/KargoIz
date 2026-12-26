# Yük ve kaos testleri

Rapor 2.4'teki ölçülebilir gereksinimleri çalışan sistem üzerinde doğrular. Her senaryo bir gereksinime bağlıdır;
eşikler (threshold) gereksinimin hedefidir, eşik tutmazsa k6 hata koduyla çıkar.

| Gereksinim | Araç | Hedef |
|---|---|---|
| NFR-09 hız sınırı | `rate-limit.js` | Takip sorgusunda IP başına dakikada 60 istek, aşımda 429 |
| NFR-01 performans | `tracking.js` (`PROFILE=load`) | 200 eşzamanlı kullanıcıda takip sorgusu p95 < 100 ms |
| NFR-02 ölçeklenebilirlik | `tracking.js` (`PROFILE=scale`) | Takip servisi 1 → 3 kopyada saniyedeki istek sayısı artar |
| NFR-13 rota süresi | `route.js` | 30 teslimatlık liste için p95 < 5 sn |
| NFR-03/04/05/06/07/12/14 | `scripts/chaos-test.mjs` | Servis kapatma, devre kesici, olay birikimi, idempotency, tutarlılık |

## Yöntem

- **Araç:** [k6](https://k6.io), Docker imajı olarak `docker compose --profile loadtest` ile çalışır; makineye kurulum gerekmez.
  k6 konteyneri Gateway'e Docker ağı içinden (`http://kong:8000`) bağlanır, böylece ana makinedeki port yönlendirmesi ölçümü bozmaz.
- **Ölçülen:** istek süresi (ortalama, ortanca, p90, p95, p99, en yüksek), hata oranı ve saniyedeki istek sayısı.
  Gerekçe: ortalama uç değerleri gizler, kullanıcı deneyimi yüksek yüzdelik dilimlerle ölçülür.
- **Isınma:** Önbellek ölçümden önce her takip numarası bir kez sorgulanarak ısıtılır; NFR-01 önbellekten yanıtı ölçer.
- **Gerçekçi yük:** `load` profilinde her kullanıcı istekler arasında 0,2–0,6 sn bekler; isteklerin %5'i bilinmeyen numaradır (404 yolu).
  `scale` profilinde bekleme yoktur: amaç kullanıcı davranışı değil, azami işlem hacmidir.
- **Sınırlılık (raporda 6.2'de belirtilmiştir):** Yük üreticisi, Gateway, servisler ve veritabanları **aynı makinenin CPU'sunu paylaşır**.
  Sonuçlar mutlak kapasite değil, 1 ve 3 kopya arasındaki **göreli** farkı gösterir; kopyalar arttıkça Kong, Redis ve k6 da aynı çekirdekleri kullanır.

## Hız sınırı neden yükseltilir?

Takip sorgusu IP başına dakikada 60 istekle sınırlıdır (NFR-09). k6'nın tüm sanal kullanıcıları tek IP'den (k6 konteyneri) geldiği
için sınır yükseltilmeden ilk dakikadan sonra yalnızca 429 alınır. Sınır `TRACKING_RATE_LIMIT_PER_MINUTE` ortam değişkeniyle
ayarlanır (varsayılan 60) ve **yalnızca test süresince** yükseltilir. NFR-09'un kendisi (`rate-limit.js`) varsayılan sınırla ölçülür.

## Çalıştırma sırası

Sistemin açık ve sağlıklı olması gerekir (`docker compose up -d --build`, `node scripts/setup.mjs` daha önce çalıştırılmış olmalı).
Komutlar proje kökünden verilir. Sonuç dosyaları `load-tests/results/` altına yazılır ve git'e gönderilmez.

### 1. Veriyi hazırla ve hız sınırını doğrula (varsayılan sınırla)

```
node load-tests/prepare.mjs 25
docker compose --profile loadtest run --rm k6 run --summary-export=/results/rate-limit.json /scripts/rate-limit.js
```

`prepare.mjs`, gerçek akışla 25 ödenmiş gönderi açar ve takip numaralarını `load-tests/data/tracking-numbers.json` dosyasına yazar.
Beklenen çıktı: `130 istekten 60 tanesi geçti, 70 tanesi 429 aldı` ve üç kontrolün de ✓ olması.

### 2. Hız sınırını yükselt

`.env` dosyasının sonuna `TRACKING_RATE_LIMIT_PER_MINUTE=100000` satırını ekleyin, sonra:

```
docker compose up -d kong
```

Kong açılışında `Takip sorgusu hız sınırı: IP başına dakikada 100000 istek` satırını yazar (`docker compose logs kong | findstr "hız sınırı"`).

### 3. Yük testi (NFR-01), 1 kopya

```
docker compose --profile loadtest run --rm k6 run --summary-export=/results/tracking-load.json -e PROFILE=load /scripts/tracking.js
```

Süre yaklaşık 2 dakika 10 sn. Bakılacak satır: `http_req_duration{name:tracking}` içindeki `p(95)`; eşik `p(95)<100`. Hata oranı (`http_req_failed`) %1'in altında olmalıdır.

### 4. Ölçeklenme (NFR-02): 1 kopya ve 3 kopya

```
docker compose --profile loadtest run --rm k6 run --summary-export=/results/tracking-scale-1x.json -e PROFILE=scale /scripts/tracking.js
docker compose up -d --scale tracking-service=3 tracking-service
```

Kong'un yeni kopyaları görmesi için 15 sn bekleyin, ardından:

```
docker compose --profile loadtest run --rm --no-deps k6 run --summary-export=/results/tracking-scale-3x.json -e PROFILE=scale /scripts/tracking.js
```

`--no-deps` zorunludur: bu bayrak olmadan `docker compose run` bağımlı servisleri yeniden hizalar ve takip servisini
varsayılan 1 kopyaya geri çeker; test sessizce tek kopyayla çalışır. Başlamadan önce `docker compose ps tracking-service`
ile üç kopyanın ayakta olduğunu doğrulayın.

Karşılaştırılacak değer: `http_reqs` satırındaki saniyedeki istek sayısı (ve `p(95)`). İsteğin gerçekten 3 kopyaya dağıldığını
Prometheus'ta (http://localhost:9090) şu sorguyla doğrulayın; üç ayrı `instance` görünmelidir:

```
sum by (instance) (rate(http_request_duration_seconds_count{service="tracking"}[1m]))
```

Bittiğinde: `docker compose up -d --scale tracking-service=1 tracking-service`.

### 5. Rota süresi (NFR-13)

```
docker compose --profile loadtest run --rm k6 run --summary-export=/results/route.json /scripts/route.js
```

Rota servisi doğrudan çağrılır (Gateway yolu yoktur). Eşik: 30 duraklı istek için `p(95)<5000`. Çözücü, kendisine tanınan 2 sn'lik arama süresinin
tamamını kullandığı için yaklaşık 2 sn'lik yanıt süresi beklenir.

### 6. Kaos testi (NFR-03, 04, 05, 06, 07, 12, 14)

Hız sınırı yükseltilmiş durumdayken (adım 2) çalıştırın:

```
node scripts/chaos-test.mjs
```

Yaklaşık 6–8 dakika sürer. Betik sırayla şunları yapar ve her adım için ✓ veya ✗ yazar:

1. Tüm konteynerlerin sağlıklı olduğunu denetler (NFR-14).
2. 8 gönderi için "Oluşturuldu" durumunun takip sorgusuna yansıma süresini 100 ms çözünürlükle ölçer (NFR-07).
3. Aynı `Idempotency-Key` ile ödemeyi ve aynı Kafka olayını tekrar göndererek ikinci etki oluşmadığını gösterir (NFR-06).
4. **Rota servisini durdurur:** rota isteği hata vermez, atama sırasıyla döner; devre kesici açılır (log), açıkken yanıt hızlıdır;
   kurye konumu haritaya ulaşır; teslimat tamamlanır; servis dönünce devre kesici kendiliğinden kapanır (NFR-03, 04, 12).
5. **Bildirim servisini durdurur:** 50 gönderi oluşturur (ödeme, gönderi ve takip akışları çalışır), servisi açar ve 50 gönderinin
   bildirimlerinin hepsinin, tekrarsız işlendiğini doğrular (NFR-03, 05).

Betik durdurduğu servisi hata olsa bile yeniden başlatır. Olay sayısı `CHAOS_EVENTS=20 node scripts/chaos-test.mjs` ile değiştirilebilir.
Ayrıntılı sonuç `load-tests/results/kaos-<zaman>.json` dosyasına yazılır.

### 7. Temizlik

`.env` içindeki `TRACKING_RATE_LIMIT_PER_MINUTE` satırını silin ve `docker compose up -d kong` çalıştırın; hız sınırı 60'a döner.

## Sonuçları rapora aktarma

Her komutun sonundaki özet ve `results/` altındaki JSON dosyaları raporun 6.2 ve 6.3 bölümlerine girer. Kayıt altına alınacak bilgiler:
makinenin işlemcisi ve bellek miktarı, Docker'a ayrılan kaynak, her senaryonun p95 ve hata oranı, 1 ve 3 kopyadaki saniyedeki istek sayısı.
