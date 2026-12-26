import { BadRequestException, NotFoundException } from '@nestjs/common';
import { runHealthChecks } from '../health/health';
import { AppError } from './app-error';
import { resolveTraceId, toErrorBody } from './error.filter';

// Tüm servislerin döndüğü hata gövdesi aynı olmalı (code, message, traceId); iç hata ayrıntısı sızmamalı.
describe('standart hata biçimi', () => {
  it('iş kuralı hatasını kod ve ayrıntıyla döner', () => {
    const error = AppError.conflict('INVALID_STATE_TRANSITION', 'Teslim edilen gönderi transfere alınamaz', {
      from: 'DELIVERED',
      to: 'IN_TRANSIT',
    });
    expect(toErrorBody(error, 't1')).toEqual({
      status: 409,
      body: {
        code: 'INVALID_STATE_TRANSITION',
        message: 'Teslim edilen gönderi transfere alınamaz',
        traceId: 't1',
        details: { from: 'DELIVERED', to: 'IN_TRANSIT' },
      },
    });
  });

  it('doğrulama hatalarını VALIDATION_FAILED olarak toplar', () => {
    const { status, body } = toErrorBody(new BadRequestException(['weightKg must be positive']), 't2');
    expect(status).toBe(400);
    expect(body.code).toBe('VALIDATION_FAILED');
    expect(body.details).toEqual({ errors: ['weightKg must be positive'] });
  });

  it('Nest HTTP hatalarını durum koduna göre adlandırır', () => {
    expect(toErrorBody(new NotFoundException(), 't3').body.code).toBe('NOT_FOUND');
  });

  it('beklenmeyen hatanın ayrıntısını dışarı sızdırmaz', () => {
    const { status, body } = toErrorBody(new Error('veritabanı şifresi yanlış'), 't4');
    expect(status).toBe(500);
    expect(body.message).not.toContain('şifre');
  });

  it('iz kimliğini traceparent başlığından okur', () => {
    const traceId = resolveTraceId({
      headers: { traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01' },
    });
    expect(traceId).toBe('0af7651916cd43dd8448eb211c80319c');
  });

  it('traceparent yoksa istek kimliğini kullanır', () => {
    expect(resolveTraceId({ headers: { 'x-request-id': 'req-7' } })).toBe('req-7');
  });
});

// /health/ready yanıtı: bağımlılıklardan biri düşerse servis hazır sayılmaz.
describe('hazır olma denetimi', () => {
  it('tüm bağımlılıklar hazırsa ok döner', async () => {
    const result = await runHealthChecks([{ name: 'postgres', check: async () => {} }]);
    expect(result).toEqual({ status: 'ok', checks: { postgres: 'up' } });
  });

  it('bir bağımlılık yanıt vermezse error döner', async () => {
    const result = await runHealthChecks(
      [
        { name: 'postgres', check: async () => {} },
        { name: 'kafka', check: () => new Promise(() => {}) },
      ],
      20,
    );
    expect(result.status).toBe('error');
    expect(result.checks.postgres).toBe('up');
    expect(result.checks.kafka).toContain('20 ms');
  });
});
