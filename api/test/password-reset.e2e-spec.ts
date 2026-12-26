import type { INestApplication } from '@nestjs/common';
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
const NEW_PASSWORD = 'a-brand-new-password';

describe('Password reset (e2e)', () => {
  let mongo: MongoMemoryServer;
  let app: INestApplication<App>;
  let connection: Connection;
  /** Every email the fake MailService was asked to send. */
  let sent: { email: string; code: string }[];

  const http = () => request(app.getHttpServer());
  const codes = () => connection.collection('passwordResetCodes');
  const lastCode = () => sent.at(-1)!.code;

  const requestCode = (email = newUser.email) =>
    http().post('/api/v1/auth/request-code').send({ email });
  const presentCode = (code: string, email = newUser.email) =>
    http().post('/api/v1/auth/present-code').send({ email, code });
  const resetPassword = (
    token: string | undefined,
    password = NEW_PASSWORD,
  ) => {
    const req = http().post('/api/v1/auth/reset-password');
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req.send({ password });
  };
  const login = (password: string) =>
    http()
      .post('/api/v1/auth/login')
      .send({ login: newUser.username, password });

  async function register() {
    const res = await http().post('/api/v1/users').send(newUser).expect(201);
    return {
      id: res.body.id as string,
      accessToken: res.body.accessToken as string,
      cookie: ([] as string[]).concat(res.headers['set-cookie'])[0],
    };
  }

  /** Registers, requests a code and exchanges it for a reset token. */
  async function resetToken() {
    const user = await register();
    await requestCode().expect(204);
    const res = await presentCode(lastCode()).expect(200);
    return { ...user, resetToken: res.body.resetToken as string };
  }

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    process.env.MONGODB_URI = mongo.getUri('crumbtrail-e2e');

    const { AppModule } = await import('../src/app.module.js');
    const { configureApp } = await import('../src/app.setup.js');
    const { MailService } = await import('../src/mail/mail.service.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MailService)
      .useValue({
        sendPasswordResetCode: async (email: string, code: string) => {
          sent.push({ email, code });
        },
        // Registration also sends a verification link, which these tests ignore.
        sendVerificationLink: async () => {},
      })
      .compile();
    app = configureApp(moduleRef.createNestApplication()) as typeof app;
    await app.init();
    connection = app.get<Connection>(getConnectionToken());
  });

  beforeEach(() => {
    sent = [];
  });

  afterEach(async () => {
    await Promise.all(
      ['users', 'refreshTokens', 'passwordResetCodes'].map((name) =>
        connection.collection(name).deleteMany({}),
      ),
    );
  });

  afterAll(async () => {
    await app?.close();
    await mongo?.stop();
  });

  describe('POST /auth/request-code', () => {
    it('emails a 6-digit code to an active user and stores only its HMAC', async () => {
      const { id } = await register();
      const res = await requestCode('JohnnyBoy@Example.com').expect(204);
      expect(res.text).toBe('');

      expect(sent).toHaveLength(1);
      expect(sent[0].email).toBe(newUser.email);
      expect(sent[0].code).toMatch(/^\d{6}$/);

      const records = await codes().find({ userId: id }).toArray();
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        codeValid: true,
        tokenValid: false,
        attemptsRemaining: 3,
      });
      expect(records[0].codeHash).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(records)).not.toContain(sent[0].code);
      const minutes =
        (records[0].expiresAt.getTime() - records[0].createdAt.getTime()) /
        60_000;
      expect(minutes).toBeCloseTo(15, 1);
    });

    it('answers the same for an unknown email and sends nothing', async () => {
      const res = await requestCode('nobody@example.com').expect(204);
      expect(res.text).toBe('');
      expect(sent).toHaveLength(0);
      expect(await codes().countDocuments()).toBe(0);
    });

    it('treats a deactivated account like an unknown email', async () => {
      const { id, accessToken } = await register();
      await http()
        .delete(`/api/v1/users/${id}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);
      await requestCode().expect(204);
      expect(sent).toHaveLength(0);
    });

    it('replaces the previous code, so only the newest one works', async () => {
      await register();
      await requestCode().expect(204);
      const first = lastCode();
      await requestCode().expect(204);
      const second = lastCode();

      expect(await codes().countDocuments()).toBe(1);
      if (first !== second) await presentCode(first).expect(400);
      await presentCode(second).expect(200);
    });

    it('rejects an invalid body with 400', async () => {
      await http().post('/api/v1/auth/request-code').send({}).expect(400);
      await requestCode('not-an-email').expect(400);
      await http()
        .post('/api/v1/auth/request-code')
        .send({ email: newUser.email, extra: 1 })
        .expect(400);
    });
  });

  describe('POST /auth/present-code', () => {
    it('exchanges the code for a reset token and spends the code', async () => {
      const { id } = await register();
      await requestCode().expect(204);
      const res = await presentCode(lastCode()).expect(200);

      expect(Object.keys(res.body).sort()).toEqual(['id', 'resetToken']);
      expect(res.body.id).toBe(id);
      const claims = new JwtService().decode(res.body.resetToken);
      expect(claims).toMatchObject({ sub: id, purpose: 'password_reset' });
      expect(claims.exp - claims.iat).toBe(300);
      const record = await codes().findOne({ userId: id });
      expect(claims.jti).toBe(record!._id);
      expect(record).toMatchObject({ codeValid: false, tokenValid: true });

      await presentCode(lastCode()).expect(400);
    });

    it('returns the same 400 for a wrong code, unknown email and no code', async () => {
      await register();
      await requestCode().expect(204);
      const wrong = lastCode() === '000000' ? '000001' : '000000';

      const bodies = [
        (await presentCode(wrong).expect(400)).body,
        (await presentCode(lastCode(), 'nobody@example.com').expect(400)).body,
      ];
      await codes().deleteMany({});
      bodies.push((await presentCode(lastCode()).expect(400)).body);
      bodies.push(
        (await http().post('/api/v1/auth/present-code').send({}).expect(400))
          .body,
      );
      expect(bodies[1]).toEqual(bodies[0]);
      expect(bodies[2]).toEqual(bodies[0]);
    });

    it('rejects an expired code', async () => {
      await register();
      await requestCode().expect(204);
      await codes().updateMany({}, { $set: { expiresAt: new Date(0) } });
      await presentCode(lastCode()).expect(400);
    });

    it('counts attempts and locks the code after 3 wrong ones', async () => {
      const { id } = await register();
      await requestCode().expect(204);
      const wrong = lastCode() === '000000' ? '000001' : '000000';

      await presentCode(wrong).expect(400);
      expect(await codes().findOne({ userId: id })).toMatchObject({
        attemptsRemaining: 2,
        codeValid: true,
      });
      await presentCode(wrong).expect(400);
      await presentCode(wrong).expect(400);
      expect(await codes().findOne({ userId: id })).toMatchObject({
        attemptsRemaining: 0,
        codeValid: false,
      });
      await presentCode(lastCode()).expect(400);
    });

    it('allows no more than 3 guesses between parallel requests', async () => {
      const { id } = await register();
      await requestCode().expect(204);
      const wrong = lastCode() === '000000' ? '000001' : '000000';
      const results = await Promise.all(
        Array.from({ length: 10 }, () => presentCode(wrong)),
      );
      expect(results.every((res) => res.status === 400)).toBe(true);
      expect(await codes().findOne({ userId: id })).toMatchObject({
        attemptsRemaining: 0,
        codeValid: false,
      });
    });

    it('rejects a malformed code with 400', async () => {
      await register();
      await presentCode('12345').expect(400);
      await presentCode('abcdef').expect(400);
      await presentCode('1234567').expect(400);
    });
  });

  describe('POST /auth/reset-password', () => {
    it('changes the password, ends every session and clears the cookie', async () => {
      const { cookie, id } = await resetToken();
      await login(newUser.password).expect(200);
      expect(
        await connection
          .collection('refreshTokens')
          .countDocuments({ userId: id }),
      ).toBe(2);

      const res = await resetPassword(await tokenFor(id)).expect(204);
      expect(res.text).toBe('');
      const cleared = ([] as string[])
        .concat(res.headers['set-cookie'])
        .find((header) => header.startsWith('crumbtrail_refresh='));
      expect(cleared).toMatch(/Expires=Thu, 01 Jan 1970|Max-Age=0/);

      expect(
        await connection
          .collection('refreshTokens')
          .countDocuments({ userId: id }),
      ).toBe(0);
      await http()
        .post('/api/v1/auth/refresh')
        .set('Cookie', cookie.split(';')[0])
        .expect(401);
      await login(newUser.password).expect(401);
      await login(NEW_PASSWORD).expect(200);
    });

    /** A fresh reset token for a user who already has one pending. */
    async function tokenFor(id: string) {
      const record = await codes().findOne({ userId: id });
      return new JwtService().signAsync(
        { sub: id, jti: record!._id, purpose: 'password_reset' },
        {
          secret: process.env.RESET_TOKEN_SECRET,
          expiresIn: 300,
        },
      );
    }

    it('accepts a reset token only once', async () => {
      const { resetToken: token } = await resetToken();
      await resetPassword(token).expect(204);
      await resetPassword(token, 'another-new-password').expect(401);
      await login(NEW_PASSWORD).expect(200);
    });

    it('lets only one of two parallel requests with the same token succeed', async () => {
      const { resetToken: token } = await resetToken();
      const results = await Promise.all([
        resetPassword(token, 'first-new-password'),
        resetPassword(token, 'second-new-password'),
      ]);
      expect(results.map((res) => res.status).sort((a, b) => a - b)).toEqual([
        204, 401,
      ]);
    });

    it('rejects a token replaced by a newer code request', async () => {
      const { resetToken: token } = await resetToken();
      await requestCode().expect(204);
      await resetPassword(token).expect(401);
      await login(newUser.password).expect(200);
    });

    it('rejects a missing, malformed, expired or wrongly signed token', async () => {
      const { id, resetToken: token, accessToken } = await resetToken();
      const jwt = new JwtService();
      const record = await codes().findOne({ userId: id });
      const claims = { sub: id, jti: record!._id, purpose: 'password_reset' };
      const secret = process.env.RESET_TOKEN_SECRET;

      await resetPassword(undefined).expect(401);
      await resetPassword('not-a-jwt').expect(401);
      await resetPassword(accessToken).expect(401);
      await resetPassword(
        await jwt.signAsync(claims, { secret, expiresIn: -10 }),
      ).expect(401);
      await resetPassword(
        await jwt.signAsync(claims, {
          secret: 'some-other-secret-that-is-32-characters',
          expiresIn: 300,
        }),
      ).expect(401);
      // Right secret, wrong purpose.
      await resetPassword(
        await jwt.signAsync(
          { ...claims, purpose: 'something_else' },
          { secret, expiresIn: 300 },
        ),
      ).expect(401);
      // A token the user holds is still good after all of that.
      await resetPassword(token).expect(204);
    });

    it('rejects a token for a user who was deactivated', async () => {
      const { id, resetToken: token, accessToken } = await resetToken();
      await http()
        .delete(`/api/v1/users/${id}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);
      await resetPassword(token).expect(401);
    });

    it('rejects an invalid password with 400 and keeps the token usable', async () => {
      const { resetToken: token } = await resetToken();
      await resetPassword(token, 'short').expect(400);
      await resetPassword(token, 'x'.repeat(129)).expect(400);
      await http()
        .post('/api/v1/auth/reset-password')
        .set('Authorization', `Bearer ${token}`)
        .send({})
        .expect(400);
      await resetPassword(token).expect(204);
    });

    it('rejects the current password with 400 and keeps the token usable', async () => {
      const { resetToken: token } = await resetToken();
      await resetPassword(token, newUser.password).expect(400);
      await resetPassword(token).expect(204);
    });
  });

  it('is not accepted as an access token on any other endpoint', async () => {
    const { resetToken: token } = await resetToken();
    await http()
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(401);
  });
});
