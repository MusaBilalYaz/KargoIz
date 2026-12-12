/**
 * Sunucudaki (class-validator) doğrulama iletileri İngilizce gelir ("password must be longer than...").
 * Bu modül onları alan adıyla birlikte kullanıcının diline çevirir; tanınmayan ileti olduğu gibi gösterilir.
 */
const FIELD_LABELS: Record<string, string> = {
  email: 'E-posta adresi',
  password: 'Şifre',
  fullName: 'Ad soyad',
  phone: 'Telefon numarası',
  name: 'Ad soyad',
  district: 'İlçe',
  addressLine: 'Açık adres',
  city: 'İl',
  weightKg: 'Ağırlık',
  lengthCm: 'En',
  widthCm: 'Boy',
  heightCm: 'Yükseklik',
  cardNumber: 'Kart numarası',
  cardHolder: 'Kart üzerindeki ad',
  expiryMonth: 'Son kullanma ayı',
  expiryYear: 'Son kullanma yılı',
  cvc: 'Güvenlik kodu',
  code: 'Doğrulama kodu',
  originCity: 'Çıkış ili',
  destinationCity: 'Varış ili',
};

const RULES: [RegExp, (label: string, match: RegExpMatchArray) => string][] = [
  [/must be longer than or equal to (\d+) characters/, (l, m) => `${l} en az ${m[1]} karakter olmalıdır.`],
  [/must be shorter than or equal to (\d+) characters/, (l, m) => `${l} en fazla ${m[1]} karakter olabilir.`],
  [/must be an email/, (l) => `${l} geçerli biçimde olmalıdır, örneğin ad@ornek.com.`],
  [/should not be empty/, (l) => `${l} boş bırakılamaz.`],
  [/must be a string/, (l) => `${l} metin olmalıdır.`],
  [/must be an integer number|must be a number/, (l) => `${l} sayı olmalıdır.`],
  [/must not be less than (\S+)/, (l, m) => `${l} en az ${m[1]} olmalıdır.`],
  [/must not be greater than (\S+)/, (l, m) => `${l} en fazla ${m[1]} olabilir.`],
  [/must be a UUID/, (l) => `${l} geçerli bir kimlik olmalıdır.`],
  [/must be one of the following values/, (l) => `${l} için geçersiz bir seçim yapıldı.`],
  [/must match .* regular expression/, (l) => `${l} geçerli biçimde değil.`],
];

export function translateValidation(message: string): string {
  const unknown = message.match(/^property (\w+) should not exist$/);
  if (unknown) return `Beklenmeyen bir alan gönderildi (${unknown[1]}).`;

  const field = message.split(' ')[0] ?? '';
  const label = FIELD_LABELS[field.split('.').pop() ?? ''];
  if (!label) return message;
  for (const [pattern, build] of RULES) {
    const match = message.match(pattern);
    if (match) return build(label, match);
  }
  return message;
}
