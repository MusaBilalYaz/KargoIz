import { Controller, Get, HttpCode, Inject, Module, Optional, Res } from '@nestjs/common';
import type { DynamicModule, Provider } from '@nestjs/common';
import { Public } from '../auth/auth';
import { withTimeout } from '../resilience/timeout';

/** Bir bağımlılığın (veritabanı, Kafka, Redis) hazır olup olmadığını denetleyen fonksiyon. */
export interface HealthCheck {
  name: string;
  check: () => Promise<void>;
}

export const HEALTH_CHECKS = Symbol('HEALTH_CHECKS');

export interface ReadinessResult {
  status: 'ok' | 'error';
  checks: Record<string, 'up' | string>;
}

// Kontroller paralel çalışır ve her biri zaman aşımına bağlıdır; takılan bir bağımlılık
// hazırlık yanıtını sonsuza kadar bekletmez.
export async function runHealthChecks(checks: HealthCheck[], timeoutMs = 2000): Promise<ReadinessResult> {
  const entries = await Promise.all(
    checks.map(async ({ name, check }) => {
      try {
        await withTimeout(() => check(), timeoutMs);
        return [name, 'up'] as const;
      } catch (error) {
        return [name, error instanceof Error ? error.message : String(error)] as const;
      }
    }),
  );
  const result = Object.fromEntries(entries);
  const status = entries.every(([, value]) => value === 'up') ? 'ok' : 'error';
  return { status, checks: result };
}

interface ResponseLike {
  status(code: number): void;
}

/**
 * /health/live: süreç ayakta mı (Docker yeniden başlatma kararı için).
 * /health/ready: bağımlılıklar hazır mı (Compose başlatma sırası ve Gateway için) (NFR-14).
 */
@Controller('health')
export class HealthController {
  constructor(@Optional() @Inject(HEALTH_CHECKS) private readonly checks: HealthCheck[] = []) {}

  @Public()
  @Get('live')
  @HttpCode(200)
  live() {
    return { status: 'ok' };
  }

  @Public()
  @Get('ready')
  async ready(@Res({ passthrough: true }) response: ResponseLike): Promise<ReadinessResult> {
    const result = await runHealthChecks(this.checks ?? []);
    response.status(result.status === 'ok' ? 200 : 503);
    return result;
  }
}

@Module({})
export class HealthModule {
  /**
   * checksProvider HEALTH_CHECKS belirtecini sağlayan bir sağlayıcı olmalıdır;
   * denetimlerin ihtiyaç duyduğu bağımlılıkların modülleri imports ile verilir.
   */
  static register(checksProvider: Provider, imports: DynamicModule['imports'] = []): DynamicModule {
    return {
      module: HealthModule,
      imports,
      controllers: [HealthController],
      providers: [checksProvider],
    };
  }
}
