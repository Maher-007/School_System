import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { randomUUID } from 'node:crypto';
import { AcademicModule } from './academic/academic.module';
import { AttendanceModule } from './attendance/attendance.module';
import { AuthModule } from './auth/auth.module';
import { validateEnv, type Env } from './config/env';
import { HealthModule } from './health/health.module';
import { MeModule } from './me/me.module';
import { UsersModule } from './users/users.module';
import { PrismaModule } from './prisma/prisma.module';
import { ReportsModule } from './reports/reports.module';
import { ResultsModule } from './results/results.module';
import { RedisModule } from './redis/redis.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      // Loaded from the repository root, so one .env serves compose and the API.
      envFilePath: ['../.env', '.env'],
      validate: validateEnv,
    }),

    // Structured JSON logs with a request id bound to every line, so a support
    // report ("it failed at 10:42") can be traced through to the audit entry.
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        pinoHttp: {
          level: config.get('LOG_LEVEL', { infer: true }),
          genReqId: (req, res) => {
            const existing = req.headers['x-request-id'];
            const id = typeof existing === 'string' && existing ? existing : randomUUID();
            res.setHeader('x-request-id', id);
            return id;
          },
          // Never log credentials, tokens, OTPs or card data (brief §17B).
          redact: {
            paths: [
              'req.headers.authorization',
              'req.headers.cookie',
              'req.headers["x-paystack-signature"]',
              'req.body.password',
              'req.body.currentPassword',
              'req.body.newPassword',
              'req.body.code',
              'req.body.otp',
              'req.body.token',
              'res.headers["set-cookie"]',
            ],
            censor: '[redacted]',
          },
          // NO `transport` HERE, DELIBERATELY.
          //
          // pino's `transport` option runs its target in a worker thread, and
          // that worker silently DROPS buffered output when the process is
          // terminated. Measured on this project, same build, run twice each:
          //   transport: 'pino-pretty'  → 0 bytes captured
          //   no transport (raw JSON)   → 4362 bytes, complete
          // Adding `sync: true` to the transport options changed nothing,
          // because `sync` governs pino-pretty's own stream, not the worker.
          //
          // Losing logs at shutdown loses them exactly when a crash is being
          // diagnosed, so the application always writes JSON to stdout and
          // prettifying is left to the terminal: `npm run start:dev:pretty`
          // pipes through the pino-pretty CLI. Same output, no worker, and a
          // broken pipe costs formatting rather than the logs themselves.
          autoLogging: {
            ignore: (req) => req.url === '/healthz' || req.url === '/readyz',
          },
        },
      }),
    }),

    // A conservative global default (API §3.8 read.general). The named buckets
    // — login, OTP, payment initiation, chatbot — are stricter and arrive with
    // their own modules, backed by Redis so limits hold across instances.
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 300 }]),

    PrismaModule,
    RedisModule,
    AuthModule,
    AcademicModule,
    AttendanceModule,
    HealthModule,
    MeModule,
    ReportsModule,
    ResultsModule,
    UsersModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
