import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { Env } from '../config/env.js';

interface AccessTokenClaims {
  sub: string;
}

interface ResetTokenClaims {
  sub: string;
  /** ID of the PasswordResetCode record the token was minted from. */
  jti: string;
  purpose: typeof RESET_PURPOSE;
}

interface EmailTokenClaims {
  sub: string;
  /** The address the link was sent to. */
  email: string;
  purpose: typeof EMAIL_PURPOSE;
}

const RESET_PURPOSE = 'password_reset';
export const RESET_TOKEN_SECONDS = 5 * 60;

const EMAIL_PURPOSE = 'verify_email';
export const EMAIL_TOKEN_HOURS = 24;

@Injectable()
export class TokenService {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** Issues an access token whose `sub` claim is the user's ID. */
  issue(userId: string): Promise<string> {
    const claims: AccessTokenClaims = { sub: userId };
    return this.jwt.signAsync(claims);
  }

  /** Returns the user ID from a valid token, or null if it is invalid or expired. */
  async verify(token: string): Promise<string | null> {
    try {
      const claims =
        await this.jwt.verifyAsync<Partial<AccessTokenClaims>>(token);
      return typeof claims.sub === 'string' ? claims.sub : null;
    } catch {
      return null;
    }
  }

  /**
   * Issues a password reset token. It is signed with RESET_TOKEN_SECRET, so
   * the access-token guard cannot verify it, and expires after 5 minutes.
   */
  issueReset(userId: string, recordId: string): Promise<string> {
    const claims: ResetTokenClaims = {
      sub: userId,
      jti: recordId,
      purpose: RESET_PURPOSE,
    };
    return this.jwt.signAsync(claims, {
      secret: this.config.get('RESET_TOKEN_SECRET', { infer: true }),
      expiresIn: RESET_TOKEN_SECONDS,
    });
  }

  /** Returns the user and record IDs from a valid reset token, or null. */
  async verifyReset(
    token: string,
  ): Promise<{ userId: string; recordId: string } | null> {
    try {
      const claims = await this.jwt.verifyAsync<Partial<ResetTokenClaims>>(
        token,
        { secret: this.config.get('RESET_TOKEN_SECRET', { infer: true }) },
      );
      if (
        claims.purpose !== RESET_PURPOSE ||
        typeof claims.sub !== 'string' ||
        typeof claims.jti !== 'string'
      ) {
        return null;
      }
      return { userId: claims.sub, recordId: claims.jti };
    } catch {
      return null;
    }
  }

  /**
   * Issues an email verification token for one address. It is signed with
   * EMAIL_VERIFICATION_TOKEN_SECRET, so no other endpoint accepts it.
   */
  issueEmailToken(userId: string, email: string): Promise<string> {
    const claims: EmailTokenClaims = {
      sub: userId,
      email,
      purpose: EMAIL_PURPOSE,
    };
    return this.jwt.signAsync(claims, {
      secret: this.config.get('EMAIL_VERIFICATION_TOKEN_SECRET', {
        infer: true,
      }),
      expiresIn: EMAIL_TOKEN_HOURS * 60 * 60,
    });
  }

  /** Returns the user ID and email from a valid email verification token, or null. */
  async verifyEmailToken(
    token: string,
  ): Promise<{ userId: string; email: string } | null> {
    try {
      const claims = await this.jwt.verifyAsync<Partial<EmailTokenClaims>>(
        token,
        {
          secret: this.config.get('EMAIL_VERIFICATION_TOKEN_SECRET', {
            infer: true,
          }),
        },
      );
      if (
        claims.purpose !== EMAIL_PURPOSE ||
        typeof claims.sub !== 'string' ||
        typeof claims.email !== 'string'
      ) {
        return null;
      }
      return { userId: claims.sub, email: claims.email };
    } catch {
      return null;
    }
  }
}
