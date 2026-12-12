# secrets/

Bu klasör `node scripts/setup.mjs` komutunun ürettiği JWT anahtar çiftini tutar:

- `jwt-private.pem`: yalnızca Kimlik servisine bağlanır, belirteçleri imzalar.
- `jwt-public.pem`: Gateway ve diğer servisler belirteçleri bununla doğrular.

Anahtar dosyaları Git'e gönderilmez (`.gitignore`).
