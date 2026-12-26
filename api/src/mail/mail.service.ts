import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Transporter } from 'nodemailer';
import type { Env } from '../config/env.js';
import { EMAIL_TOKEN_HOURS } from '../security/token.service.js';

/** Injection token for the Nodemailer transporter (so tests can supply their own). */
export const MAIL_TRANSPORTER = Symbol('MAIL_TRANSPORTER');

export const PASSWORD_RESET_CODE_MINUTES = 15;

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  constructor(
    @Inject(MAIL_TRANSPORTER) private readonly transporter: Transporter,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /**
   * Emails the 6-digit password reset code. Never rejects: a failed send is
   * logged (without the code or the address) so callers that respond before
   * the email goes out cannot crash or leak anything.
   */
  sendPasswordResetCode(email: string, code: string): Promise<void> {
    const minutes = PASSWORD_RESET_CODE_MINUTES;
    const ignore =
      'If you did not ask to reset your password, you can ignore this email. Your password will not change.';
    return this.send({
      to: email,
      subject: 'Your Crumbtrail password reset code',
      text: [
        'Your Crumbtrail password reset code is:',
        '',
        code,
        '',
        `It expires in ${minutes} minutes.`,
        '',
        ignore,
      ].join('\n'),
      html: [
        '<p>Your Crumbtrail password reset code is:</p>',
        `<p style="font-size:32px;font-weight:bold;letter-spacing:6px;font-family:monospace">${code}</p>`,
        `<p>It expires in ${minutes} minutes.</p>`,
        `<p>${ignore}</p>`,
      ].join('\n'),
    });
  }

  /** Emails the email verification link. Never rejects, like sendPasswordResetCode. */
  sendVerificationLink(email: string, link: string): Promise<void> {
    const expiry = `This link expires in ${EMAIL_TOKEN_HOURS} hours.`;
    const ignore =
      'If you did not create a Crumbtrail account, you can ignore this email.';
    const htmlLink = link.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
    return this.send({
      to: email,
      subject: 'Verify your Crumbtrail email address',
      text: [
        'Open this link to verify your email address:',
        '',
        link,
        '',
        expiry,
        '',
        ignore,
      ].join('\n'),
      html: [
        `<p><a href="${htmlLink}">Verify your email address</a></p>`,
        `<p>Or copy this link into your browser:<br>${htmlLink}</p>`,
        `<p>${expiry}</p>`,
        `<p>${ignore}</p>`,
      ].join('\n'),
    });
  }

  private async send(message: {
    to: string;
    subject: string;
    text: string;
    html: string;
  }): Promise<void> {
    try {
      await this.transporter.sendMail({
        ...message,
        from: this.config.get('MAIL_FROM', { infer: true }),
      });
      if (this.config.get('MAIL_TRANSPORT', { infer: true }) === 'json') {
        // Local development only: lets the code or link be read from the console.
        this.logger.log(
          `Email to ${message.to}\nSubject: ${message.subject}\n${message.text}`,
        );
      }
    } catch (error) {
      // Messages can quote the recipient's address, so email addresses are redacted.
      const failure = (error ?? {}) as {
        code?: unknown;
        responseCode?: unknown;
        message?: string;
      };
      const reason = (failure.message ?? '').replace(
        /[^\s<>"',;]+@[^\s<>"',;]+/g,
        '<email>',
      );
      this.logger.error(
        `Failed to send "${message.subject}" email (code: ${String(failure.code)}, response: ${String(failure.responseCode)}): ${reason}`,
      );
    }
  }
}
