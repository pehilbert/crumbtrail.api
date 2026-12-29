import type { INestApplication } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import {
  MongoDBAtlasLocalContainer,
  type StartedMongoDBAtlasLocalContainer,
} from '@testcontainers/mongodb';
import type { Connection } from 'mongoose';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  backfillRecipeSearchFields,
  RECIPE_SEARCH_DEFINITION,
} from '../src/recipes/recipe-search.index.js';
import { syncSearchIndex } from '../src/search/search-index.js';

interface Account {
  id: string;
  username: string;
  auth: { Authorization: string };
}

/**
 * Runs against MongoDB's Atlas image, so Docker must be running:
 * mongodb-memory-server has no $search. The index trails writes slightly, so
 * assertions about results are retried.
 */
describe('Recipe search (e2e)', () => {
  let mongo: StartedMongoDBAtlasLocalContainer;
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

  async function search(
    body: string | Record<string, unknown>,
    viewer?: Account,
  ) {
    const res = await http()
      .post('/api/v1/recipes/search')
      .set(viewer?.auth ?? {})
      .send(typeof body === 'string' ? { searchTerm: body } : body)
      .expect(200);
    return res.body as {
      totalRecords: number;
      recipes: { id: string; title: string }[];
    } & Record<string, unknown>;
  }

  const titles = async (
    body: string | Record<string, unknown>,
    viewer?: Account,
  ) => (await search(body, viewer)).recipes.map((r) => r.title);

  const eventually = (assertion: () => Promise<void>) =>
    vi.waitFor(assertion, { timeout: 15_000, interval: 200 });

  beforeAll(async () => {
    mongo = await new MongoDBAtlasLocalContainer(
      'mongodb/mongodb-atlas-local:8',
    ).start();
    // Direct, because the replica set advertises a hostname that only resolves
    // inside the container.
    const uri = new URL(mongo.getDatabaseConnectionString('crumbtrail'));
    uri.searchParams.set('directConnection', 'true');
    process.env.MONGODB_URI = uri.href;

    const { AppModule } = await import('../src/app.module.js');
    const { configureApp } = await import('../src/app.setup.js');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = configureApp(moduleRef.createNestApplication()) as typeof app;
    await app.init();
    connection = app.get<Connection>(getConnectionToken());
    await syncSearchIndex(connection, RECIPE_SEARCH_DEFINITION);
  });

  afterEach(async () => {
    await connection.collection('recipes').deleteMany({});
    await connection.collection('users').deleteMany({});
  });

  afterAll(async () => {
    await app?.close();
    await mongo?.stop();
  });

  it('returns recipe cards and page information, without auth', async () => {
    const owner = await register();
    const id = await createRecipe(owner, 'Chocolate Chip Cookies', {
      description: 'Gooey and delicious',
      tags: ['dessert'],
      timeEstimateMinutes: 45,
    });
    await eventually(async () => {
      expect(await search('cookies')).toEqual({
        page: 1,
        pageStartRecord: 1,
        pageEndRecord: 1,
        pageRecords: 1,
        totalRecords: 1,
        recipes: [
          {
            id,
            author: { id: owner.id, username: owner.username },
            title: 'Chocolate Chip Cookies',
            description: 'Gooey and delicious',
            tags: ['dessert'],
            timeEstimateMinutes: 45,
          },
        ],
      });
    });
  });

  it('matches word forms, typos, unfinished words, tags and descriptions', async () => {
    const owner = await register();
    await createRecipe(owner, 'Chocolate Chip Cookies', {
      tags: ['dessert'],
      description: 'Gooey and delicious',
    });
    await createRecipe(owner, 'Beef Stew');
    await eventually(async () => {
      expect(await titles('stew')).toEqual(['Beef Stew']);
      expect(await titles('cookie')).toEqual(['Chocolate Chip Cookies']);
    });
    for (const term of [
      'CHOCOLATE',
      'choclate',
      'choc',
      'choc chi',
      'dessert',
      'dess',
      'gooey',
    ]) {
      expect(await titles(term), term).toEqual(['Chocolate Chip Cookies']);
    }
    expect(await titles('lasagna')).toEqual([]);
  });

  it('ranks title matches above tag matches above description matches', async () => {
    const owner = await register();
    await createRecipe(owner, 'Plain Loaf', { description: 'Has banana in.' });
    await createRecipe(owner, 'Sweet Loaf', { tags: ['banana'] });
    await createRecipe(owner, 'Banana Loaf');
    await eventually(async () => {
      expect(await titles('banana')).toEqual([
        'Banana Loaf',
        'Sweet Loaf',
        'Plain Loaf',
      ]);
    });
  });

  it('matches any of several words, best match first', async () => {
    const owner = await register();
    await createRecipe(owner, 'Rye Bread');
    await createRecipe(owner, 'Banana Bread');
    await eventually(async () => {
      expect(await titles('banana bread')).toEqual([
        'Banana Bread',
        'Rye Bread',
      ]);
    });
  });

  it('hides private and archived recipes from everyone', async () => {
    const owner = await register();
    const other = await register();
    await createRecipe(owner, 'Public Soup');
    await createRecipe(owner, 'Private Soup', { visibility: 'Private' });
    const archived = await createRecipe(owner, 'Archived Soup');
    const hidden = await createRecipe(owner, 'Later Private Soup');
    await eventually(async () => {
      expect((await search('soup')).totalRecords).toBe(3);
    });
    await http()
      .delete(`/api/v1/recipes/${archived}`)
      .set(owner.auth)
      .expect(200);
    await http()
      .patch(`/api/v1/recipes/${hidden}`)
      .set(owner.auth)
      .send({ visibility: 'Private' })
      .expect(200);
    await eventually(async () => {
      for (const viewer of [undefined, other]) {
        const results = await search('soup', viewer);
        expect(results.totalRecords).toBe(1);
        expect(results.recipes[0].title).toBe('Public Soup');
      }
    });
  });

  it("leaves out the caller's own recipes", async () => {
    const owner = await register();
    const other = await register();
    await createRecipe(owner, 'My Soup');
    await createRecipe(other, 'Their Soup');
    await eventually(async () => {
      expect((await search('soup')).totalRecords).toBe(2);
    });
    const results = await search('soup', owner);
    expect(results.recipes.map((r) => r.title)).toEqual(['Their Soup']);
    expect(results.totalRecords).toBe(1);
  });

  it('leaves out recipes of deactivated authors, in the total too', async () => {
    const owner = await register();
    const leaver = await register();
    await createRecipe(owner, 'Staying Soup');
    await createRecipe(leaver, 'Leaving Soup');
    await eventually(async () => {
      expect((await search('soup')).totalRecords).toBe(2);
    });
    await http()
      .delete(`/api/v1/users/${leaver.id}`)
      .set(leaver.auth)
      .expect(200);
    await eventually(async () => {
      const results = await search('soup');
      expect(results.totalRecords).toBe(1);
      expect(results.recipes.map((r) => r.title)).toEqual(['Staying Soup']);
    });
  });

  it('pages through equal matches newest first, without repeats', async () => {
    const owner = await register();
    for (const day of [1, 2, 3, 4, 5]) {
      const id = await createRecipe(owner, 'Soup', { description: `${day}` });
      await connection
        .collection('recipes')
        .updateOne(
          { _id: id as any },
          { $set: { publishedAt: new Date(`2026-01-0${day}T00:00:00Z`) } },
        );
    }
    const page = (n: number) =>
      search({ searchTerm: 'soup', page: n, pageSize: 2 });
    await eventually(async () => {
      const pages = [await page(1), await page(2), await page(3)];
      expect(
        pages.flatMap((p) => p.recipes.map((r: any) => r.description)),
      ).toEqual(['5', '4', '3', '2', '1']);
      expect(pages[2]).toMatchObject({
        page: 3,
        pageStartRecord: 5,
        pageEndRecord: 5,
        pageRecords: 1,
        totalRecords: 5,
      });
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

  it('finds older recipes once backfilled, and can sync the index again', async () => {
    const owner = await register();
    const leaver = await register();
    await createRecipe(owner, 'Old Soup');
    await createRecipe(leaver, 'Gone Soup');
    await connection
      .collection('recipes')
      .updateMany({}, { $unset: { visibility: '', authorActive: '' } });
    await connection
      .collection('users')
      .updateOne({ _id: leaver.id as any }, { $set: { active: false } });

    expect(await backfillRecipeSearchFields(connection)).toBeGreaterThan(0);
    expect(await backfillRecipeSearchFields(connection)).toBe(0);
    await syncSearchIndex(connection, RECIPE_SEARCH_DEFINITION);
    await eventually(async () => {
      expect(await titles('soup')).toEqual(['Old Soup']);
    });
  });

  it.each([
    ['a missing search term', {}],
    ['a blank search term', { searchTerm: '  ' }],
    ['a long search term', { searchTerm: 'a'.repeat(101) }],
    ['page 0', { searchTerm: 'soup', page: 0 }],
    ['a page size over 50', { searchTerm: 'soup', pageSize: 51 }],
    ['an unknown field', { searchTerm: 'soup', sort: 'new' }],
  ])('rejects %s with 400', async (_label, body) => {
    await http().post('/api/v1/recipes/search').send(body).expect(400);
  });

  it('rejects an invalid token with 401', async () => {
    await http()
      .post('/api/v1/recipes/search')
      .set('Authorization', 'Bearer nope')
      .send({ searchTerm: 'soup' })
      .expect(401);
  });
});
