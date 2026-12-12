import { createPublicKey, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { AppError, TOKEN_ISSUER } from '@kargo/platform';
import jwt from 'jsonwebtoken';
import { IDENTITY_CONFIG, IdentityConfig } from '../config';
import type { User } from '../users/user.entity';

export interface IssuedRefreshToken {
  token: string;
  tokenId: string;
  expiresAt: Date;
}

/**
 * JWT üretimi (rapor 7.6). Belirteçler özel anahtarla RS256 algoritmasıyla imzalanır;
 * Gateway ve diğer servisler yalnızca açık anahtarı bilir, belirteç üretemez.
 * typ alanı, yenileme belirtecinin erişim belirteci yerine kullanılmasını engeller.
 */
@Injectable()
export class TokenService {
  private readonly publicKey: string;

  constructor(@Inject(IDENTITY_CONFIG) private readonly config: IdentityConfig) {
    this.publicKey = createPublicKey(config.privateKey).export({ type: 'spki', format: 'pem' }).toString();
  }

  get accessTokenTtlSeconds(): number {
    return this.config.accessTokenTtlSeconds;
  }

  signAccessToken(user: Pick<User, 'id' | 'email' | 'role'>): string {
    return jwt.sign({ typ: 'access', email: user.email, role: user.role }, this.config.privateKey, {
      algorithm: 'RS256',
      issuer: TOKEN_ISSUER,
      subject: user.id,
      expiresIn: this.config.accessTokenTtlSeconds,
    });
  }

  signRefreshToken(userId: string): IssuedRefreshToken {
    const tokenId = randomUUID();
    const ttlSeconds = this.config.refreshTokenTtlDays * 24 * 60 * 60;
    const token = jwt.sign({ typ: 'refresh' }, this.config.privateKey, {
      algorithm: 'RS256',
      issuer: TOKEN_ISSUER,
      subject: userId,
      jwtid: tokenId,
      expiresIn: ttlSeconds,
    });
    return { token, tokenId, expiresAt: new Date(Date.now() + ttlSeconds * 1000) };
  }

  verifyRefreshToken(token: string): { userId: string; tokenId: string } {
    try {
      const claims = jwt.verify(token, this.publicKey, {
        algorithms: ['RS256'],
        issuer: TOKEN_ISSUER,
      }) as jwt.JwtPayload;
      if (claims.typ !== 'refresh' || !claims.sub || !claims.jti) throw new Error('yanlış belirteç türü');
      return { userId: claims.sub, tokenId: claims.jti };
    } catch {
      throw AppError.unauthorized('INVALID_REFRESH_TOKEN', 'Yenileme belirteci geçersiz veya süresi dolmuş');
    }
  }
}
