import { Controller, Get } from '@nestjs/common';
import { HealthCheck, HealthCheckService, type HealthIndicatorResult } from '@nestjs/terminus';
import { SkipThrottle } from '@nestjs/throttler';
import { PublicWithinApp } from '../auth/permissions.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';

/**
 * Liveness and readiness (API §3.1).
 *
 * These sit outside the /api/v1 prefix and outside rate limiting, because a
 * throttled health check would take the service out of rotation under exactly
 * the load it is meant to survive.
 */
@Controller()
@SkipThrottle()
@PublicWithinApp()
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  /** Liveness: the process is up. Deliberately checks no dependency. */
  @Get('healthz')
  live(): { status: string; uptimeSeconds: number } {
    return { status: 'ok', uptimeSeconds: Math.round(process.uptime()) };
  }

  /** Readiness: the process can actually serve traffic. */
  @Get('readyz')
  @HealthCheck()
  ready() {
    return this.health.check([
      async (): Promise<HealthIndicatorResult> => {
        try {
          await this.prisma.ping();
          return { database: { status: 'up' } };
        } catch (err) {
          return { database: { status: 'down', message: (err as Error).message } };
        }
      },
      async (): Promise<HealthIndicatorResult> => {
        try {
          await this.redis.ping();
          return { redis: { status: 'up' } };
        } catch (err) {
          return { redis: { status: 'down', message: (err as Error).message } };
        }
      },
    ]);
  }
}
