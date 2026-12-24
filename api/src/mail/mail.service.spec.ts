import type { ConfigService } from '@nestjs/config';
import { createTransport } from 'nodemailer';
import type { Env } from '../config/env.js';
import { MailService } from './mail.service.js';

function configFor(transport: 'json' | 'smtp') {
  const values: Record<string, string> = {
    MAIL_TRANSPORT: transport,
    MAIL_FROM: 'Crumbtrail <from@example.com>',
  };
  return { get: (key: string) => values[key] } as unknown as ConfigService<
    Env,
    true
  >;
}

describe('MailService', () => {
  it('builds the password reset email with the code in both bodies', async () => {
    const transporter = createTransport({ jsonTransport: true });
    const sendMail = vi.spyOn(transporter, 'sendMail');
    const service = new MailService(transporter, configFor('json'));

    await service.sendPasswordResetCode('johnny@example.com', '012345');

    const [message] = sendMail.mock.calls[0];
    expect(message).toMatchObject({
      to: 'johnny@example.com',
      from: 'Crumbtrail <from@example.com>',
      subject: 'Your Crumbtrail password reset code',
    });
    expect(message.text).toContain('012345');
    expect(message.text).toContain('15 minutes');
    expect(message.text).toContain('ignore this email');
    expect(message.html).toContain('012345');
    expect(message.html).toContain('15 minutes');
  });

  it('builds the verification email with the link in both bodies', async () => {
    const transporter = createTransport({ jsonTransport: true });
    const sendMail = vi.spyOn(transporter, 'sendMail');
    const service = new MailService(transporter, configFor('json'));
    const link = 'https://app.example.com/verify#token=a.b.c';

    await service.sendVerificationLink('johnny@example.com', link);

    const [message] = sendMail.mock.calls[0];
    expect(message).toMatchObject({
      to: 'johnny@example.com',
      subject: 'Verify your Crumbtrail email address',
    });
    expect(message.text).toContain(link);
    expect(message.text).toContain('24 hours');
    expect(message.text).toContain('ignore this email');
    expect(message.html).toContain(`href="${link}"`);
    expect(message.html).toContain('24 hours');
  });

  it('resolves, without logging the code or address, when the transport fails', async () => {
    const transporter = createTransport({ jsonTransport: true });
    vi.spyOn(transporter, 'sendMail').mockRejectedValue(
      Object.assign(new Error('rejected johnny@example.com'), {
        code: 'EENVELOPE',
      }),
    );
    const service = new MailService(transporter, configFor('smtp'));
    const logged = vi
      .spyOn(
        (service as unknown as { logger: { error: (message: string) => void } })
          .logger,
        'error',
      )
      .mockImplementation(() => undefined);

    await expect(
      service.sendPasswordResetCode('johnny@example.com', '012345'),
    ).resolves.toBeUndefined();

    expect(logged).toHaveBeenCalledOnce();
    const line = String(logged.mock.calls[0][0]);
    expect(line).toContain('EENVELOPE');
    expect(line).toContain('rejected <email>');
    expect(line).not.toContain('012345');
    expect(line).not.toContain('johnny');
  });
});
