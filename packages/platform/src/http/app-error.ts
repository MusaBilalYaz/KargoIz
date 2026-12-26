/**
 * Servislerin iş kuralı hatalarını ifade etmek için fırlattığı hata türü.
 * ErrorFilter bunu rapordaki standart biçime çevirir: { code, message, traceId }.
 */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
  }

  static badRequest(code: string, message: string, details?: Record<string, unknown>): AppError {
    return new AppError(400, code, message, details);
  }

  static unauthorized(code = 'UNAUTHENTICATED', message = 'Kimlik doğrulaması gerekli'): AppError {
    return new AppError(401, code, message);
  }

  static paymentRequired(code: string, message: string, details?: Record<string, unknown>): AppError {
    return new AppError(402, code, message, details);
  }

  static forbidden(code = 'FORBIDDEN', message = 'Bu işlem için yetkiniz yok'): AppError {
    return new AppError(403, code, message);
  }

  static notFound(code: string, message: string): AppError {
    return new AppError(404, code, message);
  }

  /** Durum makinesine aykırı istekler ve çakışmalar (rapor 4.4). */
  static conflict(code: string, message: string, details?: Record<string, unknown>): AppError {
    return new AppError(409, code, message, details);
  }

  static unavailable(code: string, message: string): AppError {
    return new AppError(503, code, message);
  }
}
