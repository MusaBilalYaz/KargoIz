# KargoIz

BLM5126 İleri Yazılım Mimarisi dersi dönem projesi. Gönderi kabulünden teslimata kadar bir kargo
firmasının süreçlerini yöneten, mikroservis mimarili bir sistemdir.

## Teknolojiler

- **Servisler:** TypeScript, NestJS (Python FastAPI ile Rota servisi planlı)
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
| Bildirim, Canlı Konum, Rota | Planlı |

## Çalıştırma

Gereksinimler: Docker Desktop ve Node.js 22 veya üzeri.

```bash
node scripts/setup.mjs            # .env ve JWT anahtarlarını üretir
docker compose up -d --build      # sistemi başlatır
node scripts/seed-demo.mjs        # demo şube ve hesaplarını kurar
node scripts/smoke-test.mjs       # uçtan uca denemeyi çalıştırır
```

Ardından web arayüzü http://localhost:3000 adresinde açılır. Herkese açık gönderi takibi
`/takip` sayfasındadır. Demo hesapları, test kartları, API adresleri ve mimari ayrıntıları
için [docs/GELISTIRME.md](docs/GELISTIRME.md) dosyasına bakın.

## Testler

```bash
npm install
npm test
```

## Güvenlik notu

`.env` dosyası ve `secrets/` klasöründeki JWT anahtarları depoya eklenmez; her kurulumda
`node scripts/setup.mjs` ile yeniden üretilir.
