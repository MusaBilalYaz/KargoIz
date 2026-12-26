import { Inject, Injectable } from '@nestjs/common';
import { withTimeout } from '@kargo/platform';
import { BILLING_CONFIG, BillingConfig } from '../config';

export interface CardDetails {
  cardNumber: string;
  expiryMonth: number;
  expiryYear: number;
  cvc: string;
  cardHolder: string;
}

/** 3D Secure başlatıldı: kod kart sahibine SMS ile gider (simülasyonda yanıtta döner). */
export interface Authentication {
  authenticationId: string;
  code: string;
  expiresAt: string;
}

/** Sağlayıcı 3D Secure adımını reddetti (kart geçersiz, kod hatalı, süre doldu, kilitlendi). */
export class AuthenticationRejectedError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly attemptsLeft?: number,
  ) {
    super(message);
    this.name = 'AuthenticationRejectedError';
  }
}

export type ChargeResult =
  | { status: 'approved'; chargeId: string }
  | { status: 'declined'; code: string; message: string };

/** Sağlayıcıya ulaşılamadı veya zamanında yanıt vermedi: sonuç bilinmiyor. */
export class ProviderUnavailableError extends Error {
  constructor(cause: unknown) {
    super(`Ödeme sağlayıcısına ulaşılamadı: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = 'ProviderUnavailableError';
  }
}

export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');

export interface PaymentProvider {
  /** Kartı biçimsel olarak doğrular ve 3D Secure kodunu üretir; geçersizse AuthenticationRejectedError. */
  startAuthentication(card: CardDetails): Promise<Authentication>;
  /** Girilen kodu doğrular; hatalıysa AuthenticationRejectedError. */
  verifyAuthentication(authenticationId: string, code: string): Promise<void>;
  charge(idempotencyKey: string, amountKurus: number, card: CardDetails, authenticationId: string): Promise<ChargeResult>;
  /** Daha önce gönderilmiş bir tahsilatın sonucunu sorgular; sağlayıcıya hiç ulaşmadıysa null. */
  findCharge(idempotencyKey: string): Promise<ChargeResult | null>;
  refund(chargeId: string, amountKurus: number, idempotencyKey: string): Promise<{ refundId: string }>;
}

/** Simüle ödeme sağlayıcısının HTTP istemcisi (rapor 5.3: dış sistem çağrısı). */
@Injectable()
export class HttpPaymentProvider implements PaymentProvider {
  constructor(@Inject(BILLING_CONFIG) private readonly config: BillingConfig) {}

  async startAuthentication(card: CardDetails): Promise<Authentication> {
    const response = await this.request('POST', '/3ds', { card });
    if (response.status !== 200) throw this.rejection(response.body);
    return response.body as Authentication;
  }

  async verifyAuthentication(authenticationId: string, code: string): Promise<void> {
    const response = await this.request('POST', `/3ds/${encodeURIComponent(authenticationId)}/verify`, { code });
    if (response.status !== 200) throw this.rejection(response.body, response.status);
  }

  async charge(idempotencyKey: string, amountKurus: number, card: CardDetails, authenticationId: string): Promise<ChargeResult> {
    const response = await this.request('POST', '/charges', { idempotencyKey, amountKurus, card, authenticationId });
    if (response.status === 422) throw this.rejection(response.body, 422);
    return response.body as ChargeResult;
  }

  private rejection(body: unknown, status = 422): AuthenticationRejectedError {
    const { code, message, attemptsLeft } = body as { code?: string; message?: string; attemptsLeft?: number };
    return new AuthenticationRejectedError(status, code ?? 'THREEDS_REJECTED', message ?? 'Doğrulama reddedildi', attemptsLeft);
  }

  async findCharge(idempotencyKey: string): Promise<ChargeResult | null> {
    const response = await this.request('GET', `/charges/${encodeURIComponent(idempotencyKey)}`);
    return response.status === 404 ? null : (response.body as ChargeResult);
  }

  async refund(chargeId: string, amountKurus: number, idempotencyKey: string): Promise<{ refundId: string }> {
    const response = await this.request('POST', '/refunds', { chargeId, amountKurus, idempotencyKey });
    if (response.status !== 200) throw new Error(`İade reddedildi: ${JSON.stringify(response.body)}`);
    return response.body as { refundId: string };
  }

  private async request(method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown }> {
    try {
      return await withTimeout(async (signal) => {
        const response = await fetch(`${this.config.providerUrl}${path}`, {
          method,
          signal,
          headers: body ? { 'Content-Type': 'application/json' } : undefined,
          body: body ? JSON.stringify(body) : undefined,
        });
        if (response.status >= 500) throw new Error(`HTTP ${response.status}`);
        return { status: response.status, body: await response.json() };
      }, this.config.providerTimeoutMs);
    } catch (error) {
      throw new ProviderUnavailableError(error);
    }
  }
}
