import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

/**
 * Yenileme belirteci kaydı. Belirtecin kendisi saklanmaz; JWT içindeki jti bu kaydın
 * kimliğidir. Her yenilemede eski kayıt iptal edilir ve aynı aileden yenisi açılır
 * (rotasyon). İptal edilmiş bir belirteç tekrar kullanılırsa belirteç çalınmış sayılır
 * ve ailenin tamamı iptal edilir (yeniden kullanım tespiti).
 */
@Entity({ name: 'refresh_tokens' })
export class RefreshToken {
  @PrimaryColumn('uuid')
  id: string;

  @Index()
  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  /** Aynı girişten türeyen belirteç zinciri. */
  @Index()
  @Column({ name: 'family_id', type: 'uuid' })
  familyId: string;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt: Date;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
