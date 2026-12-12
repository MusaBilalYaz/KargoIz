/** Ad karşılaştırması için: Türkçe küçük harfe çevirir, fazla boşlukları sadeleştirir ("İ"/"I" farkı korunur). */
export const normalizeName = (name: string): string => name.trim().replace(/\s+/g, ' ').toLocaleLowerCase('tr-TR');

export const namesMatch = (a: string, b: string): boolean => normalizeName(a) === normalizeName(b);
