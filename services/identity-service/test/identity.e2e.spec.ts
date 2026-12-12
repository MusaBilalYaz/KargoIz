import { generateKeyPairSync } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { authProviders, configureApp, OutboxMessage } from '@kargo/platform';
import { DataType, newDb } from 'pg-mem';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AuthService } from '../src/auth/auth.service';
import { IDENTITY_ENTITIES, IDENTITY_MIGRATIONS } from '../src/app.module';
import { IdentityModule } from '../src/identity.module';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

async function createInMemoryDataSource(): Promise<DataSource> {
  const db = newDb({ autoCreateForeignKeyIndices: true });
  db.public.registerFunction({ name: 'current_database', implementation: () => 'identity_test' });
  db.public.registerFunction({ name: 'version', implementation: () => 'PostgreSQL 17' });
  db.public.registerFunction({ name: 'now', returns: DataType.timestamptz, implementation: () => new Date(), impure: true });
  const dataSource: DataSource = await db.adapters.createTypeormDataSource({
    type: 'postgres',
    entities: IDENTITY_ENTITIES,
    migrations: IDENTITY_MIGRATIONS,
  });
  await dataSource.initialize();
  await dataSource.runMigrations();
  return dataSource;
}

describe('Kimlik servisi (uçtan uca)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  const http = () => request(app.getHttpServer());
  const customer = { email: 'Ayse@Example.com', password: 'Guclu-Sifre-123', fullName: 'Ayşe Yılmaz' };
  const credentials = { email: customer.email, password: customer.password };

  beforeAll(async () => {
    process.env.JWT_PRIVATE_KEY = privateKey;
    dataSource = await createInMemoryDataSource();
    const moduleRef = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRootAsync({
          useFactory: () => ({ type: 'postgres', entities: IDENTITY_ENTITIES }),
          dataSourceFactory: async () => dataSource,
        }),
        IdentityModule,
      ],
      providers: [...authProviders(() => publicKey)],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app, { serviceName: 'identity', description: 'test' });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('müşteri kaydeder, e-postayı küçük harfe çevirir ve belirteç döner', async () => {
    const response = await http().post('/api/auth/register').send(customer).expect(201);
    expect(response.body.user).toMatchObject({ email: 'ayse@example.com', role: 'customer' });
    expect(response.body.user.passwordHash).toBeUndefined();
    expect(response.body).toMatchObject({ tokenType: 'Bearer', expiresIn: 900 });
  });

  it('kayıtla aynı işlemde UserRegistered olayını outbox tablosuna yazar', async () => {
    const rows = await dataSource.getRepository(OutboxMessage).find();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ topic: 'identity.events', eventType: 'UserRegistered', sentAt: null });
    expect(rows[0].envelope.payload).toMatchObject({ email: 'ayse@example.com', role: 'customer' });
  });

  it('aynı e-postayla ikinci kaydı 409 ile reddeder', async () => {
    const response = await http().post('/api/auth/register').send(customer).expect(409);
    expect(response.body.code).toBe('EMAIL_TAKEN');
  });

  it('geçersiz girdiyi 400 VALIDATION_FAILED ile reddeder', async () => {
    const response = await http()
      .post('/api/auth/register')
      .send({ email: 'gecersiz', password: 'kisa', fullName: 'A' })
      .expect(400);
    expect(response.body.code).toBe('VALIDATION_FAILED');
    expect(response.body.traceId).toBeDefined();
  });

  it('girişte kısa şifre doğrulama hatası değil, genel "hatalı bilgi" yanıtı verir', async () => {
    const response = await http().post('/api/auth/login').send({ ...credentials, password: 'kisa' }).expect(401);
    expect(response.body.code).toBe('INVALID_CREDENTIALS');
  });

  it('yanlış şifrede ve kayıtsız e-postada aynı 401 yanıtını verir', async () => {
    const wrong = await http().post('/api/auth/login').send({ ...credentials, password: 'Yanlis-Sifre-1' }).expect(401);
    const unknown = await http().post('/api/auth/login').send({ ...credentials, email: 'yok@example.com' }).expect(401);
    expect(wrong.body.code).toBe('INVALID_CREDENTIALS');
    expect(unknown.body.message).toBe(wrong.body.message);
  });

  it('erişim belirteciyle kullanıcı bilgisini döner, belirteçsiz 401 verir', async () => {
    const login = await http().post('/api/auth/login').send(credentials).expect(200);
    const me = await http().get('/api/users/me').set('Authorization', `Bearer ${login.body.accessToken}`).expect(200);
    expect(me.body.email).toBe('ayse@example.com');
    await http().get('/api/users/me').expect(401);
  });

  it('yenileme belirteci erişim belirteci yerine kullanılamaz', async () => {
    const login = await http().post('/api/auth/login').send(credentials).expect(200);
    await http().get('/api/users/me').set('Authorization', `Bearer ${login.body.refreshToken}`).expect(401);
  });

  it('yenilemede belirteci döndürür; eski belirteç tekrar kullanılırsa tüm aileyi iptal eder', async () => {
    const login = await http().post('/api/auth/login').send(credentials).expect(200);
    const first = login.body.refreshToken;

    const rotated = await http().post('/api/auth/refresh').send({ refreshToken: first }).expect(200);
    expect(rotated.body.refreshToken).not.toBe(first);

    const reuse = await http().post('/api/auth/refresh').send({ refreshToken: first }).expect(401);
    expect(reuse.body.code).toBe('REFRESH_TOKEN_REUSED');

    // Saldırgan eski belirteci kullandığı için meşru kullanıcının yeni belirteci de geçersiz olur
    await http().post('/api/auth/refresh').send({ refreshToken: rotated.body.refreshToken }).expect(401);
  });

  it('çıkıştan sonra yenileme belirteci çalışmaz', async () => {
    const login = await http().post('/api/auth/login').send(credentials).expect(200);
    await http()
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .send({ refreshToken: login.body.refreshToken })
      .expect(204);
    await http().post('/api/auth/refresh').send({ refreshToken: login.body.refreshToken }).expect(401);
  });

  it('personel hesabını yalnızca yönetici açabilir', async () => {
    const courier = { email: 'kurye@kargo.local', password: 'Kurye-Sifre-123', fullName: 'Mehmet Kurye', role: 'courier' };
    const asCustomer = await http().post('/api/auth/login').send(credentials).expect(200);
    await http()
      .post('/api/users')
      .set('Authorization', `Bearer ${asCustomer.body.accessToken}`)
      .send(courier)
      .expect(403);

    await app.get(AuthService).ensureAdmin('admin@kargo.local', 'Yonetici-Sifre-1');
    const asAdmin = await http()
      .post('/api/auth/login')
      .send({ email: 'admin@kargo.local', password: 'Yonetici-Sifre-1' })
      .expect(200);
    const created = await http()
      .post('/api/users')
      .set('Authorization', `Bearer ${asAdmin.body.accessToken}`)
      .send(courier)
      .expect(201);
    expect(created.body).toMatchObject({ email: 'kurye@kargo.local', role: 'courier' });
  });

  it('kayıtta müşteri dışında rol seçilemez', async () => {
    await http()
      .post('/api/auth/register')
      .send({ ...customer, email: 'sahte@example.com', role: 'admin' })
      .expect(400);
  });
});
