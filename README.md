# KargoIz

BLM5126 İleri Yazılım Mimarisi dersi dönem projesi. Gönderi kabulünden teslimata kadar bir kargo
firmasının süreçlerini yöneten, mikroservis mimarili bir sistemdir.

## Teknolojiler

- **Servisler:** TypeScript, NestJS; Rota servisi Python (FastAPI, OR-Tools)
- **Arayüz:** React, Vite
- **Veri:** PostgreSQL (servis başına ayrı veritabanı), MongoDB, Redis
- **Mesajlaşma:** Apache Kafka (Transactional Outbox ve Inbox ile)
- **Gateway:** Kong (JWT doğrulama, hız sınırı)
- **Çalıştırma:** Docker Compose

## Servisler

| Servis | Durum |
| --- | --- |
| Kimlik | Hazır |
| Gönderi | Hazır |
| Fiyat ve Ödeme | Hazır |
| Şube ve Kurye | Hazır |
| Takip | Hazır |
| Bildirim (e-posta ve SMS simülasyonu) | Hazır |
| Canlı Konum (Redis, WebSocket) | Hazır |
| Rota (Python, OR-Tools) | Hazır |

Kurye konumlarını üreten bir simülatör (`simulators/courier-location-simulator`) ve ödeme sağlayıcısı
simülatörü de Compose ile birlikte çalışır.

## Çalıştırma

Gereksinimler: Docker Desktop ve Node.js 22 veya üzeri.

```bash
node scripts/setup.mjs            # .env ve JWT anahtarlarını üretir
docker compose up -d --build      # sistemi başlatır
node scripts/seed-demo.mjs        # demo şube ve hesaplarını kurar
node scripts/seed-scenarios.mjs   # isteğe bağlı: çok kuryeli, çok hatlı örnek gönderiler (2-4 dk)
node scripts/smoke-test.mjs       # uçtan uca denemeyi çalıştırır
```

Ardından web arayüzü http://localhost:3000 adresinde açılır. Gönderilen e-postalar
http://localhost:8025 (Mailpit) adresinde görünür; yönetici hesabıyla **Yönetim → Canlı harita** ve
**Yönetim → Bildirimler** sayfaları açılır. Gateway yapılandırması (`gateway/kong.template.yml`)
değiştiğinde `docker compose restart kong` komutu gerekir. Herkese açık gönderi takibi
`/takip` sayfasındadır. Demo hesapları, test kartları, API adresleri ve mimari ayrıntıları
için [docs/GELISTIRME.md](docs/GELISTIRME.md) dosyasına bakın.

## Testler

```bash
npm install
npm test
```

## Yük ve kaos testi

k6 yük senaryoları (`load-tests/`) ve servis kapatarak dayanıklılığı doğrulayan kaos testi
(`node scripts/chaos-test.mjs`) rapor bölüm 8'deki sonuçları üretir. Adım adım çalıştırma
yönergesi: [load-tests/README.md](load-tests/README.md).

## Güvenlik notu

`.env` dosyası ve `secrets/` klasöründeki JWT anahtarları depoya eklenmez; her kurulumda
`node scripts/setup.mjs` ile yeniden üretilir.
