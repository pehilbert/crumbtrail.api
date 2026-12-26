import {
  BadRequestException,
  Injectable,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { waitUntil } from '@vercel/functions';
import { Model } from 'mongoose';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import type { Env } from '../config/env.js';
import { MailService } from '../mail/mail.service.js';
import { PasswordService } from '../security/password.service.js';
import { TokenService } from '../security/token.service.js';
import { SessionsService } from '../sessions/sessions.service.js';
import { UsersService } from '../users/users.service.js';
import {
  PasswordResetCode,
  RESET_CODE_MINUTES,
} from './password-reset-code.schema.js';
import type {
  PresentCodeDto,
  RequestCodeDto,
  ResetPasswordDto,
} from './auth.schemas.js';
import type { ResetToken } from './auth.views.js';

@Injectable()
export class PasswordResetService implements OnModuleInit {
  constructor(
    @InjectModel(PasswordResetCode.name)
    private readonly codes: Model<PasswordResetCode>,
    private readonly users: UsersService,
    private readonly passwords: PasswordService,
    private readonly tokens: TokenService,
    private readonly sessions: SessionsService,
    private readonly mail: MailService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.codes.init();
  }

  /**
   * Emails a new code to an active user, replacing their previous one. Does
   * nothing for an unknown email; the caller cannot tell the difference. The
   * email is sent in the background.
   */
  async requestCode({ email }: RequestCodeDto): Promise<void> {
    const user = await this.users.findActiveByEmail(email);
    if (!user) return;

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.codes.deleteMany({ userId: user._id });
    try {
      await this.codes.create({
        userId: user._id,
        codeHash: this.hashCode(code),
        expiresAt: new Date(Date.now() + RESET_CODE_MINUTES * 60_000),
      });
    } catch (error) {
      // A simultaneous request for the same user created its record first and
      // sends its own code, so there is nothing more to do.
      if ((error as { code?: unknown }).code === 11000) return;
      throw error;
    }
    // Not awaited, so the response time does not reveal whether the email has
    // an account. waitUntil keeps a Vercel function alive until it finishes.
    waitUntil(this.mail.sendPasswordResetCode(user.email, code));
  }

  /** Exchanges a correct, unexpired code for a reset token. */
  async presentCode({ email, code }: PresentCodeDto): Promise<ResetToken> {
    const invalid = () => new BadRequestException('Invalid or expired code');
    const user = await this.users.findActiveByEmail(email);
    if (!user) throw invalid();

    // Use up an attempt first, in one atomic update, so parallel guesses
    // cannot test more than RESET_CODE_ATTEMPTS codes between them.
    const record = await this.codes
      .findOneAndUpdate(
        {
          userId: user._id,
          codeValid: true,
          expiresAt: { $gt: new Date() },
          attemptsRemaining: { $gt: 0 },
        },
        [
          {
            $set: {
              attemptsRemaining: { $subtract: ['$attemptsRemaining', 1] },
            },
          },
          { $set: { codeValid: { $gt: ['$attemptsRemaining', 0] } } },
        ],
        { returnDocument: 'before', updatePipeline: true },
      )
      .lean<PasswordResetCode>();
    if (!record || !this.codeMatches(code, record.codeHash)) throw invalid();

    // Spend the code. Conditional, so two correct submissions cannot both mint a token.
    const spent = await this.codes
      .findOneAndUpdate(
        { _id: record._id, tokenValid: false },
        { $set: { codeValid: false, tokenValid: true } },
      )
      .lean<PasswordResetCode>();
    if (!spent) throw invalid();

    return {
      id: user._id,
      resetToken: await this.tokens.issueReset(user._id, record._id),
    };
  }

  /** Sets a new password using a reset token, then ends all of the user's sessions. */
  async resetPassword(
    resetToken: string | null,
    { password }: ResetPasswordDto,
  ): Promise<void> {
    const invalid = () => new UnauthorizedException('Invalid or expired token');
    const claims = resetToken
      ? await this.tokens.verifyReset(resetToken)
      : null;
    if (!claims) throw invalid();

    const user = await this.users.findActiveWithPassword(claims.userId);
    if (!user) throw invalid();
    // Checked before the token is spent, so a rejected password does not use it up.
    if (await this.passwords.verify(user.passwordHash, password)) {
      throw new BadRequestException(
        'New password must differ from the current password',
      );
    }

    // Atomic, so two requests with the same token cannot both succeed.
    const spent = await this.codes
      .findOneAndUpdate(
        { _id: claims.recordId, userId: claims.userId, tokenValid: true },
        { $set: { tokenValid: false } },
      )
      .lean<PasswordResetCode>();
    if (!spent) throw invalid();

    const passwordHash = await this.passwords.hash(password);
    if (!(await this.users.setPasswordHash(user._id, passwordHash))) {
      throw invalid();
    }
    await this.sessions.endAllForUser(user._id);
  }

  private hashCode(code: string): string {
    return createHmac(
      'sha256',
      this.config.get('RESET_CODE_SECRET', { infer: true }),
    )
      .update(code)
      .digest('hex');
  }

  private codeMatches(code: string, codeHash: string): boolean {
    const submitted = Buffer.from(this.hashCode(code), 'hex');
    const stored = Buffer.from(codeHash, 'hex');
    return (
      submitted.length === stored.length && timingSafeEqual(submitted, stored)
    );
  }
}
