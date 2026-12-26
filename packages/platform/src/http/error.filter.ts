import { randomUUID } from 'node:crypto';
import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { AppError } from './app-error';

interface HttpRequestLike {
  headers: Record<string, string | string[] | undefined>;
  id?: string | number;
}

interface HttpResponseLike {
  status(code: number): { json(body: unknown): void };
}

export interface ErrorBody {
  code: string;
  message: string;
  traceId: string;
  details?: Record<string, unknown>;
}

const STATUS_CODES: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  422: 'VALIDATION_FAILED',
  429: 'TOO_MANY_REQUESTS',
};

/** W3C traceparent başlığından iz kimliğini, yoksa istek kimliğini döner. */
export function resolveTraceId(request: HttpRequestLike): string {
  const traceparent = request.headers['traceparent'];
  const value = Array.isArray(traceparent) ? traceparent[0] : traceparent;
  const traceId = value?.split('-')[1];
  if (traceId && /^[0-9a-f]{32}$/.test(traceId)) return traceId;
  const requestId = request.headers['x-request-id'];
  return (Array.isArray(requestId) ? requestId[0] : requestId) ?? String(request.id ?? randomUUID());
}

export function toErrorBody(exception: unknown, traceId: string): { status: number; body: ErrorBody } {
  if (exception instanceof AppError) {
    return {
      status: exception.status,
      body: { code: exception.code, message: exception.message, traceId, details: exception.details },
    };
  }
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const response = exception.getResponse();
    const raw = typeof response === 'object' && response !== null ? (response as Record<string, unknown>) : {};
    // class-validator hataları message alanında dizi olarak gelir
    const validationErrors = Array.isArray(raw.message) ? (raw.message as string[]) : undefined;
    const code = validationErrors ? 'VALIDATION_FAILED' : (STATUS_CODES[status] ?? 'HTTP_ERROR');
    const message = validationErrors ? 'İstek doğrulanamadı' : exception.message;
    return {
      status,
      body: { code, message, traceId, ...(validationErrors ? { details: { errors: validationErrors } } : {}) },
    };
  }
  return {
    status: 500,
    body: { code: 'INTERNAL_ERROR', message: 'Beklenmeyen bir hata oluştu', traceId },
  };
}

/** Tüm servislerde aynı hata yanıt biçimini üretir (rapor 4.4). */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('ErrorFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    if (host.getType() !== 'http') throw exception;
    const http = host.switchToHttp();
    const request = http.getRequest<HttpRequestLike>();
    const response = http.getResponse<HttpResponseLike>();
    const { status, body } = toErrorBody(exception, resolveTraceId(request));
    if (status >= 500) {
      this.logger.error({ err: exception, traceId: body.traceId }, 'İstek işlenirken hata oluştu');
    }
    response.status(status).json(body);
  }
}
