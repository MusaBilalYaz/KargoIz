import type { Role } from './types';

/** Girişten sonra her rolün ilk gideceği sayfa. */
export const HOME_BY_ROLE: Record<Role, string> = {
  customer: '/gonderiler',
  staff: '/sube',
  courier: '/kurye',
  admin: '/yonetim',
};

export const ROLE_LABELS: Record<Role, string> = {
  customer: 'Müşteri',
  staff: 'Şube personeli',
  courier: 'Kurye',
  admin: 'Yönetici',
};

export const FAILURE_REASON_OPTIONS = [
  { value: 'RECIPIENT_ABSENT', label: 'Alıcı adreste bulunamadı' },
  { value: 'ADDRESS_NOT_FOUND', label: 'Adres bulunamadı' },
  { value: 'REFUSED', label: 'Alıcı paketi teslim almayı reddetti' },
] as const;

export const RELATIONSHIP_OPTIONS = [
  { value: 'SELF', label: 'Alıcının kendisi' },
  { value: 'FAMILY_MEMBER', label: 'Aile bireyi' },
  { value: 'NEIGHBOR', label: 'Komşu' },
  { value: 'SITE_STAFF', label: 'Site veya bina görevlisi' },
] as const;
