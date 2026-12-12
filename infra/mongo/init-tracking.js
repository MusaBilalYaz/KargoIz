// MongoDB konteyneri ilk kez başlarken bir kez çalışır.
// Takip servisine yalnızca kendi veritabanında okuma-yazma yetkisi olan bir kullanıcı açar.
const trackingDb = db.getSiblingDB('tracking');
trackingDb.createUser({
  user: 'tracking_user',
  pwd: process.env.TRACKING_DB_PASSWORD,
  roles: [{ role: 'readWrite', db: 'tracking' }],
});
print('tracking veritabanı kullanıcısı oluşturuldu');
