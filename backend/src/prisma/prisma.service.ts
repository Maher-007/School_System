import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

/**
 * The single Prisma client for the process.
 *
 * A standing rule from API §4.2.2: this service may only be injected into
 * `*.repository.ts` files. Controllers and services reach data through a
 * repository, which requires an `AccessScope` argument. A lint rule will
 * enforce that boundary once the first domain module lands — the point is that
 * an unscoped query on a sensitive model should be impossible to write by
 * accident, not merely discouraged.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  async onModuleInit(): Promise<void> {
    await this.$connect();
    this.logger.log('Connected to PostgreSQL');
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
    this.logger.log('Disconnected from PostgreSQL');
  }

  /** Cheap liveness probe used by the readiness check. */
  async ping(): Promise<void> {
    await this.$queryRaw`SELECT 1`;
  }
}
