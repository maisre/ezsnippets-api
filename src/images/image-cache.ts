import { Inject, Injectable, Logger } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_PUBLISHER } from '../redis/redis.constants';

/**
 * Small JSON cache on the Redis the API already runs.
 *
 * Best-effort in both directions: a Redis hiccup makes a search slower, never
 * broken. The deployed Redis has no persistence, so a restart empties this —
 * fine for a cache.
 */
@Injectable()
export class ImageCache {
  private readonly logger = new Logger(ImageCache.name);

  constructor(@Inject(REDIS_PUBLISHER) private readonly redis: Redis) {}

  async get<T>(key: string): Promise<T | null> {
    try {
      const raw = await this.redis.get(key);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch (error) {
      this.logger.warn(`Cache read failed for ${key}: ${String(error)}`);
      return null;
    }
  }

  async set(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    await this.setMany([[key, value]], ttlSeconds);
  }

  async setMany(entries: Array<[string, unknown]>, ttlSeconds: number): Promise<void> {
    if (!entries.length || ttlSeconds <= 0) return;
    try {
      const pipeline = this.redis.pipeline();
      for (const [key, value] of entries) {
        pipeline.set(key, JSON.stringify(value), 'EX', ttlSeconds);
      }
      await pipeline.exec();
    } catch (error) {
      this.logger.warn(`Cache write failed: ${String(error)}`);
    }
  }
}
