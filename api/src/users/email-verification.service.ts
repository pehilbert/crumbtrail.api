import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { waitUntil } from '@vercel/functions';
import type { Env } from '../config/env.js';
import { MailService } from '../mail/mail.service.js';
import {
  type RateLimitRule,
  RateLimitService,
} from '../rate-limit/rate-limit.service.js';
import { TokenService } from '../security/token.service.js';
import type { User } from './user.schema.js';
import { UsersService } from './users.service.js';

/** Limits on emails sent to one user, on top of the endpoint's limit per client. */
const SEND_COOLDOWN: RateLimitRule = {
  name: 'verification-email-cooldown',
  limit: 1,
  windowMs: 30_000,
};
const SEND_DAILY: RateLimitRule = {
  name: 'verification-email-daily',
  limit: 10,
  windowMs: 24 * 60 * 60_000,
};

/** Lives with users rather than auth because registration sends the first link. */
@Injectable()
export class EmailVerificationService {
  private readonly logger = new Logger(EmailVerificationService.name);

  constructor(
    private readonly users: UsersService,
    private readonly tokens: TokenService,
    private readonly mail: MailService,
    private readonly limiter: RateLimitService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /**
   * Emails a new link to an active, unverified user. Does nothing for any other
   * email; the caller cannot tell the difference.
   */
  async requestLink(email: string): Promise<void> {
    const user = await this.users.findActiveByEmail(email);
    if (user && !user.emailVerified) this.sendLinkInBackground(user);
  }

  /**
   * Emails the user a verification link without making the caller wait, so
   * response times reveal nothing and a failure cannot break the request.
   * waitUntil keeps a Vercel function alive until it finishes.
   */
  sendLinkInBackground(user: User): void {
    waitUntil(
      this.sendLink(user).catch((error: unknown) => {
        const reason = error instanceof Error ? error.name : 'unknown error';
        this.logger.error(`Could not send a verification link: ${reason}`);
      }),
    );
  }

  /** Marks the email in the token as verified, if it is still the user's address. */
  async verify(token: string | null): Promise<void> {
    const claims = token ? await this.tokens.verifyEmailToken(token) : null;
    if (
      !claims ||
      !(await this.users.markEmailVerified(claims.userId, claims.email))
    ) {
      throw new UnauthorizedException('Invalid or expired token');
    }
  }

  private async sendLink(user: User): Promise<void> {
    if (!(await this.maySendTo(user._id))) return;
    const token = await this.tokens.issueEmailToken(user._id, user.email);
    const page = this.config.get('EMAIL_VERIFICATION_URL', { infer: true });
    // In the fragment, so the token never reaches server logs or Referer headers.
    await this.mail.sendVerificationLink(user.email, `${page}#token=${token}`);
  }

  private async maySendTo(userId: string): Promise<boolean> {
    if (!this.config.get('RATE_LIMIT_ENABLED', { infer: true })) return true;
    // Cooldown first, so requests it blocks do not use up the daily allowance.
    return (
      (await this.limiter.hit(SEND_COOLDOWN, userId)) === 0 &&
      (await this.limiter.hit(SEND_DAILY, userId)) === 0
    );
  }
}
