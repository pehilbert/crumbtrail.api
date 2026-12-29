import type { INestApplication } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { Connection } from 'mongoose';
import request from 'supertest';
import type { App } from 'supertest/types.js';

const UNKNOWN_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

interface Account {
  id: string;
  username: string;
  auth: { Authorization: string };
}

describe('GET /api/v1/users/:id/recipes (e2e)', () => {
  let mongo: MongoMemoryServer;
  let app: INestApplication<App>;
  let connection: Connection;
  let userCount = 0;

  const http = () => request(app.getHttpServer());

  async function register(): Promise<Account> {
    userCount += 1;
    const username = `cook${userCount}`;
    const res = await http()
      .post('/api/v1/users')
      .send({
        username,
        password: 'password123',
        email: `${username}@example.com`,
        firstName: 'Test',
        lastName: 'Cook',
      })
      .expect(201);
    return {
      id: res.body.id,
      username,
      auth: { Authorization: `Bearer ${res.body.accessToken}` },
    };
  }

  async function createRecipe(
    owner: Account,
    title: string,
    overrides: Record<string, unknown> = {},
  ): Promise<string> {
    const res = await http()
      .post('/api/v1/recipes')
      .set(owner.auth)
      .send({
        title,
        ingredients: [{ ingredient: 'salt' }],
        steps: ['Cook it.'],
        ...overrides,
      })
      .expect(201);
    return res.body.id;
  }

  /** Changes a stored recipe directly, for values the API doesn't let you set. */
  const updateStored = (id: string, update: Record<string, unknown>) =>
    connection.collection('recipes').updateOne({ _id: id as any }, update);

  const titles = (res: request.Response): string[] =>
    res.body.recipes.map((recipe: { title: string }) => recipe.title);

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    process.env.MONGODB_URI = mongo.getUri('crumbtrail-e2e');

    // Imported after MONGODB_URI is set, since config is read at import time.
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
    await connection.collection('recipes').deleteMany({});
    await connection.collection('users').deleteMany({});
  });

  afterAll(async () => {
    await app?.close();
    await mongo?.stop();
  });

  it("returns a page of the user's recipe cards, without auth", async () => {
    const owner = await register();
    const id = await createRecipe(owner, 'Banana Bread', {
      description: 'Moist and dense.',
      tags: ['baking'],
      timeEstimateMinutes: 75,
    });
    await createRecipe(await register(), 'Someone Else’s Bread');
    const res = await http()
      .get(`/api/v1/users/${owner.id}/recipes`)
      .expect(200);
    expect(res.body).toEqual({
      page: 1,
      pageStartRecord: 1,
      pageEndRecord: 1,
      pageRecords: 1,
      totalRecords: 1,
      recipes: [
        {
          id,
          author: { id: owner.id, username: owner.username },
          title: 'Banana Bread',
          description: 'Moist and dense.',
          tags: ['baking'],
          timeEstimateMinutes: 75,
        },
      ],
    });
  });

  it('hides private and archived recipes from everyone, the author included', async () => {
    const owner = await register();
    await createRecipe(owner, 'Public');
    await createRecipe(owner, 'Private', { visibility: 'Private' });
    const archived = await createRecipe(owner, 'Archived');
    await http()
      .delete(`/api/v1/recipes/${archived}`)
      .set(owner.auth)
      .expect(200);
    for (const headers of [{}, owner.auth, (await register()).auth]) {
      const res = await http()
        .get(`/api/v1/users/${owner.id}/recipes`)
        .set(headers)
        .expect(200);
      expect(titles(res)).toEqual(['Public']);
      expect(res.body.totalRecords).toBe(1);
    }
  });

  it('includes recipes from before visibility existed', async () => {
    const owner = await register();
    const id = await createRecipe(owner, 'Old');
    await updateStored(id, { $unset: { visibility: '' } });
    const res = await http()
      .get(`/api/v1/users/${owner.id}/recipes`)
      .expect(200);
    expect(titles(res)).toEqual(['Old']);
    expect(res.body.totalRecords).toBe(1);
  });

  it('pages newest first, with equal dates in a stable order', async () => {
    const owner = await register();
    const sameDay: string[] = [];
    for (const [title, day] of [
      ['A', 1],
      ['B', 3],
      ['C', 2],
      ['D', 2],
      ['E', 2],
    ] as const) {
      const id = await createRecipe(owner, title);
      if (day === 2) sameDay.push(id);
      await updateStored(id, {
        $set: { publishedAt: new Date(`2026-01-0${day}T00:00:00Z`) },
      });
    }
    const page = async (n: number) =>
      (
        await http()
          .get(`/api/v1/users/${owner.id}/recipes`)
          .query({ page: n, pageSize: 2 })
          .expect(200)
      ).body;
    const pages = [await page(1), await page(2), await page(3)];
    const recipes = pages.flatMap((p) => p.recipes);
    expect(recipes[0].title).toBe('B');
    expect(recipes.slice(1, 4).map((r) => r.id)).toEqual(sameDay.sort());
    expect(recipes[4].title).toBe('A');
    expect(pages[2]).toMatchObject({
      page: 3,
      pageStartRecord: 5,
      pageEndRecord: 5,
      pageRecords: 1,
      totalRecords: 5,
    });
    expect(await page(4)).toEqual({
      page: 4,
      pageStartRecord: 0,
      pageEndRecord: 0,
      pageRecords: 0,
      totalRecords: 5,
      recipes: [],
    });
  });

  it('returns an empty page for a user who shares nothing', async () => {
    const owner = await register();
    const res = await http()
      .get(`/api/v1/users/${owner.id}/recipes`)
      .expect(200);
    expect(res.body).toEqual({
      page: 1,
      pageStartRecord: 0,
      pageEndRecord: 0,
      pageRecords: 0,
      totalRecords: 0,
      recipes: [],
    });
  });

  it.each([
    'page=0',
    'page=10001',
    'page=1.5',
    'page=two',
    'page=',
    'page=1&page=2',
    'pageSize=0',
    'pageSize=51',
    'sort=new',
  ])('rejects ?%s with 400', async (query) => {
    const owner = await register();
    await http().get(`/api/v1/users/${owner.id}/recipes?${query}`).expect(400);
  });

  it('accepts the largest page and page size', async () => {
    const owner = await register();
    await http()
      .get(`/api/v1/users/${owner.id}/recipes?page=10000&pageSize=50`)
      .expect(200);
  });

  it('rejects an ID that is not a GUID with 400', async () => {
    await http().get('/api/v1/users/nope/recipes').expect(400);
  });

  it('returns 404 for missing and deactivated users', async () => {
    await http().get(`/api/v1/users/${UNKNOWN_ID}/recipes`).expect(404);
    const leaver = await register();
    await createRecipe(leaver, 'Gone');
    await http()
      .delete(`/api/v1/users/${leaver.id}`)
      .set(leaver.auth)
      .expect(200);
    await http().get(`/api/v1/users/${leaver.id}/recipes`).expect(404);
  });
});
