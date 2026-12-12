/**
 * Sunucudaki doğrulama (class-validator isEmail) ile aynı kuralı uygular; böylece form "geçerli" dediğini
 * sunucu sonradan reddetmez: yerel kısım, alan adı etiketleri ve en az 2 harfli bir uzantı (x@as.a geçersizdir).
 */
const EMAIL = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/;

export function isValidEmail(value: string): boolean {
  const email = value.trim();
  return email.length <= 254 && !email.includes('..') && !email.startsWith('.') && !email.split('@')[0]?.endsWith('.') && EMAIL.test(email);
}

export const EMAIL_ERROR = 'Geçerli bir e-posta adresi yaz, örneğin ad@ornek.com.';
