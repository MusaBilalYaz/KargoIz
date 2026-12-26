/** Servislerin standart hata biçimi: { code, message, traceId, details } (rapor 4.4). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
    readonly traceId?: string,
  ) {
    super(message);
  }
}

type TokenProvider = {
  accessToken: () => string | null;
  /** 401 alındığında belirteci yenilemeyi dener; başarılıysa true döner. */
  refresh: () => Promise<boolean>;
};

let tokens: TokenProvider = { accessToken: () => null, refresh: async () => false };

/** WebSocket aboneliği gibi fetch dışı kanallar için güncel erişim belirteci. */
export const currentAccessToken = (): string | null => tokens.accessToken();

export function connectAuth(provider: TokenProvider): void {
  tokens = provider;
}

interface RequestOptions {
  body?: unknown;
  headers?: Record<string, string>;
  auth?: boolean;
}

async function send(method: string, path: string, options: RequestOptions): Promise<Response> {
  const token = options.auth === false ? null : tokens.accessToken();
  return fetch(`/api${path}`, {
    method,
    headers: {
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}

// Tüm API çağrıları buradan geçer. 401 gelirse yenileme belirteciyle bir kez daha denenir;
// ağ hataları kullanıcıya anlaşılır tek bir hata olarak döner.
export async function request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
  let response: Response;
  try {
    response = await send(method, path, options);
    if (response.status === 401 && options.auth !== false && (await tokens.refresh())) {
      response = await send(method, path, options);
    }
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Sunucuya ulaşılamadı. İnternet bağlantınızı kontrol edip tekrar deneyin.');
  }

  const text = await response.text();
  const data = text ? safeJson(text) : undefined;
  if (!response.ok) {
    const body = (data ?? {}) as { code?: string; message?: string; details?: Record<string, unknown>; traceId?: string };
    throw new ApiError(
      response.status,
      body.code ?? (response.status === 429 ? 'TOO_MANY_REQUESTS' : 'HTTP_ERROR'),
      body.message ?? defaultMessage(response.status),
      body.details,
      body.traceId,
    );
  }
  return data as T;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function defaultMessage(status: number): string {
  if (status === 401) return 'Oturumunuzun süresi doldu, lütfen tekrar giriş yapın.';
  if (status === 403) return 'Bu işlem için yetkiniz yok.';
  if (status === 429) return 'Çok fazla istek gönderildi. Bir dakika sonra tekrar deneyin.';
  if (status >= 500) return 'Sunucu şu an yanıt veremiyor. Biraz sonra tekrar deneyin.';
  return 'İstek tamamlanamadı.';
}

export const api = {
  get: <T>(path: string, options?: RequestOptions) => request<T>('GET', path, options),
  post: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('POST', path, { ...options, body }),
  put: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('PUT', path, { ...options, body }),
};
