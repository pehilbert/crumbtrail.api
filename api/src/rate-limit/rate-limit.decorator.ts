import { SetMetadata } from '@nestjs/common';
import { RATE_LIMIT_KEY, type RateLimitRule } from './rate-limit.service.js';

/**
 * Sets a stricter limit for a route than DEFAULT_RATE_LIMIT. The global
 * RateLimitGuard (from RateLimitModule, imported once in AppModule) enforces it.
 */
export const RateLimit = (rule: RateLimitRule) =>
  SetMetadata(RATE_LIMIT_KEY, rule);
