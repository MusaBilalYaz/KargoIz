import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { appendToOutbox, AppError, createEvent, EVENTS } from '@kargo/platform';
import type { Role } from '@kargo/platform';
import bcrypt from 'bcryptjs';
import { DataSource, EntityManager } from 'typeorm';
import { RefreshToken } from '../users/refresh-token.entity';
import { PublicUser, toPublicUser, User } from '../users/user.entity';
import type { CreateUserDto, LoginDto, RegisterDto } from './dto';
import { TokenService } from './token.service';

const BCRYPT_COST = 10;

export interface AuthResult {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  user: PublicUser;
}

/** UserRegistered olayının içeriği (Bildirim servisi hoş geldin e-postası için kullanır). */
export interface UserRegisteredPayload {
  userId: string;
  email: string;
  fullName: string;
  role: Role;
}

@Injectable()
export class AuthService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly tokens: TokenService,
  ) {}

  /** Müşteri kaydı (FR-01). Kayıt ve olay aynı veritabanı işleminde yazılır. */
  async register(dto: RegisterDto): Promise<AuthResult> {
    const user = await this.createUserRecord({ ...dto, role: 'customer' });
    return this.issueTokens(user);
  }

  /** Yöneticinin personel, kurye veya yönetici hesabı açması (FR-03). */
  async createUser(dto: CreateUserDto): Promise<PublicUser> {
    return toPublicUser(await this.createUserRecord(dto));
  }

  async login(dto: LoginDto): Promise<AuthResult> {
    const user = await this.dataSource.getRepository(User).findOneBy({ email: dto.email });
    // Kullanıcı yoksa da aynı yanıt verilir; e-postanın kayıtlı olup olmadığı sızdırılmaz.
    const valid = user ? await bcrypt.compare(dto.password, user.passwordHash) : false;
    if (!user || !valid) {
      throw AppError.unauthorized('INVALID_CREDENTIALS', 'E-posta veya şifre hatalı');
    }
    return this.issueTokens(user);
  }

  /**
   * Belirteç yenileme (NFR-08): eski yenileme belirteci iptal edilir, aynı aileden yenisi verilir.
   * İptal edilmiş bir belirteç tekrar gelirse çalınmış olabileceği varsayılır ve tüm aile iptal edilir.
   */
  async refresh(refreshToken: string): Promise<AuthResult> {
    const { userId, tokenId } = this.tokens.verifyRefreshToken(refreshToken);
    type RefreshOutcome = { reusedFamilyId: string } | { result: AuthResult };
    const outcome = await this.dataSource.transaction(async (manager): Promise<RefreshOutcome> => {
      const repository = manager.getRepository(RefreshToken);
      const stored = await repository.findOneBy({ id: tokenId, userId });
      if (!stored) throw AppError.unauthorized('INVALID_REFRESH_TOKEN', 'Yenileme belirteci tanınmıyor');
      if (stored.expiresAt.getTime() <= Date.now()) {
        throw AppError.unauthorized('INVALID_REFRESH_TOKEN', 'Yenileme belirtecinin süresi dolmuş');
      }

      // Koşullu güncelleme: iki eşzamanlı istekten yalnızca biri belirteci tüketebilir.
      const consumed = await repository
        .createQueryBuilder()
        .update()
        .set({ revokedAt: () => 'now()' })
        .where('id = :id AND revoked_at IS NULL', { id: tokenId })
        .execute();
      if (!consumed.affected) return { reusedFamilyId: stored.familyId };

      const user = await manager.getRepository(User).findOneByOrFail({ id: userId });
      return { result: await this.issueTokens(user, stored.familyId, manager) };
    });

    if ('reusedFamilyId' in outcome) {
      // İptal, hatayla geri alınmasın diye işlemin dışında ayrıca yazılır.
      await this.revokeFamily(this.dataSource.manager, outcome.reusedFamilyId);
      throw AppError.unauthorized('REFRESH_TOKEN_REUSED', 'Yenileme belirteci daha önce kullanılmış; oturum kapatıldı');
    }
    return outcome.result;
  }

  /** Çıkış: oturuma ait tüm yenileme belirteçleri iptal edilir. */
  async logout(refreshToken: string, currentUserId: string): Promise<void> {
    const { userId, tokenId } = this.tokens.verifyRefreshToken(refreshToken);
    if (userId !== currentUserId) throw AppError.forbidden();
    const stored = await this.dataSource.getRepository(RefreshToken).findOneBy({ id: tokenId });
    if (stored) await this.revokeFamily(this.dataSource.manager, stored.familyId);
  }

  async getUser(id: string): Promise<PublicUser> {
    const user = await this.dataSource.getRepository(User).findOneBy({ id });
    if (!user) throw AppError.notFound('USER_NOT_FOUND', 'Kullanıcı bulunamadı');
    return toPublicUser(user);
  }

  /** İlk yönetici hesabını oluşturur; varsa dokunmaz. */
  async ensureAdmin(email: string, password: string): Promise<boolean> {
    const normalized = email.trim().toLowerCase();
    const exists = await this.dataSource.getRepository(User).existsBy({ email: normalized });
    if (exists) return false;
    await this.createUserRecord({ email: normalized, password, fullName: 'Sistem Yöneticisi', role: 'admin' });
    return true;
  }

  // Parola özeti işlemin dışında hesaplanır; bcrypt yavaş olduğu için veritabanı işlemi gereksiz uzamasın.
  private async createUserRecord(input: RegisterDto & { role: Role }): Promise<User> {
    const passwordHash = await bcrypt.hash(input.password, BCRYPT_COST);
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(User);
      if (await repository.existsBy({ email: input.email })) {
        throw AppError.conflict('EMAIL_TAKEN', 'Bu e-posta adresiyle kayıtlı bir kullanıcı var');
      }
      const user = repository.create({
        id: randomUUID(),
        email: input.email,
        passwordHash,
        fullName: input.fullName,
        phone: input.phone ?? null,
        role: input.role,
      });
      try {
        await repository.insert(user);
      } catch (error) {
        // Aynı e-postayla eşzamanlı iki kayıt gelirse varlık kontrolünü ikisi de geçer; benzersiz dizin
        // ikincisini reddeder. Bunu 500 yerine 409 olarak döndürürüz.
        if ((error as { code?: string })?.code === '23505') {
          throw AppError.conflict('EMAIL_TAKEN', 'Bu e-posta adresiyle kayıtlı bir kullanıcı var');
        }
        throw error;
      }
      const payload: UserRegisteredPayload = {
        userId: user.id,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
      };
      await appendToOutbox(manager, [createEvent(EVENTS.UserRegistered, user.id, payload)]);
      return user;
    });
  }

  private async issueTokens(
    user: User,
    familyId: string = randomUUID(),
    manager: EntityManager = this.dataSource.manager,
  ): Promise<AuthResult> {
    const refresh = this.tokens.signRefreshToken(user.id);
    await manager.getRepository(RefreshToken).insert({
      id: refresh.tokenId,
      userId: user.id,
      familyId,
      expiresAt: refresh.expiresAt,
      revokedAt: null,
    });
    return {
      accessToken: this.tokens.signAccessToken(user),
      refreshToken: refresh.token,
      tokenType: 'Bearer',
      expiresIn: this.tokens.accessTokenTtlSeconds,
      user: toPublicUser(user),
    };
  }

  private async revokeFamily(manager: EntityManager, familyId: string): Promise<void> {
    await manager
      .getRepository(RefreshToken)
      .createQueryBuilder()
      .update()
      .set({ revokedAt: () => 'now()' })
      .where('family_id = :familyId AND revoked_at IS NULL', { familyId })
      .execute();
  }
}
