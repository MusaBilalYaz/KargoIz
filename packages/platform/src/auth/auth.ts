import { readFileSync } from 'node:fs';
import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  Inject,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import jwt from 'jsonwebtoken';
import { AppError } from '../http/app-error';

export const ROLES = ['customer', 'staff', 'courier', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export interface AuthUser {
  id: string;
  email: string;
  role: Role;
}

export const TOKEN_ISSUER = 'kargo-identity';

/**
 * Erişim belirtecini açık anahtarla doğrular (RS256). Gateway de aynı doğrulamayı yapar;
 * servisin tekrar doğrulaması derinlemesine savunmadır (rapor 5.5).
 */
export function verifyAccessToken(token: string, publicKey: string): AuthUser {
  const claims = jwt.verify(token, publicKey, {
    algorithms: ['RS256'],
    issuer: TOKEN_ISSUER,
  }) as jwt.JwtPayload;
  const role = claims.role as Role;
  if (typeof claims.sub !== 'string' || !ROLES.includes(role) || claims.typ !== 'access') {
    throw new jwt.JsonWebTokenError('Belirteç içeriği geçersiz');
  }
  return { id: claims.sub, email: String(claims.email ?? ''), role };
}

/** Açık anahtarı ortam değişkeninden veya Docker secret dosyasından okur. */
export function loadPublicKey(): string {
  if (process.env.JWT_PUBLIC_KEY) return process.env.JWT_PUBLIC_KEY.replace(/\\n/g, '\n');
  const path = process.env.JWT_PUBLIC_KEY_FILE ?? '/run/secrets/jwt_public_key';
  return readFileSync(path, 'utf8');
}

const IS_PUBLIC = 'kargo:isPublic';
const REQUIRED_ROLES = 'kargo:roles';

/** Kimlik doğrulaması gerektirmeyen uç noktalar (kayıt, giriş, ücret hesaplama, takip sorgusu). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Uç noktayı yalnızca belirtilen rollere açar. */
export const Roles = (...roles: Role[]) => SetMetadata(REQUIRED_ROLES, roles);

interface RequestWithUser {
  headers: Record<string, string | string[] | undefined>;
  user?: AuthUser;
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthUser | undefined =>
    context.switchToHttp().getRequest<RequestWithUser>().user,
);

export const PUBLIC_KEY = Symbol('JWT_PUBLIC_KEY');

function extractBearer(request: RequestWithUser): string | undefined {
  const header = request.headers['authorization'];
  const value = Array.isArray(header) ? header[0] : header;
  if (!value?.startsWith('Bearer ')) return undefined;
  return value.slice('Bearer '.length).trim() || undefined;
}

/**
 * Uygulama genelinde kullanılan kimlik ve rol denetimi.
 * @Public() uç noktalarında belirteç zorunlu değildir; varsa yine de okunur.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(PUBLIC_KEY) private readonly publicKey: string,
  ) {}

  // Herkese açık uçlarda belirteç yoksa ya da geçersizse istek anonim sürer (takip sorgusu gibi).
  // Korumalı uçlarda önce kimlik, sonra rol denetlenir.
  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets) ?? false;
    const roles = this.reflector.getAllAndOverride<Role[]>(REQUIRED_ROLES, targets) ?? [];
    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const token = extractBearer(request);

    if (!token) {
      if (isPublic) return true;
      throw AppError.unauthorized();
    }

    try {
      request.user = verifyAccessToken(token, this.publicKey);
    } catch {
      if (isPublic) return true;
      throw AppError.unauthorized('INVALID_TOKEN', 'Belirteç geçersiz veya süresi dolmuş');
    }

    if (!isPublic && roles.length > 0 && !roles.includes(request.user.role)) {
      throw AppError.forbidden();
    }
    return true;
  }
}
