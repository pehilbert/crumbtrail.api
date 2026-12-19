import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransport } from 'nodemailer';
import type { Env } from '../config/env.js';
import { MAIL_TRANSPORTER, MailService } from './mail.service.js';

/** Sends the app's emails. Features call MailService and never touch the transport. */
@Module({
  providers: [
    {
      provide: MAIL_TRANSPORTER,
      inject: [ConfigService],
      // Created once when the module starts and reused for every send.
      useFactory: (config: ConfigService<Env, true>) => {
        if (config.get('MAIL_TRANSPORT', { infer: true }) === 'json') {
          return createTransport({ jsonTransport: true });
        }
        return createTransport({
          host: config.get('SMTP_HOST', { infer: true }),
          port: config.get('SMTP_PORT', { infer: true }),
          secure: config.get('SMTP_SECURE', { infer: true }),
          auth: {
            user: config.get('SMTP_USER', { infer: true }),
            pass: config.get('SMTP_PASS', { infer: true }),
          },
        });
      },
    },
    MailService,
  ],
  exports: [MailService],
})
export class MailModule {}
