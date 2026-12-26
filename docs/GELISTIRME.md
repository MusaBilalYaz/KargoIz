# KargoIz: geliştirme ve kullanım kılavuzu

BLM5126 İleri Yazılım Mimarisi dersi dönem projesi. Gönderi kabulünden teslimata kadar bir kargo
firmasının süreçlerini yöneten, birbirinden bağımsız çalışan 8 mikroservisten oluşan sistem.

Mimari kararların, diyagramların ve gereksinimlerin tamamı proje raporundadır.

## Gereksinimler

- Docker Desktop (Windows'ta WSL 2 altyapısıyla)
- Node.js 22 veya üzeri (yalnızca kurulum betiği, smoke testi ve yerel testler için)

## Hızlı başlangıç

```bash
# 1. Rastgele şifrelerle .env dosyasını ve JWT anahtar çiftini üret
#    (yeni ayarlar eklendiğinde tekrar çalıştırılabilir; var olan değerlere dokunmaz)
node scripts/setup.mjs

# 2. Sistemi derle ve başlat
docker compose up -d --build

# 3. Durumu kontrol et (kafka-init "exited (0)", diğerleri "healthy" olmalı)
docker compose ps -a

# 4. Demo şubelerini, personel ve kurye hesaplarını kur (tekrar çalıştırılabilir)
node scripts/seed-demo.mjs

# 5. Sistemi Gateway üzerinden uçtan uca dene (kimlik, ödeme sagası, şube, kurye ve takip)
node scripts/smoke-test.mjs

# 6. İsteğe bağlı: arayüzü denemek için farklı aşamalarda örnek gönderiler üret
#    (müşteri: musteri@kargo.local, şifre Demo-Sifre-123; takip numaraları ekrana yazılır)
node scripts/seed-shipments.mjs
```

Ardından http://localhost:3000 adresinden hesap oluşturup gönderi açabilirsin.

| Adres | Ne var? |
| --- | --- |
| http://localhost:3000 | Web arayüzü |
| http://localhost:8000/api/... | Kong API Gateway: tüm API istekleri |
| http://localhost:3000/takip | Herkese açık gönderi takibi (giriş gerektirmez) |
| http://localhost:3000/izle/<belirteç> | Alıcının SMS ile aldığı canlı kurye haritası (yalnızca dağıtımdayken) |
| http://localhost:3000/yonetim/harita, `/yonetim/bildirimler` | Yönetici: canlı kurye haritası ve bildirim kayıtları |
| http://localhost:8000/docs/identity, `/docs/billing`, `/docs/shipment`, `/docs/dispatch`, `/docs/tracking`, `/docs/notification`, `/docs/live-location` | Servislerin Swagger belgeleri |
| http://localhost:8025 | Mailpit: sistemin gönderdiği e-postalar |
| http://localhost:8080 | Kafka UI: konular ve olaylar |

İlk yönetici hesabı `admin@kargo.local`, şifresi `.env` dosyasındaki `ADMIN_PASSWORD` değeridir.

> **Gateway değişikliği:** `gateway/kong.template.yml` değiştiğinde `docker compose restart kong` çalıştırın.
> Kong yapılandırmasını yalnızca konteyner açılırken okur; yeniden başlatılmazsa yeni rotalar için
> `no Route matched with those values` (404) yanıtı döner.

### Demo hesapları

`node scripts/seed-demo.mjs` betiği 3 şube (İstanbul, Ankara, İzmir), 1 transfer merkezi (Eskişehir) ve
aşağıdaki hesapları oluşturur. Hepsinin şifresi `Demo-Sifre-123` değeridir (yalnızca yerel geliştirme için).
Girişten sonra her rol kendi ekranına yönlenir.

| E-posta | Rol | Bağlı olduğu yer |
| --- | --- | --- |
| `sube.istanbul@kargo.local` | Şube personeli | İstanbul, Kadıköy Şubesi |
| `sube.ankara@kargo.local` | Şube personeli | Ankara, Çankaya Şubesi |
| `sube.izmir@kargo.local` | Şube personeli | İzmir, Konak Şubesi |
| `merkez@kargo.local` | Merkez personeli | Eskişehir Transfer Merkezi |
| `kurye.ankara@kargo.local` | Kurye | Ankara, Çankaya Şubesi |
| `kurye.istanbul@kargo.local` | Kurye | İstanbul, Kadıköy Şubesi |

Paketin yolculuğu elle denenebilir: müşteri olarak gönderi açıp ödeyin; İstanbul personeliyle takip
numarasını girip paketi kabul edin ve transfere çıkarın; merkez personeliyle varışı ve çıkışı kaydedin;
Ankara personeliyle varışı kaydedip paketi kuryeye atayın; kurye ekranından dağıtıma çıkıp teslim edin.
Her adımı `/takip` sayfasından izleyebilirsiniz.

### Test kartları

Ödemeler gerçek bir sağlayıcıya değil, `payment-provider-mock` simülatörüne gider. Son kullanma
tarihi ileri bir tarih, güvenlik kodu herhangi 3 hane olabilir.

Ödeme iki adımlıdır (3D Secure simülasyonu): kart bilgileri geçerliyse sağlayıcı 6 haneli bir kod
üretir ve arayüzde SMS balonu olarak gösterilir; kod girilince ödeme alınır. Hatalı kod ödeme deneme
hakkından düşmez (3 hatalı kodda doğrulama kilitlenir, kod 5 dakika geçerlidir). Kart numarası hiçbir
serviste saklanmaz veya günlüğe yazılmaz. Yanıt gecikirse sayfa kapatılsa bile servis yarım kalan
ödemeleri her 10 saniyede bir sağlayıcıyla karşılaştırıp sonuçlandırır (mutabakat görevi).

| Kart numarası | Sonuç |
| --- | --- |
| 4111 1111 1111 1111 | Onaylanır |
| 5555 5555 5555 4444 | Onaylanır |
| 4000 0000 0000 0002 | Reddedilir: bakiye yetersiz |
| 4000 0000 0000 0069 | Reddedilir: kartın süresi dolmuş |
| 4000 0000 0000 0127 | Reddedilir: güvenlik kodu hatalı |
| 4000 0000 0000 0119 | 8 sn gecikmeyle onaylanır; servis 5 sn sonra "sonuç belirsiz" döner, aynı işlem tekrarlanınca ödeme tamamlanır |

## Depo yapısı

```
├── docker-compose.yml
├── gateway/            # Kong bildirimsel yapılandırması ve açılış betiği
├── infra/              # PostgreSQL, MongoDB ve Kafka başlangıç betikleri
├── packages/
│   └── platform/       # Servislerin paylaştığı teknik altyapı kodu
├── services/
│   ├── identity-service/
│   ├── shipment-service/
│   ├── billing-service/
│   ├── dispatch-service/   # Şube ve Kurye
│   ├── tracking-service/
│   ├── notification-service/
│   ├── live-location-service/
│   └── route-service/      # Python (FastAPI, OR-Tools)
├── simulators/
│   ├── payment-provider-mock/       # Sanal ödeme sağlayıcısı
│   └── courier-location-simulator/  # Dağıtımdaki kuryeleri hareket ettirir
├── web/                # React arayüzü (nginx ile sunulur)
├── scripts/            # Kurulum ve smoke testi betikleri
└── secrets/            # Üretilen JWT anahtarları (Git'e gönderilmez)
```

## Servisler

| Servis | Durum | Öne çıkanlar |
| --- | --- | --- |
| Kimlik (`identity-service`) | Hazır | RS256 JWT, 15 dk erişim / 7 gün yenileme belirteci, belirteç rotasyonu ve çalınan belirtecin yeniden kullanım tespiti, `UserRegistered` olayı outbox ile |
| Gönderi (`shipment-service`) | Hazır | 12 durumlu durum makinesi, ödeme sagasının başlatıcısı, 30 dk ödeme ve 7 gün şubeye teslim süresi için zaman aşımı işi, Fiyat servisine devre kesicili çağrı |
| Fiyat ve Ödeme (`billing-service`) | Hazır | Desi ve bölgeye göre sürümlü tarife, 15 dk geçerli teklif, `Idempotency-Key` ile tekrarlanabilir ödeme, 3 deneme hakkı, iptalde otomatik iade |
| Şube ve Kurye (`dispatch-service`) | Hazır | Şube ve merkez tanımı, tartım ve ölçümle kabul, transfer, kapasiteli kurye ataması, adreste ve şubede teslim (kimlik kontrolü), 2 deneme hakkı, 3 gün şubede bekleme sonrası otomatik iade |
| Takip (`tracking-service`) | Hazır | Olaylardan MongoDB okuma modeli, herkese açık ve adları maskeli sorgu, Redis önbelleği (çökse de sorgu çalışır), iyimser sürüm denetimi |
| Bildirim (`notification-service`) | Hazır | Olaylardan e-posta (Mailpit) ve SMS (simülasyon) bildirimi, tüm kayıtlar veritabanında, `(olay, tür, hedef, kanal)` benzersizliğiyle mükerrer bildirim yok, gönderim ayrı döngüde üstel bekleyişle yeniden denenir, e-posta sunucusu kapalıyken Kafka tüketimi sürer |
| Canlı Konum (`live-location-service`) | Hazır | Yalnızca Redis: son konum (10 dk), süreli ve imzadan türetilmiş takip bağlantısı (12 sa), WebSocket yayını (`/api/live/ws`, kimlik ilk iletide), 60 sn konum gelmezse "son görülme" |
| Rota (`route-service`, Python) | Hazır | FastAPI ve OR-Tools; depo çıkışlı ve dönüşlü, araç kapasiteli tek araç rotası; servis kapalıyken liste atama sırasıyla gösterilir (UC-04) |

### Gönderi ve ödeme sagası

```
Müşteri gönderi açar ─► ShipmentRequested ─► Ödeme kaydı açılır (30 dk, 3 hak)
Kart onaylanır       ─► PaymentCompleted  ─► Gönderi "Oluşturuldu", takip numarası atanır
Kart reddedilir      ─► PaymentFailed     ─► 3. retten sonra gönderi iptal edilir
Gönderi iptal edilir ─► ShipmentCancelled ─► Ödeme alınmışsa karta iade (RefundIssued)
```

### Teslimat akışı

```
Şube kabul eder (tartım) ─► ShipmentAcceptedAtBranch ─► Fiyat servisi fark ücretini hesaplar (AdditionalChargeIssued)
Transfer çıkış ve varış  ─► ShipmentDepartedToHub / ArrivedAtHub / ArrivedAtDestination
Kurye dağıtıma çıkar     ─► ShipmentOutForDelivery
Adreste teslim           ─► ShipmentDelivered
Teslim edilemedi         ─► DeliveryFailed ─► 2. denemeden sonra, ret veya 3 gün bekleme: ShipmentReturnInitiated
İade göndericiye verilir ─► ShipmentReturnedToSender
```

Gönderi servisi bu olaylarla durumunu, takip servisi de herkese açık zaman çizelgesini günceller.

### Bildirim, rota ve canlı konum

```
Kurye "Rotayı hesapla" der ─► Şube ve Kurye ─► Rota servisi (POST /optimize, 4 sn zaman aşımı, devre kesici)
Kurye dağıtıma çıkar       ─► ShipmentOutForDelivery (hedef koordinatı, rota sırası)
                              ├─► Canlı Konum: süreli bağlantı üretir ─► LiveTrackingLinkCreated ─► Bildirim: alıcıya SMS
                              ├─► Bildirim: göndericiye e-posta, alıcıya SMS
                              └─► Simülatör: kuryeyi rota sırasıyla ilerletir ─► CourierLocationUpdated (3 sn) ─► Canlı Konum ─► WebSocket
Teslim / teslim edilemedi  ─► Canlı Konum bağlantıyı kapatır (410), Bildirim gönderici ve alıcıyı bilgilendirir
```

Kurye simülatörünü hızlandırmak için `.env` dosyasına `SIM_SPEED_FACTOR=20` gibi bir değer yazıp
`docker compose up -d courier-location-simulator` çalıştırılabilir.

## Ortak platform paketi

`packages/platform` yalnızca teknik altyapı kodunu içerir; alan modeli servisler arasında paylaşılmaz.

| Modül | Görevi | Rapordaki karşılığı |
| --- | --- | --- |
| `events` | Olay zarfı ve olay-konu kataloğu | 5.4, 7.5 |
| `outbox` | Transactional Outbox: olayları aynı veritabanı işleminde yazar, Kafka'ya aktarır | 7.4, NFR-05 |
| `inbox` | İdempotent tüketim: aynı olayın etkisi yalnızca bir kez uygulanır | 7.4, NFR-06 |
| `kafka` | Tüketici sarmalayıcısı: 3 yeniden deneme, ardından hata kuyruğu (DLQ) | 7.5 |
| `messaging` | Kafka üreticisi ve outbox yayıncısının yaşam döngüsü | 7.3 |
| `resilience` | Zaman aşımı, yeniden deneme ve devre kesici | 7.4, NFR-04 |
| `auth` | RS256 JWT doğrulama, `@Public()` ve `@Roles()` | 7.6, NFR-08 |
| `http` | Ortak açılış, standart hata yanıtı `{ code, message, traceId }` | 6.4 |
| `logging` | Kart ve şifre alanlarını gizleyen JSON loglar | 7.6, NFR-11 |
| `health` | `/health/live` ve `/health/ready` | NFR-14 |

## Testler

```bash
npm install
npm test
```

Servislerin uçtan uca testleri gerçek HTTP katmanını ve bellekte çalışan bir PostgreSQL taklidini
(pg-mem) kullanır; Docker gerektirmez. Kafka olayları testlerde doğrudan tüketiciye verilir.

## Web arayüzünü geliştirme modunda çalıştırma

Sistem Docker'da çalışırken arayüz değişikliklerini anında görmek için:

```bash
npm install
npm run dev -w @kargo/web   # http://localhost:5173, /api istekleri localhost:8000'e iletilir
```

## Geliştirme kolaylıkları

- **Hızlı giriş butonları:** Giriş ekranının altındaki "Hızlı giriş" paneli demo hesaplarıyla tek tıkla oturum açar.
  Projeyi deneyecekler için varsayılan olarak açıktır. Gerçek bir ortama kurulacaksa `.env` dosyasına
  `DEV_QUICK_LOGIN=false` yazıp `docker compose up -d --build web` çalıştırın; panel ve içindeki demo şifreleri pakete girmez.
  (Müşteri hesabı için bir kez `node scripts/seed-shipments.mjs` çalıştırılmış olmalıdır.)
- **Karayolu rotası:** Rota servisi, durakların arasındaki yol çizgisini OSRM sunucusundan alır
  (varsayılan: herkese açık demo sunucu, internet gerekir). Sunucuya ulaşılamazsa rota düz çizgiyle gösterilir ve
  mesafeler kuş uçuşu hesaplanır. Kendi sunucunuz için `.env` içinde `OSRM_URL`, kapatmak için `OSRM_URL=` yazın.
- **Büyük harita:** Haritaya tıklayın ya da "Büyüt" düğmesine basın; pencerede sürükleyip yakınlaştırabilirsiniz. Esc ile kapanır.

## Adım 5: Gözlemlenebilirlik

| Araç | Adres | Ne için |
|---|---|---|
| Grafana | http://localhost:3001 | Panolar (KargoIz genel bakış) ve loglar. Giriş yapmadan izlenir; düzenleme için `admin` ve `.env` içindeki `GRAFANA_ADMIN_PASSWORD` |
| Jaeger | http://localhost:16686 | Dağıtık izler (bir isteğin servisler ve Kafka üzerinden yolu) |
| Prometheus | http://localhost:9090 | Ham metrikler, `Status > Targets` ile servis sağlığı |

- Her Node servisi iç ağda `:9100/metrics` yayınlar (Gateway'den erişilemez). Rota servisi `:3000/metrics`, Kong `:8100/metrics`.
- İz bağlamı HTTP'de `traceparent` başlığıyla, Kafka'da outbox satırındaki `traceparent` ile taşınır.
- Loglar JSON'dur; `trace_id` alanı Grafana'da Jaeger'a bağlanır (Loki > Iz bağlantısı).
- Kong yapılandırması başlangıçta okunduğu için şablon değişince: `docker compose restart kong`.
- Kaynak tasarrufu: `docker compose stop grafana loki alloy jaeger prometheus` ile gözlem araçları kapatılabilir; servisler çalışmaya devam eder.
