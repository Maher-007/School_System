import 'reflect-metadata';

import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { ProblemExceptionFilter } from './common/filters/problem-exception.filter';
import type { Env } from './config/env';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, {
    // Webhook signatures are computed over the exact bytes received, so the
    // raw body must survive parsing (API §4.6). Paystack's HMAC-SHA512 check
    // is worthless against a re-serialised object.
    rawBody: true,
    bufferLogs: true,
  });

  app.useLogger(app.get(Logger));

  const config = app.get(ConfigService<Env, true>);
  const nodeEnv = config.get('NODE_ENV', { infer: true });
  const port = config.get('PORT', { infer: true });

  app.use(helmet());

  // The refresh token travels as an HttpOnly cookie scoped to /api/v1/auth,
  // so it is never attached to ordinary API calls (API §4.1.1).
  app.use(cookieParser());

  app.enableCors({
    origin: config.get('CORS_ORIGINS', { infer: true }),
    credentials: true, // the refresh token travels as an HttpOnly cookie
  });

  // Health endpoints stay at the root; everything else is versioned.
  app.setGlobalPrefix('api/v1', { exclude: ['healthz', 'readyz'] });

  app.useGlobalFilters(new ProblemExceptionFilter());

  // Close Prisma and Redis cleanly on SIGTERM so in-flight work finishes.
  app.enableShutdownHooks();

  await app.listen(port, '0.0.0.0');

  const logger = app.get(Logger);
  logger.log(`API listening on http://localhost:${port} (${nodeEnv})`);
  logger.log(`Health: http://localhost:${port}/healthz · Readiness: http://localhost:${port}/readyz`);
}

void bootstrap();
