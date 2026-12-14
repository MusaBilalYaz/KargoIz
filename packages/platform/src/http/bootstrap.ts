import { INestApplication, Provider, Type, ValidationPipe } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Logger } from 'nestjs-pino';
import { AuthGuard, loadPublicKey, PUBLIC_KEY } from '../auth/auth';
import { httpMetricsMiddleware, startMetricsServer } from '../observability/metrics';
import { ErrorFilter } from './error.filter';

export interface ServiceBootstrapOptions {
  serviceName: string;
  description: string;
  port?: number;
}

/** Ortak HTTP ayarlarını bir Nest uygulamasına uygular (testlerde de kullanılır). */
export function configureApp(app: INestApplication, options: ServiceBootstrapOptions): void {
  // Dış yollar Gateway'deki yollarla aynıdır (/api/...); sağlık uç noktaları önek almaz.
  app.setGlobalPrefix('api', { exclude: ['health/live', 'health/ready'] });
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );
  app.use(httpMetricsMiddleware());
  app.useGlobalFilters(new ErrorFilter());
  app.enableShutdownHooks();

  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle(`${options.serviceName}-service`)
      .setDescription(options.description)
      .setVersion('1.0')
      .addBearerAuth()
      .build(),
  );
  // Gateway üzerinden /docs/<servis> adresinde yayınlanır (NFR-15)
  SwaggerModule.setup(`docs/${options.serviceName}`, app, document);
}

/**
 * Tüm NestJS servislerinin ortak açılışı: JSON logger, /api öneki, doğrulama,
 * standart hata biçimi, Swagger (/docs) ve düzgün kapanma.
 */
export async function bootstrapService(appModule: Type<unknown>, options: ServiceBootstrapOptions): Promise<void> {
  startMetricsServer(options.serviceName);
  const app = await NestFactory.create(appModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  configureApp(app, options);
  await app.listen(options.port ?? Number(process.env.PORT ?? 3000));
}

/** Uygulama genelinde JWT ve rol denetimini etkinleştiren sağlayıcılar. */
export function authProviders(publicKey: () => string = loadPublicKey): Provider[] {
  return [
    { provide: PUBLIC_KEY, useFactory: publicKey },
    { provide: APP_GUARD, useClass: AuthGuard },
  ];
}
