# KargoIz

Mikroservis mimarisiyle geliştirilmiş bir kargo takip sistemidir. Gönderinin oluşturulmasından ödemeye,
şubeler arası transferden kurye dağıtımına ve alıcının canlı takibine kadar bir kargo firmasının temel
süreçlerini kapsar. Yıldız Teknik Üniversitesi BLM5126 İleri Yazılım Mimarisi dersi dönem projesi olarak
hazırlanmıştır.

- Sekiz mikroservis, tek bir API Gateway (Kong) arkasında çalışır.
- Servisler birbirleriyle çoğunlukla Apache Kafka üzerinden olaylarla haberleşir; her servisin kendi veritabanı vardır.
- Sistemin tamamı `docker compose` ile tek komutla ayağa kalkar (23 konteyner).
- Mimari kararlar, UML diyagramları ve test sonuçları proje raporunda anlatılmıştır.

## İçindekiler

1. [Mikroservisler](#mikroservisler)
2. [Teknolojiler](#teknolojiler)
3. [Gereksinimler](#gereksinimler)
4. [Kurulum ve çalıştırma](#kurulum-ve-çalıştırma)
5. [Adresler](#adresler)
6. [Demo hesapları ve test kartları](#demo-hesapları-ve-test-kartları)
7. [Testler](#testler)
8. [Yük ve kaos testi](#yük-ve-kaos-testi)
9. [Proje yapısı](#proje-yapısı)
10. [Ortam değişkenleri](#ortam-değişkenleri)
11. [Sık karşılaşılan sorunlar](#sık-karşılaşılan-sorunlar)

## Mikroservisler

| Servis | Sorumluluk | Teknoloji | Veri deposu | Swagger |
| --- | --- | --- | --- | --- |
| Kimlik (`identity-service`) | Kayıt, giriş, rol yönetimi, JWT üretimi | NestJS | PostgreSQL | `/docs/identity` |
| Gönderi (`shipment-service`) | Gönderi yaşam döngüsü, ödeme ve şube süreçlerinin koordinasyonu | NestJS | PostgreSQL | `/docs/shipment` |
| Fiyat ve Ödeme (`billing-service`) | Ücret hesaplama, kartla ödeme, iade, fark ücreti | NestJS | PostgreSQL | `/docs/billing` |
| Şube ve Kurye (`dispatch-service`) | Şubeler, kabul, transfer, kurye ataması ve teslimat | NestJS | PostgreSQL | `/docs/dispatch` |
| Takip (`tracking-service`) | Takip numarasıyla sorgulama, maskelenmiş okuma modeli | NestJS | MongoDB, Redis | `/docs/tracking` |
| Bildirim (`notification-service`) | Olaylara göre e-posta ve SMS (simülasyon) bildirimi | NestJS | PostgreSQL | `/docs/notification` |
| Canlı Konum (`live-location-service`) | Kurye konumu, alıcıya canlı harita (WebSocket) | NestJS | Redis | `/docs/live-location` |
| Rota (`route-service`) | Teslimat sırası ve rota optimizasyonu | Python, FastAPI, OR-Tools | Yok | iç ağ |

Servislere ek olarak iki simülatör çalışır: kurye GPS konumlarını üreten `courier-location-simulator` ve
ödeme sağlayıcısını taklit eden `payment-provider-mock`. Bunlar mikroservis sayılmaz, sisteme dışarıdan veri sağlar.

Servisler arası iletişim:

- **Senkron (REST):** yalnızca iki yerde, kullanıcının anında yanıt beklediği durumlarda: Gönderi → Fiyat ve Ödeme, Şube ve Kurye → Rota.
- **Asenkron (Kafka):** diğer tüm iletişim. 6 konu ve 19 olay türü kullanılır; olaylar Transactional Outbox ile yayınlanır, tüketen tarafta inbox tablosu ve idempotency anahtarları çift işlemeyi önler.

Kullanılan başlıca desenler: API Gateway, servis başına veritabanı, Outbox/Inbox, koreografi tabanlı saga,
idempotency, devre kesici (circuit breaker), CQRS (Takip servisinin okuma modeli), cache-aside ve
ölü mektup kuyruğu (DLQ). Ayrıntılar proje raporunun 5. bölümündedir.

## Teknolojiler

| Alan | Kullanılanlar |
| --- | --- |
| Servisler | TypeScript, NestJS 11 (npm workspaces monorepo); Rota servisi için Python, FastAPI, Google OR-Tools |
| Web arayüzü | React, Vite, Leaflet (harita), nginx |
| Veri | PostgreSQL (tek konteyner, servis başına ayrı veritabanı ve kullanıcı), MongoDB, Redis |
| Mesajlaşma | Apache Kafka (KRaft modu, Zookeeper yok) |
| Gateway | Kong (veritabanısız, JWT doğrulama, hız sınırı, CORS) |
| Gözlemlenebilirlik | OpenTelemetry, Jaeger (izler), Prometheus (metrikler), Grafana, Loki ve Alloy (loglar) |
| Test | Jest (Node servisleri), pytest (Rota), k6 (yük testi) |
| Yardımcı araçlar | Mailpit (e-posta yakalayıcı), Kafka UI |
| Çalıştırma | Docker Compose |

## Gereksinimler

| Araç | Sürüm | Ne için |
| --- | --- | --- |
| Docker Desktop | Güncel sürüm (Windows'ta WSL 2 ile) | Sistemin çalıştırılması |
| Node.js | 22 veya üzeri | Kurulum betiği, demo verisi, smoke testi ve yerel testler |
| Python | 3.12 veya üzeri | Yalnızca Rota servisinin testlerini yerelde çalıştırmak için (isteğe bağlı) |
| k6 | Gerekmez | Yük testi Docker imajıyla çalışır |

Önerilen kaynak: en az 8 GB RAM'i Docker'a ayrılmış bir makine. Tüm gözlem araçlarıyla birlikte 23 konteyner çalışır.
Kaynak azsa gözlem araçları kapatılabilir:
`docker compose stop grafana loki alloy jaeger prometheus`.

Kullanılan ana makine portları: 3000, 3001, 8000, 8025, 8080, 9090, 16686. Başka bir program bu portları
kullanıyorsa sistem başlamaz.

## Kurulum ve çalıştırma

Aşağıdaki komutlar proje kök klasöründe çalıştırılır.

```bash
# 1. Depoyu indirin
git clone https://github.com/MusaBilalYaz/KargoIz.git
cd KargoIz

# 2. .env dosyasını ve JWT anahtar çiftini üretir (rastgele şifrelerle)
node scripts/setup.mjs

# 3. Tüm sistemi derler ve başlatır (ilk seferde birkaç dakika sürer)
docker compose up -d --build

# 4. Durumu kontrol edin: kafka-init "exited (0)", diğerleri "healthy" olmalı
docker compose ps

# 5. Demo şubelerini, personel ve kurye hesaplarını kurar
node scripts/seed-demo.mjs

# 6. Temel işlevsellik (smoke) testi: kayıt, ödeme, şube, kurye ve takip adımları
node scripts/smoke-test.mjs

# 7. İsteğe bağlı: arayüzü denemek için farklı aşamalarda örnek gönderiler üretir (2-4 dk)
node scripts/seed-scenarios.mjs
```

Ardından web arayüzü http://localhost:3000 adresinde açılır.

Bilmeniz gerekenler:

- `node scripts/setup.mjs` ilk kurulumda bir kez çalıştırılır. Tekrar çalıştırmak mevcut şifrelere dokunmaz.
- `.env` dosyası ve `secrets/` klasörü Git'e eklenmez, her makinede kurulum betiğiyle yeniden üretilir.
- Yönetici hesabı `admin@kargo.local` olarak oluşur; şifresi `.env` içindeki `ADMIN_PASSWORD` değeridir.
- `gateway/kong.template.yml` değiştirilirse `docker compose restart kong` gerekir (Kong ayarı yalnızca açılışta okur).
- Sistemi durdurmak için `docker compose down`. Verileri de silmek için `docker compose down -v` kullanılır; bu komut bütün veritabanlarını sıfırlar.

## Adresler

| Adres | Ne var? |
| --- | --- |
| http://localhost:3000 | Web arayüzü |
| http://localhost:3000/takip | Herkese açık gönderi takibi (giriş gerektirmez) |
| http://localhost:3000/yonetim/harita | Yönetici: canlı kurye haritası (`/yonetim/bildirimler`: bildirim kayıtları) |
| http://localhost:8000/api/... | Kong API Gateway, tüm API istekleri |
| http://localhost:8000/docs/shipment | Swagger belgesi (diğer servisler için yukarıdaki tabloya bakın) |
| http://localhost:8025 | Mailpit: sistemin gönderdiği e-postalar |
| http://localhost:8080 | Kafka UI: konular ve olaylar |
| http://localhost:16686 | Jaeger: dağıtık izler |
| http://localhost:9090 | Prometheus: metrikler |
| http://localhost:3001 | Grafana: "KargoIz genel bakış" panosu ve loglar |

## Demo hesapları ve test kartları

`node scripts/seed-demo.mjs` 3 şube (İstanbul, Ankara, İzmir), 1 transfer merkezi (Eskişehir) ve aşağıdaki
hesapları oluşturur. Şifre hepsinde `Demo-Sifre-123` (yalnızca yerel geliştirme içindir).

| E-posta | Rol |
| --- | --- |
| `admin@kargo.local` | Yönetici (şifre: `.env` içindeki `ADMIN_PASSWORD`) |
| `sube.istanbul@kargo.local`, `sube.ankara@kargo.local`, `sube.izmir@kargo.local` | Şube personeli |
| `merkez@kargo.local` | Transfer merkezi personeli |
| `kurye.istanbul@kargo.local`, `kurye.ankara@kargo.local` | Kurye (`seed-scenarios.mjs` İzmir ve ek kuryeleri de ekler: `kurye.izmir@`, `kurye.ankara2@` vb.) |
| `musteri@kargo.local` | Müşteri (`seed-scenarios.mjs` veya `seed-shipments.mjs` ile oluşur; arayüzden kayıt da olunabilir) |

Ödemeler gerçek bir sağlayıcıya değil, `payment-provider-mock` simülatörüne gider. Son kullanma tarihi ileri bir
tarih, güvenlik kodu herhangi 3 hane olabilir. Ödeme sırasında istenen 6 haneli kod arayüzde SMS balonu olarak görünür.

| Kart numarası | Sonuç |
| --- | --- |
| 4111 1111 1111 1111 | Onaylanır |
| 4000 0000 0000 0002 | Reddedilir: bakiye yetersiz |
| 4000 0000 0000 0069 | Reddedilir: kartın süresi dolmuş |
| 4000 0000 0000 0127 | Reddedilir: güvenlik kodu hatalı |
| 4000 0000 0000 0119 | 8 sn gecikmeyle onaylanır (zaman aşımı ve yeniden deneme senaryosu) |

Kart numaraları hiçbir serviste saklanmaz veya loglanmaz; yalnızca son 4 hane tutulur.

Paketin yolculuğunu elle denemek için: müşteri olarak gönderi açıp ödeyin → İstanbul personeliyle takip numarasını
girip paketi kabul edin ve transfere çıkarın → merkez personeliyle varışı ve çıkışı kaydedin → Ankara
personeliyle varışı kaydedip paketi kuryeye atayın → kurye ekranından dağıtıma çıkıp teslim edin. Her adım
`/takip` sayfasından izlenebilir.

## Testler

```bash
npm install
npm test                                   # Node servisleri ve ortak paket (Jest)
```

Servislerin uçtan uca testleri gerçek HTTP katmanını ve bellekte çalışan bir PostgreSQL taklidini (pg-mem) kullanır;
Docker gerektirmez. Toplam 274 Jest testi vardır.

Rota servisinin testleri (29 test) Python ile çalıştırılır:

```bash
cd services/route-service
pip install -r requirements-dev.txt
pytest
```

Çalışan sistemin uçtan uca denemesi için `node scripts/smoke-test.mjs` kullanılır.

## Yük ve kaos testi

k6 senaryoları `load-tests/` klasöründedir ve Docker imajıyla çalışır (makineye k6 kurulumu gerekmez).
Servisleri kapatarak dayanıklılığı doğrulayan kaos testi tek komutla çalışır:

```bash
node scripts/chaos-test.mjs
```

Senaryolar, çalıştırma sırası ve ölçüm yöntemi [load-tests/README.md](load-tests/README.md) dosyasındadır.
Sonuçlar proje raporunun 6. bölümünde yorumlanmıştır. Ölçümler tek bir bilgisayarda alındığından mutlak kapasiteyi
değil, eğilimi gösterir.

## Proje yapısı

```text
KargoIz/
├── docker-compose.yml       # tüm sistem (servisler, veri depoları, gözlem araçları)
├── .env.example             # ortam değişkeni şablonu (.env bundan üretilir)
├── gateway/                 # Kong yapılandırma şablonu
├── packages/platform/       # ortak paket: olay zarfı, outbox, inbox, OpenTelemetry
├── services/
│   ├── identity-service/
│   ├── shipment-service/
│   ├── billing-service/
│   ├── dispatch-service/
│   ├── tracking-service/
│   ├── notification-service/
│   ├── live-location-service/
│   └── route-service/       # Python, FastAPI, OR-Tools
├── simulators/              # kurye konum simülatörü, simüle ödeme sağlayıcısı
├── web/                     # React web arayüzü
├── infra/                   # Kafka, PostgreSQL, MongoDB ve gözlemlenebilirlik ayarları
├── scripts/                 # kurulum, demo verisi, smoke ve kaos testi
├── load-tests/              # k6 yük testi senaryoları
└── docs/                    # geliştirme kılavuzu
```

Daha fazla geliştirici bilgisi (web arayüzünü geliştirme modunda çalıştırma, rota ayarları, gözlemlenebilirlik
ayrıntıları) için [docs/GELISTIRME.md](docs/GELISTIRME.md) dosyasına bakın.

## Ortam değişkenleri

Şifre ve anahtarlar `node scripts/setup.mjs` ile üretilir. Elle değiştirilebilecek başlıca ayarlar
(`.env.example` içinde açıklamalarıyla yer alır):

| Değişken | Varsayılan | Anlamı |
| --- | --- | --- |
| `PAYMENT_TIMEOUT_MINUTES` | 30 | Ödemenin tamamlanması için süre; dolunca gönderi iptal edilir |
| `PAYMENT_MAX_ATTEMPTS` | 3 | Reddedilen ödeme için en fazla deneme sayısı |
| `DROP_OFF_TIMEOUT_DAYS` | 7 | Şubeye getirilmeyen gönderinin iptal süresi (gün) |
| `DELIVERY_MAX_ATTEMPTS` | 2 | Teslim edilemeyen gönderi için dağıtım deneme sayısı |
| `BRANCH_HOLD_DAYS` | 3 | Şubede bekleyen gönderinin iade öncesi bekleme süresi (gün) |
| `SIM_SPEED_FACTOR` | 8 | Kurye simülatörü hız çarpanı |
| `OSRM_URL` | herkese açık demo sunucu | Karayolu rota çizgisi için OSRM sunucusu; boş bırakılırsa rota düz çizgi olur |
| `DEV_QUICK_LOGIN` | true | Giriş ekranındaki "Hızlı giriş" demo butonları (varsayılan açık) |

## Sık karşılaşılan sorunlar

| Belirti | Çözüm |
| --- | --- |
| Konteynerler başlamıyor, port hatası | 3000, 3001, 8000, 8025, 8080, 9090 ve 16686 numaralı portlar boş olmalı |
| `no Route matched with those values` (404) | Gateway şablonu değişmiştir: `docker compose restart kong` |
| Arayüzde eski sürüm görünüyor | `docker compose up -d --build web`, ardından tarayıcıda Ctrl+F5 |
| Ödeme sayfası ilk denemede 404 veriyor | Normal: ödeme kaydı olayla oluşur, arayüz isteği birkaç kez yeniden dener |
| Harita rotası düz çizgi | OSRM sunucusuna ulaşılamıyor (internet gerekir); sistem düz çizgiye geri döner |
| `429 Too Many Requests` | Takip sorgusu IP başına dakikada 60 istekle sınırlıdır (tasarım gereği) |
| Her şeyi sıfırlamak istiyorum | `docker compose down -v`, ardından kurulum adımlarını 3'ten itibaren tekrarlayın |

## Güvenlik notu

`.env` dosyası ve `secrets/` klasöründeki JWT anahtarları depoya eklenmedi. Demo şifresi yalnızca yerel deneme
içindir. Giriş ekranındaki "Hızlı giriş" paneli projeyi deneyecek kişiler için varsayılan olarak açıktır; sistem gerçek
bir ortama kurulacaksa `.env` dosyasına `DEV_QUICK_LOGIN=false` yazıp `docker compose up -d --build web` çalıştırın,
böylece butonlar ve içlerindeki demo şifreleri pakete girmez.
