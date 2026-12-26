/** Kullanıcıya gösterilen sabit metinler ve kural sabitleri (rapor 2.2 ve 3.3). */
export const FAILURE_REASONS = ['RECIPIENT_ABSENT', 'ADDRESS_NOT_FOUND', 'REFUSED'] as const;
export type FailureReason = (typeof FAILURE_REASONS)[number];

export const FAILURE_REASON_LABELS: Record<FailureReason, string> = {
  RECIPIENT_ABSENT: 'Alıcı adreste bulunamadı',
  ADDRESS_NOT_FOUND: 'Adres bulunamadı',
  REFUSED: 'Alıcı paketi kabul etmedi',
};

export const RELATIONSHIPS = ['SELF', 'FAMILY_MEMBER', 'NEIGHBOR', 'SITE_STAFF'] as const;
export type Relationship = (typeof RELATIONSHIPS)[number];

export const RELATIONSHIP_LABELS: Record<Relationship, string> = {
  SELF: 'Alıcının kendisi',
  FAMILY_MEMBER: 'Aile üyesi',
  NEIGHBOR: 'Komşu',
  SITE_STAFF: 'Site görevlisi',
};

export type ReturnReason = 'RECIPIENT_REFUSED' | 'MAX_ATTEMPTS_REACHED' | 'HOLD_EXPIRED';

export const RETURN_REASON_LABELS: Record<ReturnReason, string> = {
  RECIPIENT_REFUSED: 'Alıcı paketi reddetti',
  MAX_ATTEMPTS_REACHED: 'Teslimat deneme hakkı doldu',
  HOLD_EXPIRED: 'Şubede bekleme süresi doldu',
};
