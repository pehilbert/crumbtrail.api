import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { createHash } from 'node:crypto';
import { RateLimitCounter } from './rate-limit.schema.js';

export const RATE_LIMIT_KEY = 'rateLimit';

export interface RateLimitRule {
  /** Names the limit, so each endpoint counts separately. */
  name: string;
  /** Requests allowed per window. */
  limit: number;
  windowMs: number;
}

/** Applies to every route without its own @RateLimit: 100 per minute per IP. */
export const DEFAULT_RATE_LIMIT: RateLimitRule = {
  name: 'default',
  limit: 100,
  windowMs: 60_000,
};

/** Stricter limits for the credential endpoints: 10 per minute per IP, counted per endpoint. */
export const authRateLimit = (name: string): RateLimitRule => ({
  name,
  limit: 10,
  windowMs: 60_000,
});

/**
 * Fixed-window rate limiting kept in MongoDB, so it holds across serverless
 * instances (an in-memory counter would not).
 */
@Injectable()
export class RateLimitService implements OnModuleInit {
  constructor(
    @InjectModel(RateLimitCounter.name)
    private readonly counters: Model<RateLimitCounter>,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.counters.init();
  }

  /**
   * Counts a request from `client`. Returns 0 if it is allowed, otherwise the
   * seconds until the client may try again.
   */
  async hit(rule: RateLimitRule, client: string): Promise<number> {
    const now = new Date();
    const id = createHash('sha256')
      .update(`${rule.name}:${client}`)
      .digest('hex');
    const windowOpen = { $gt: ['$resetAt', now] };
    // One atomic update: count on in an open window, otherwise start a new one.
    const update = [
      {
        $set: {
          count: { $cond: [windowOpen, { $add: ['$count', 1] }, 1] },
          resetAt: {
            $cond: [
              windowOpen,
              '$resetAt',
              new Date(now.getTime() + rule.windowMs),
            ],
          },
        },
      },
    ];

    const counter = await this.upsert(id, update);
    if (counter.count <= rule.limit) return 0;
    return Math.max(
      1,
      Math.ceil((counter.resetAt.getTime() - now.getTime()) / 1000),
    );
  }

  private async upsert(
    id: string,
    update: Record<string, unknown>[],
  ): Promise<RateLimitCounter> {
    const run = () =>
      this.counters
        .findOneAndUpdate({ _id: id }, update, {
          upsert: true,
          returnDocument: 'after',
          updatePipeline: true,
        })
        .lean<RateLimitCounter>();
    try {
      return (await run())!;
    } catch (error) {
      // Two first requests can race to create the record; the loser retries.
      if ((error as { code?: unknown }).code === 11000) return (await run())!;
      throw error;
    }
  }
}
