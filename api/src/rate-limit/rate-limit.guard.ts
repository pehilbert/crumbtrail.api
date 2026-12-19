import {
  type CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import type { Env } from '../config/env.js';
import {
  DEFAULT_RATE_LIMIT,
  RATE_LIMIT_KEY,
  type RateLimitRule,
  RateLimitService,
} from './rate-limit.service.js';

/** Enforces the route's @RateLimit(...), or DEFAULT_RATE_LIMIT, per client (IP address). Answers 429 with Retry-After. */
@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly limiter: RateLimitService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!this.config.get('RATE_LIMIT_ENABLED', { infer: true })) return true;
    const rule =
      this.reflector.get<RateLimitRule | undefined>(
        RATE_LIMIT_KEY,
        context.getHandler(),
      ) ?? DEFAULT_RATE_LIMIT;

    const http = context.switchToHttp();
    const client = http.getRequest<Request>().ip ?? 'unknown';
    const retryAfter = await this.limiter.hit(rule, client);
    if (retryAfter === 0) return true;

    http.getResponse<Response>().setHeader('Retry-After', String(retryAfter));
    throw new HttpException('Too many requests', HttpStatus.TOO_MANY_REQUESTS);
  }
}
