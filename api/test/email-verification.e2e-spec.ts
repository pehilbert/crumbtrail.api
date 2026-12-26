import { type INestApplication, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { Connection } from 'mongoose';
import request from 'supertest';
import type { App } from 'supertest/types.js';

const newUser = {
  username: 'johnny123',
  password: 'password123',
  email: 'johnnyboy@example.com',
  firstName: 'John',
  lastName: 'Smith',
};
const LINK_PREFIX = 'http://localhost:4200/verify#token=';

describe('Email verification (e2e)', () => {
  let mongo: MongoMemoryServer;
  let app: INestApplication<App>;
  let connection: Connection;
  /** Every link the fake MailService was asked to send. */
  let sent: { email: string; link: string }[];
  let mailFails: boolean;

  const http = () => request(app.getHttpServer());
  const users = () => connection.collection<{ _id: string }>('users');
  const lastToken = () => sent.at(-1)!.link.slice(LINK_PREFIX.length);
  // Links are sent in the background, so they can arrive after the response.
  const waitForSent = (count: number) =>
    vi.waitFor(() => expect(sent).toHaveLength(count));

  const requestLink = (email = newUser.email) =>
    http().post('/api/v1/auth/request-email-verification').send({ email });
  const verify = (token?: string) => {
    const req = http().post('/api/v1/auth/verify-email');
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  };
  const me = (accessToken: string) =>
    http()
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${accessToken}`);

  /** Registers and waits for the link that registration sends. */
  async function register() {
    const res = await http().post('/api/v1/users').send(newUser).expect(201);
    await waitForSent(1);
    return res.body as { id: string; accessToken: string };
  }

  const deactivate = (id: string, accessToken: string) =>
    http()
      .delete(`/api/v1/users/${id}`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    process.env.MONGODB_URI = mongo.getUri('crumbtrail-e2e');
    // On, to test the per-user limits. Counters are cleared after every test.
    process.env.RATE_LIMIT_ENABLED = 'true';

    const { AppModule } = await import('../src/app.module.js');
    const { configureApp } = await import('../src/app.setup.js');
    const { MailService } = await import('../src/mail/mail.service.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MailService)
      .useValue({
        sendVerificationLink: async (email: string, link: string) => {
          sent.push({ email, link });
          if (mailFails) throw new Error('mail is down');
        },
      })
      .compile();
    app = configureApp(moduleRef.createNestApplication()) as typeof app;
    await app.init();
    connection = app.get<Connection>(getConnectionToken());
  });

  beforeEach(() => {
    sent = [];
    mailFails = false;
  });

  const clearLimits = () => connection.collection('rateLimits').deleteMany({});

  afterEach(async () => {
    await clearLimits();
    await users().deleteMany({});
  });

  afterAll(async () => {
    await app?.close();
    await mongo?.stop();
  });

  describe('registration', () => {
    it('starts unverified and emails a link with a 24 hour token', async () => {
      const { id, accessToken } = await register();
      expect((await me(accessToken).expect(200)).body.emailVerified).toBe(
        false,
      );

      expect(sent[0].email).toBe(newUser.email);
      expect(sent[0].link.startsWith(LINK_PREFIX)).toBe(true);
      const claims = new JwtService().decode(lastToken());
      expect(claims).toMatchObject({
        sub: id,
        email: newUser.email,
        purpose: 'verify_email',
      });
      expect(claims.exp - claims.iat).toBe(24 * 60 * 60);
    });

    it('succeeds even if the email cannot be sent, and logs it without the address', async () => {
      // The failure is expected here, so keep it out of the test output.
      const logged = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      try {
        mailFails = true;
        const { accessToken } = await register();
        await me(accessToken).expect(200);

        await vi.waitFor(() => expect(logged).toHaveBeenCalledOnce());
        const line = String(logged.mock.calls[0][0]);
        expect(line).toContain('Could not send a verification link');
        expect(line).not.toContain(newUser.email);
        expect(line).not.toContain('#token=');
      } finally {
        logged.mockRestore();
      }
    });
  });

  describe('POST /auth/request-email-verification', () => {
    it('emails a new working link, matching the email in any case', async () => {
      const { accessToken } = await register();
      await clearLimits();
      const res = await requestLink('JohnnyBoy@Example.com').expect(204);
      expect(res.text).toBe('');
      await waitForSent(2);
      expect(sent[1].email).toBe(newUser.email);

      await verify(lastToken()).expect(204);
      expect((await me(accessToken)).body.emailVerified).toBe(true);
    });

    it('answers the same and sends nothing for an unknown email', async () => {
      const res = await requestLink('nobody@example.com').expect(204);
      expect(res.text).toBe('');
      expect(sent).toHaveLength(0);
    });

    it('sends nothing to a verified or deactivated user', async () => {
      const { id, accessToken } = await register();
      await verify(lastToken()).expect(204);
      await clearLimits();
      await requestLink().expect(204);

      await users().updateOne({ _id: id }, { $set: { emailVerified: false } });
      await deactivate(id, accessToken);
      await requestLink().expect(204);

      // Only the client limit was counted: no send was even attempted.
      expect(await connection.collection('rateLimits').countDocuments()).toBe(
        // request-email-verification, plus the default limit used by DELETE.
        2,
      );
      expect(sent).toHaveLength(1);
    });

    it('works for a user created before emailVerified existed', async () => {
      const { id, accessToken } = await register();
      await users().updateOne({ _id: id }, { $unset: { emailVerified: '' } });
      await clearLimits();

      expect((await me(accessToken)).body.emailVerified).toBe(false);
      await requestLink().expect(204);
      await waitForSent(2);
      await verify(lastToken()).expect(204);
      expect((await me(accessToken)).body.emailVerified).toBe(true);
    });

    it('rejects an invalid body with 400', async () => {
      await http()
        .post('/api/v1/auth/request-email-verification')
        .send({})
        .expect(400);
      await requestLink('not-an-email').expect(400);
      await http()
        .post('/api/v1/auth/request-email-verification')
        .send({ email: newUser.email, extra: 1 })
        .expect(400);
    });

    it('silently skips a second email within 30 seconds of registration', async () => {
      await register();
      await requestLink().expect(204);
      // The cooldown counter reaching 2 means the send was considered and refused.
      await vi.waitFor(async () =>
        expect(
          await connection
            .collection('rateLimits')
            .countDocuments({ count: 2 }),
        ).toBe(1),
      );
      expect(sent).toHaveLength(1);
    });

    it('sends at most 10 emails a day to one user', async () => {
      await register();
      const limits = connection.collection('rateLimits');
      const hour = 60 * 60_000;
      const daily = { resetAt: { $gt: new Date(Date.now() + hour) } };
      const endShortWindows = () =>
        limits.updateMany(
          { resetAt: { $lt: new Date(Date.now() + hour) } },
          { $set: { resetAt: new Date(0) } },
        );

      for (let count = 2; count <= 10; count++) {
        await endShortWindows();
        await requestLink().expect(204);
        await waitForSent(count);
      }
      await endShortWindows();
      await requestLink().expect(204);
      await vi.waitFor(async () =>
        expect((await limits.findOne(daily))?.count).toBe(11),
      );
      expect(sent).toHaveLength(10);
    });

    it('answers 429 after 10 requests a minute from one client', async () => {
      for (let i = 0; i < 10; i++) {
        await requestLink('nobody@example.com').expect(204);
      }
      const res = await requestLink('nobody@example.com').expect(429);
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    });
  });

  describe('POST /auth/verify-email', () => {
    it('verifies the email, and succeeds again if repeated', async () => {
      const { accessToken } = await register();
      const res = await verify(lastToken()).expect(204);
      expect(res.text).toBe('');
      expect((await me(accessToken)).body.emailVerified).toBe(true);

      await verify(lastToken()).expect(204);
      expect((await me(accessToken)).body.emailVerified).toBe(true);
    });

    it('shows the change on the public profile', async () => {
      const { id } = await register();
      const profile = () => http().get(`/api/v1/users/${id}`).expect(200);
      expect((await profile()).body.emailVerified).toBe(false);
      await verify(lastToken()).expect(204);
      expect((await profile()).body.emailVerified).toBe(true);
    });

    it('rejects a missing, malformed, expired, wrongly signed or wrong-purpose token', async () => {
      const { id, accessToken } = await register();
      const jwt = new JwtService();
      const claims = {
        sub: id,
        email: newUser.email,
        purpose: 'verify_email',
      };
      const secret = process.env.EMAIL_VERIFICATION_TOKEN_SECRET;

      await verify().expect(401);
      await verify('not-a-jwt').expect(401);
      await verify(accessToken).expect(401);
      await verify(
        await jwt.signAsync(claims, { secret, expiresIn: -10 }),
      ).expect(401);
      await verify(
        await jwt.signAsync(claims, {
          secret: process.env.RESET_TOKEN_SECRET,
          expiresIn: 300,
        }),
      ).expect(401);
      await verify(
        await jwt.signAsync(
          { ...claims, purpose: 'password_reset' },
          { secret, expiresIn: 300 },
        ),
      ).expect(401);
      expect((await me(accessToken)).body.emailVerified).toBe(false);
    });

    it('rejects a token for an address the user no longer has', async () => {
      const { id, accessToken } = await register();
      await users().updateOne(
        { _id: id },
        { $set: { email: 'new@example.com' } },
      );
      await verify(lastToken()).expect(401);
      expect((await me(accessToken)).body.emailVerified).toBe(false);
    });

    it('rejects a token for a deactivated user', async () => {
      const { id, accessToken } = await register();
      await deactivate(id, accessToken);
      await verify(lastToken()).expect(401);
    });

    it('answers 429 after 10 requests a minute from one client', async () => {
      for (let i = 0; i < 10; i++) await verify().expect(401);
      await verify().expect(429);
    });

    it('does not accept its token as an access token', async () => {
      await register();
      await me(lastToken()).expect(401);
    });
  });
});
