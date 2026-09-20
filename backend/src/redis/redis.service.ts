import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import type { Env } from '../config/env';

/**
 * Redis connection.
 *
 * Redis owns queue mechanics for BullMQ, and in addition carries four things
 * the API depends on (schema §28, API §3.8, §4.1.1):
 *   • the revoked-session deny-list, so logout takes effect immediately
 *   • rate-limit token buckets
 *   • cached authorization lookups (guardian links, teacher assignments)
 *   • Socket.IO fan-out once the API runs as more than one instance
 */
@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  readonly client: Redis;

  constructor(config: ConfigService<Env, true>) {
    this.client = new Redis(config.get('REDIS_URL', { infer: true }), {
      // Fail fast and let the readiness probe report it, rather than queueing
      // commands forever behind a dead connection.
      maxRetriesPerRequest: 3,
      enableReadyCheck: true,
      lazyConnect: true,
      retryStrategy: (times) => Math.min(times * 200, 3000),
    });

    this.client.on('error', (err) => this.logger.error({ err }, 'Redis connection error'));
  }

  async onModuleInit(): Promise<void> {
    await this.client.connect();
    this.logger.log('Connected to Redis');
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.quit();
    this.logger.log('Disconnected from Redis');
  }

  /** Cheap liveness probe used by the readiness check. */
  async ping(): Promise<void> {
    await this.client.ping();
  }
}
