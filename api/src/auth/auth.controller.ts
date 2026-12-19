import {
  Body,
  Controller,
  Cookies,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCookieAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  ApiErrors,
  CLEARS_REFRESH_COOKIE,
  REFRESH_COOKIE_AUTH,
  RESET_TOKEN_AUTH,
  SETS_REFRESH_COOKIE,
} from '../openapi/openapi.js';
import { REFRESH_COOKIE, RefreshCookie } from '../sessions/refresh-cookie.js';
import { RateLimit } from '../rate-limit/rate-limit.decorator.js';
import {
  type LoginDto,
  loginSchema,
  type PresentCodeDto,
  presentCodeSchema,
  type RequestCodeDto,
  requestCodeSchema,
  type ResetPasswordDto,
  resetPasswordSchema,
} from './auth.schemas.js';
import { AuthService, type SignedIn } from './auth.service.js';
import {
  type AccessToken,
  accessTokenSchema,
  type ResetToken,
  resetTokenSchema,
} from './auth.views.js';
import { extractBearerToken } from './auth.guard.js';
import { PasswordResetService } from './password-reset.service.js';
import { Public } from './public.decorator.js';
import { AUTH_THROTTLE } from './throttle.js';

@ApiTags('auth')
@Controller({ path: 'auth', version: '1' })
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly passwordReset: PasswordResetService,
    private readonly refreshCookie: RefreshCookie,
  ) {}

  @Public()
  @Throttle(AUTH_THROTTLE)
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Log in',
    description:
      '"login" is treated as an email if it contains "@", otherwise as a username; both match case-insensitively. ' +
      'Returns an access token (expires after JWT_EXPIRES_IN, default 15m) and sets the refresh cookie. Rate limited.',
  })
  @ApiOkResponse({
    description: 'Logged in',
    standardSchema: accessTokenSchema,
    headers: SETS_REFRESH_COOKIE,
  })
  @ApiErrors(
    400,
    {
      401: 'Incorrect credentials or deactivated user (same response either way)',
    },
    429,
  )
  async login(
    @Body({ schema: loginSchema }) dto: LoginDto,
    @Res({ passthrough: true }) response: unknown,
  ): Promise<AccessToken> {
    return this.respond(response, await this.auth.login(dto));
  }

  @Public()
  @Throttle(AUTH_THROTTLE)
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiCookieAuth(REFRESH_COOKIE_AUTH)
  @ApiOperation({
    summary: 'Get a new access token',
    description:
      'Reads the refresh cookie (no body or Authorization header needed), returns a new access token and ' +
      'rotates the cookie. Reusing an already spent refresh token ends the session, except within 10 seconds ' +
      'of it being spent (two tabs refreshing at once). Rate limited.',
  })
  @ApiOkResponse({
    description: 'New access token; the refresh cookie was rotated',
    standardSchema: accessTokenSchema,
    headers: SETS_REFRESH_COOKIE,
  })
  @ApiErrors(
    {
      401: 'Missing, unknown, expired or reused refresh token, or deactivated user. The cookie is cleared; log in again.',
    },
    429,
  )
  async refresh(
    @Cookies(REFRESH_COOKIE) refreshToken: string | undefined,
    @Res({ passthrough: true }) response: unknown,
  ): Promise<AccessToken> {
    try {
      return this.respond(response, await this.auth.refresh(refreshToken));
    } catch (error) {
      this.refreshCookie.clear(response);
      throw error;
    }
  }

  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiCookieAuth(REFRESH_COOKIE_AUTH)
  @ApiOperation({
    summary: 'Log out',
    description:
      'Ends the session the refresh cookie belongs to and clears the cookie. No Authorization header needed. ' +
      'Succeeds even without a valid cookie. Discard the access token too.',
  })
  @ApiNoContentResponse({
    description: 'Logged out',
    headers: CLEARS_REFRESH_COOKIE,
  })
  async logout(
    @Cookies(REFRESH_COOKIE) refreshToken: string | undefined,
    @Res({ passthrough: true }) response: unknown,
  ): Promise<void> {
    await this.auth.logout(refreshToken);
    this.refreshCookie.clear(response);
  }

  @Public()
  @RateLimit({ name: 'request-code', limit: 1, windowMs: 30_000 })
  @Post('request-code')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Start a password reset',
    description:
      'If the email belongs to an active account, emails it a 6-digit code (valid 15 minutes, 3 attempts), ' +
      'replacing any earlier code. The response is the same whether or not the account exists. ' +
      'Limited to one request per 30 seconds per client.',
  })
  @ApiNoContentResponse({
    description: 'Accepted, whether or not the email belongs to an account',
  })
  @ApiErrors(400, {
    429: 'Too many requests (one per 30 seconds per client); see the Retry-After header',
  })
  async requestCode(
    @Body({ schema: requestCodeSchema }) dto: RequestCodeDto,
  ): Promise<void> {
    await this.passwordReset.requestCode(dto);
  }

  @Public()
  @RateLimit({ name: 'present-code', limit: 10, windowMs: 60_000 })
  @Post('present-code')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Exchange a reset code for a reset token',
    description:
      'A correct, unexpired code is spent and exchanged for a reset token that lasts 5 minutes. ' +
      'Every failure returns the same 400. Limited to 10 requests per minute per client.',
  })
  @ApiOkResponse({
    description: 'Code accepted',
    standardSchema: resetTokenSchema,
  })
  @ApiErrors(
    {
      400: 'Invalid request body, or incorrect, expired or used-up code, or unknown email (same response)',
    },
    {
      429: 'Too many requests (10 per minute per client); see the Retry-After header',
    },
  )
  presentCode(
    @Body({ schema: presentCodeSchema }) dto: PresentCodeDto,
  ): Promise<ResetToken> {
    return this.passwordReset.presentCode(dto);
  }

  @Public()
  @RateLimit({ name: 'reset-password', limit: 10, windowMs: 60_000 })
  @Post('reset-password')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth(RESET_TOKEN_AUTH)
  @ApiOperation({
    summary: 'Set a new password',
    description:
      'Send the reset token from present-code as "Authorization: Bearer <resetToken>" (an access token is rejected). ' +
      'Changes the password, ends every session of the user and clears the refresh cookie. ' +
      'Limited to 10 requests per minute per client.',
  })
  @ApiNoContentResponse({
    description: 'Password changed and all sessions ended',
    headers: CLEARS_REFRESH_COOKIE,
  })
  @ApiErrors(
    {
      400: 'Invalid new password, or the same as the current password (the token is not spent)',
    },
    {
      401: 'Missing, invalid, expired or already used reset token',
    },
    {
      429: 'Too many requests (10 per minute per client); see the Retry-After header',
    },
  )
  async resetPassword(
    @Headers('authorization') authorization: string | undefined,
    @Body({ schema: resetPasswordSchema }) dto: ResetPasswordDto,
    @Res({ passthrough: true }) response: unknown,
  ): Promise<void> {
    await this.passwordReset.resetPassword(
      extractBearerToken(authorization),
      dto,
    );
    this.refreshCookie.clear(response);
  }

  private respond(response: unknown, signedIn: SignedIn): AccessToken {
    this.refreshCookie.set(response, signedIn.refreshToken);
    return { id: signedIn.id, accessToken: signedIn.accessToken };
  }
}
