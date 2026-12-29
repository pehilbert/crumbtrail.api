import type { INestApplication } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { Connection } from 'mongoose';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';

describe('Rate limits (e2e)', () => {
  let mongo: MongoMemoryServer;
  let app: INestApplication<App>;
  let connection: Connection;

  const http = () => request(app.getHttpServer());
  const requestCode = () =>
    http().post('/api/v1/auth/request-code').send({ email: 'a@example.com' });
  const presentCode = () =>
    http()
      .post('/api/v1/auth/present-code')
      .send({ email: 'a@example.com', code: '123456' });

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    process.env.MONGODB_URI = mongo.getUri('crumbtrail-e2e');
    process.env.RATE_LIMIT_ENABLED = 'true';

    const { AppModule } = await import('../src/app.module.js');
    const { configureApp } = await import('../src/app.setup.js');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = configureApp(moduleRef.createNestApplication()) as typeof app;
    await app.init();
    connection = app.get<Connection>(getConnectionToken());
  });

  afterEach(async () => {
    await connection.collection('rateLimits').deleteMany({});
  });

  afterAll(async () => {
    await app?.close();
    await mongo?.stop();
  });

  it('allows one request-code per 30 seconds, then answers 429 with Retry-After', async () => {
    await requestCode().expect(204);
    const res = await requestCode().expect(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(res.headers['retry-after'])).toBeLessThanOrEqual(30);
    expect(res.body).toMatchObject({ statusCode: 429 });
  });

  it('starts a new window once the old one has passed', async () => {
    await requestCode().expect(204);
    await connection
      .collection('rateLimits')
      .updateMany({}, { $set: { resetAt: new Date(Date.now() - 1000) } });
    await requestCode().expect(204);
  });

  it('counts each endpoint separately and stores no IP address', async () => {
    await requestCode().expect(204);
    await presentCode().expect(400);
    const records = await connection.collection('rateLimits').find().toArray();
    expect(records).toHaveLength(2);
    expect(JSON.stringify(records)).not.toMatch(/127\.0\.0\.1|::1/);
  });

  it('limits present-code and reset-password to 10 per minute', async () => {
    for (let i = 0; i < 10; i++) await presentCode().expect(400);
    await presentCode().expect(429);

    const reset = () =>
      http()
        .post('/api/v1/auth/reset-password')
        .send({ password: 'whatever12' });
    for (let i = 0; i < 10; i++) await reset().expect(401);
    await reset().expect(429);
  });

  it('allows 120 searches a minute of each kind, apart from the default limit', async () => {
    // An empty body is rejected after the limit is counted, so no search index is needed.
    for (const path of ['/api/v1/recipes/search', '/api/v1/users/search']) {
      const search = () => http().post(path).send({});
      for (let i = 0; i < 120; i++) await search().expect(400);
      await search().expect(429);
    }
    await presentCode().expect(400);
    await http().get(`/api/v1/recipes/${randomUUID()}`).expect(404);
  });

  it('never lets parallel requests exceed the limit', async () => {
    const results = await Promise.all(
      Array.from({ length: 15 }, () => presentCode()),
    );
    const statuses = results.map((res) => res.status);
    expect(statuses.filter((status) => status === 400)).toHaveLength(10);
    expect(statuses.filter((status) => status === 429)).toHaveLength(5);
  });
});
