import { applyDecorators, SetMetadata, UseGuards } from '@nestjs/common';
import { RateLimitGuard } from './rate-limit.guard.js';
import { RATE_LIMIT_KEY, type RateLimitRule } from './rate-limit.service.js';

/**
 * Limits a route per client, backed by MongoDB. The importing module must
 * import RateLimitModule.
 */
export const RateLimit = (rule: RateLimitRule) =>
  applyDecorators(SetMetadata(RATE_LIMIT_KEY, rule), UseGuards(RateLimitGuard));
