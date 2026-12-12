#!/usr/bin/env node
// İlk kurulum betiği. Windows, macOS ve Linux'ta aynı şekilde çalışır:
//   node scripts/setup.mjs
//
// 1. .env.example şablonundan .env üretir; boş bırakılan şifre ve anahtar alanlarını
//    rastgele değerlerle doldurur. Var olan .env dosyasındaki dolu değerlere dokunmaz.
// 2. JWT imzası için RSA anahtar çiftini secrets/ klasörüne yazar (yoksa).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const examplePath = join(root, '.env.example');
const envPath = join(root, '.env');
const secretsDir = join(root, 'secrets');

const isSecretKey = (key) => /(PASSWORD|SECRET)$/.test(key);
const randomSecret = () => randomBytes(24).toString('hex');

function parseEnv(text) {
  const values = new Map();
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match) values.set(match[1], match[2]);
  }
  return values;
}

const existing = existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : new Map();
let generated = 0;
const output = readFileSync(examplePath, 'utf8')
  .split(/\r?\n/)
  .map((line) => {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!match) return line;
    const [, key, templateValue] = match;
    const current = existing.get(key);
    if (current) return `${key}=${current}`;
    if (isSecretKey(key) && !templateValue) {
      generated += 1;
      return `${key}=${randomSecret()}`;
    }
    return `${key}=${templateValue}`;
  })
  .join('\n');

writeFileSync(envPath, output);
console.log(`.env hazır (${generated} yeni gizli değer üretildi).`);
const finalEnv = parseEnv(output);
console.log(`Yönetici hesabı: ${finalEnv.get('ADMIN_EMAIL')} (şifre .env dosyasındaki ADMIN_PASSWORD değeri)`);

mkdirSync(secretsDir, { recursive: true });
const privatePath = join(secretsDir, 'jwt-private.pem');
const publicPath = join(secretsDir, 'jwt-public.pem');
if (existsSync(privatePath) && existsSync(publicPath)) {
  console.log('JWT anahtar çifti zaten var, dokunulmadı.');
} else {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  writeFileSync(privatePath, privateKey);
  writeFileSync(publicPath, publicKey);
  console.log('JWT anahtar çifti secrets/ klasörüne yazıldı.');
}
