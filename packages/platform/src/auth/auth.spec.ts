import { generateKeyPairSync } from 'node:crypto';
import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import jwt from 'jsonwebtoken';
import { AppError } from '../http/app-error';
import { AuthGuard, AuthUser, Public, Roles, TOKEN_ISSUER, verifyAccessToken } from './auth';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const other = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

function token(claims: Record<string, unknown>, options: jwt.SignOptions = {}, key = privateKey): string {
  return jwt.sign({ typ: 'access', email: 'ayse@example.com', ...claims }, key, {
    algorithm: 'RS256',
    issuer: TOKEN_ISSUER,
    expiresIn: '15m',
    ...options,
  });
}

class TestController {
  @Public()
  open() {}

  @Roles('customer')
  customerOnly() {}

  authenticated() {}
}

function context(handler: keyof TestController, authorization?: string) {
  const request: { headers: Record<string, string>; user?: AuthUser } = {
    headers: authorization ? { authorization } : {},
  };
  const ctx = {
    getHandler: () => TestController.prototype[handler],
    getClass: () => TestController,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  return { ctx, request };
}

const guard = new AuthGuard(new Reflector(), publicKey);

// Erişim belirtecinin doğrulanması: yanlış anahtar, yanlış tür ve geçersiz rol reddedilir.
describe('verifyAccessToken', () => {
  it('geçerli belirteçten kullanıcıyı çıkarır', () => {
    expect(verifyAccessToken(token({ sub: 'u1', role: 'courier' }), publicKey)).toEqual({
      id: 'u1',
      email: 'ayse@example.com',
      role: 'courier',
    });
  });

  it('başka anahtarla imzalanmış belirteci reddeder', () => {
    expect(() => verifyAccessToken(token({ sub: 'u1', role: 'admin' }, {}, other.privateKey), publicKey)).toThrow();
  });

  it('yenileme belirtecinin erişim belirteci olarak kullanılmasını reddeder', () => {
    expect(() => verifyAccessToken(token({ sub: 'u1', role: 'admin', typ: 'refresh' }), publicKey)).toThrow();
  });

  it('bilinmeyen rolü reddeder', () => {
    expect(() => verifyAccessToken(token({ sub: 'u1', role: 'root' }), publicKey)).toThrow();
  });
});

// Koruyucu: herkese açık uçlar anonim geçer, korumalı uçlar kimlik ve rol ister.
describe('AuthGuard', () => {
  it('herkese açık uç noktada belirteç istemez', () => {
    expect(guard.canActivate(context('open').ctx)).toBe(true);
  });

  it('belirteç yoksa 401 döner', () => {
    const run = () => guard.canActivate(context('authenticated').ctx);
    expect(run).toThrow(AppError);
    try {
      run();
    } catch (error) {
      expect((error as AppError).status).toBe(401);
    }
  });

  it('süresi dolmuş belirteçte 401 INVALID_TOKEN döner', () => {
    const expired = token({ sub: 'u1', role: 'customer' }, { expiresIn: -10 });
    try {
      guard.canActivate(context('authenticated', `Bearer ${expired}`).ctx);
      fail('hata bekleniyordu');
    } catch (error) {
      expect((error as AppError).code).toBe('INVALID_TOKEN');
    }
  });

  it('rol uymuyorsa 403 döner', () => {
    const courier = token({ sub: 'u2', role: 'courier' });
    try {
      guard.canActivate(context('customerOnly', `Bearer ${courier}`).ctx);
      fail('hata bekleniyordu');
    } catch (error) {
      expect((error as AppError).status).toBe(403);
    }
  });

  it('rol uyuyorsa kullanıcıyı isteğe ekler', () => {
    const { ctx, request } = context('customerOnly', `Bearer ${token({ sub: 'u3', role: 'customer' })}`);
    expect(guard.canActivate(ctx)).toBe(true);
    expect(request.user).toEqual({ id: 'u3', email: 'ayse@example.com', role: 'customer' });
  });
});
