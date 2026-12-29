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
import { syncSearchIndex } from '../src/search/search-index.js';
import { USER_SEARCH_DEFINITION } from '../src/users/user-search.index.js';

interface Account {
  id: string;
  auth: { Authorization: string };
}

/**
 * Runs against MongoDB's Atlas image, so Docker must be running:
 * mongodb-memory-server has no $search. The index trails writes slightly, so
 * assertions about results are retried.
 */
describe('User search (e2e)', () => {
  let mongo: StartedMongoDBAtlasLocalContainer;
  let app: INestApplication<App>;
  let connection: Connection;

  const http = () => request(app.getHttpServer());

  /** The email never resembles the username, so tests notice if it is searched. */
  let emailCount = 0;
  async function register(
    username: string,
    firstName: string,
    lastName: string,
    pronouns: string | null = null,
  ): Promise<Account> {
    emailCount += 1;
    const res = await http()
      .post('/api/v1/users')
      .send({
        username,
        password: 'password123',
        email: `secretmail${emailCount}@example.com`,
        firstName,
        lastName,
        pronouns,
      })
      .expect(201);
    return {
      id: res.body.id,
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
      .post('/api/v1/users/search')
      .set(viewer?.auth ?? {})
      .send(typeof body === 'string' ? { searchTerm: body } : body)
      .expect(200);
    return res.body as {
      totalRecords: number;
      users: { id: string; username: string }[];
    } & Record<string, unknown>;
  }

  const usernames = async (
    body: string | Record<string, unknown>,
    viewer?: Account,
  ) => (await search(body, viewer)).users.map((user) => user.username);

  const eventually = (assertion: () => Promise<void>) =>
    vi.waitFor(assertion, { timeout: 15_000, interval: 200 });

  /**
   * Waits until a search finds this many users. The total is checked too: it
   * also counts users of earlier tests until the index notices they are gone.
   */
  const indexed = (term: string, count: number) =>
    eventually(async () => {
      const { users, totalRecords } = await search(term);
      expect([users.length, totalRecords]).toEqual([count, count]);
    });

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
    await syncSearchIndex(connection, USER_SEARCH_DEFINITION);
  });

  afterEach(async () => {
    await connection.collection('recipes').deleteMany({});
    await connection.collection('users').deleteMany({});
  });

  afterAll(async () => {
    await app?.close();
    await mongo?.stop();
  });

  it('returns user cards and page information, without auth', async () => {
    const mina = await register('minaeats', 'Mina', 'Park', 'she/her');
    const recipe = await createRecipe(mina, 'Crispy Chili Oil Noodles');
    await eventually(async () => {
      expect(await search('mina')).toEqual({
        page: 1,
        pageStartRecord: 1,
        pageEndRecord: 1,
        pageRecords: 1,
        totalRecords: 1,
        users: [
          {
            id: mina.id,
            username: 'minaeats',
            firstName: 'Mina',
            lastName: 'Park',
            pronouns: 'she/her',
            recipeCount: 1,
            recentRecipes: [{ id: recipe, title: 'Crispy Chili Oil Noodles' }],
          },
        ],
      });
    });
  });

  it('ranks exact usernames, then whole names, then prefixes, then typos', async () => {
    // Registered worst first, with usernames that would sort the other way.
    await register('a_typo', 'Mona', 'Diaz');
    await register('b_prefix', 'Minako', 'Diaz');
    await register('c_both_names', 'Mina', 'Mina');
    await register('d_name', 'Mina', 'Diaz');
    await register('Mina', 'Zed', 'Diaz');
    await eventually(async () => {
      expect(await usernames('mina')).toEqual([
        'Mina',
        'c_both_names',
        'd_name',
        'b_prefix',
        'a_typo',
      ]);
    });
  });

  it('needs every word to match, in any order and any field', async () => {
    await register('minaeats', 'Mina', 'Park');
    await register('jpark', 'Joon', 'Park');
    await register('mlee', 'Mina', 'Lee');
    await indexed('park', 2);
    await indexed('mina', 2);
    for (const term of ['mina park', 'park mi', 'PARK  minaeats']) {
      expect(await usernames(term), term).toEqual(['minaeats']);
    }
    expect(await usernames('mina park joon')).toEqual([]);
  });

  it('keeps finding people while the next word is one letter long', async () => {
    await register('minaeats', 'Mina', 'Park');
    await register('mlee', 'Mina', 'Lee');
    await register('zzz', 'Mina', 'P');
    await indexed('mina', 3);
    // The letter is a whole name for one of them, who comes first.
    expect(await usernames('mina p')).toEqual(['zzz', 'minaeats', 'mlee']);
    expect(await usernames('mina pa')).toEqual(['minaeats']);
  });

  it('ignores a "@" at the start of a word', async () => {
    await register('minaeats', 'Mina', 'Park');
    await indexed('minaeats', 1);
    for (const term of ['@minaeats', '@@minaeats', '@mina @park', 'park @']) {
      expect(await usernames(term), term).toEqual(['minaeats']);
    }
  });

  it('allows typos only in words of 4 or more letters', async () => {
    await register('tess.k', 'Tess', 'Kowalski');
    await register('timbo', 'Tim', 'Jones');
    await indexed('kowalski', 1);
    await indexed('tim', 1);
    expect(await usernames('Kowalsky')).toEqual(['tess.k']);
    expect(await usernames('tom')).toEqual([]);
    expect(await usernames('kovalsky')).toEqual([]);
  });

  it('matches unfinished words from 2 letters, and never word forms', async () => {
    await register('someone', 'Baker', 'Woods');
    await indexed('baker', 1);
    for (const term of ['ba', 'bak', 'wo', 'some']) {
      expect(await usernames(term), term).toEqual(['someone']);
    }
    for (const term of ['b', 'baking', 'aker']) {
      expect(await usernames(term), term).toEqual([]);
    }
  });

  it('matches dotted, underscored and long usernames', async () => {
    const long = 'abcdefghijklmnopqrstuvwxyz_123';
    await register('tess.k', 'One', 'Diaz');
    await register('mina_eats', 'Two', 'Diaz');
    await register(long, 'Three', 'Diaz');
    await indexed('diaz', 3);
    for (const [term, username] of [
      ['tess.k', 'tess.k'],
      ['TESS.', 'tess.k'],
      ['mina_eats', 'mina_eats'],
      ['mina_e', 'mina_eats'],
      [long, long],
      [long.slice(0, 20), long],
      [long.slice(0, 29), long],
    ]) {
      expect(await usernames(term), term).toEqual([username]);
    }
    // Longer than a username can be, so not a prefix or a typo of one.
    expect(await usernames(`${long}45`)).toEqual([]);
  });

  it('ignores accents in names and in the search term', async () => {
    // 3 letters, so a typo can't explain a match.
    await register('plain', 'Zoe', 'Diaz');
    await register('accented', 'Zoë', 'Diaz');
    await register('jgarcia', 'José', 'García');
    await indexed('diaz', 2);
    await indexed('jgarcia', 1);
    for (const term of ['zoe', 'Zoë', 'ZOË', 'Zoe\u0308', 'zo']) {
      expect(await usernames(term), term).toEqual(['accented', 'plain']);
    }
    for (const term of ['jose', 'José', 'garcia']) {
      expect(await usernames(term), term).toEqual(['jgarcia']);
    }
  });

  it('matches names with hyphens and apostrophes', async () => {
    await register('picard', 'Jean-Luc', "O'Brien");
    await indexed('picard', 1);
    for (const term of ['jean-luc', 'luc', "o'brien", 'o’brien', 'jean-lu']) {
      expect(await usernames(term), term).toEqual(['picard']);
    }
    expect(await usernames('jean-max')).toEqual([]);
  });

  it.each(['.', '..', '-', '&', '*', '"', '🍕', '\u200b', '\u0000', 'mina .'])(
    'finds nothing for %j, without an error',
    async (term) => {
      expect(await search(term)).toMatchObject({ totalRecords: 0, users: [] });
    },
  );

  it('copes with as many words as fit', async () => {
    const words = Array.from(
      { length: 20 },
      (_, i) => `min${String.fromCharCode(97 + i)}`,
    ).join(' ');
    await search(words);
    await search(
      Array.from({ length: 50 }, (_, i) =>
        String.fromCodePoint(0x4e00 + i),
      ).join(' '),
    );
  });

  it('never searches or returns emails', async () => {
    await register('minaeats', 'Mina', 'Park');
    await indexed('mina', 1);
    for (const term of ['secretmail', `secretmail${emailCount}@example.com`]) {
      expect(await usernames(term), term).toEqual([]);
    }
    expect(JSON.stringify(await search('mina'))).not.toMatch(
      /email|password|argon2/i,
    );
  });

  it('leaves out the caller, in the total too', async () => {
    const me = await register('mina1', 'Mina', 'Park');
    await register('mina2', 'Mina', 'Lee');
    await indexed('mina', 2);
    const results = await search('mina', me);
    expect(results.users.map((user) => user.username)).toEqual(['mina2']);
    expect(results.totalRecords).toBe(1);
  });

  it('leaves out deactivated users, in the total too', async () => {
    const leaver = await register('mina1', 'Mina', 'Park');
    await register('mina2', 'Mina', 'Lee');
    await indexed('mina', 2);
    await http()
      .delete(`/api/v1/users/${leaver.id}`)
      .set(leaver.auth)
      .expect(200);
    // Right away, whether or not the index has caught up.
    expect(await usernames('mina')).toEqual(['mina2']);
    await indexed('mina', 1);
  });

  it('counts and previews only shared recipes, like the public profile', async () => {
    const mina = await register('mina1', 'Mina', 'Park');
    await register('mina2', 'Mina', 'Zhou');
    const ids: string[] = [];
    for (const day of [1, 2, 3, 4]) {
      const id = await createRecipe(mina, `Recipe ${day}`);
      ids.push(id);
      await connection.collection('recipes').updateOne(
        { _id: id as any },
        {
          $set: { publishedAt: new Date(`2026-01-0${day}T00:00:00Z`) },
          // As if created before visibility existed.
          ...(day === 4 && { $unset: { visibility: '' } }),
        },
      );
    }
    await createRecipe(mina, 'Private', { visibility: 'Private' });
    const archived = await createRecipe(mina, 'Archived');
    await http()
      .delete(`/api/v1/recipes/${archived}`)
      .set(mina.auth)
      .expect(200);

    await indexed('mina', 2);
    expect((await search('mina')).users).toMatchObject([
      {
        username: 'mina1',
        recipeCount: 4,
        recentRecipes: [
          { id: ids[3], title: 'Recipe 4' },
          { id: ids[2], title: 'Recipe 3' },
          { id: ids[1], title: 'Recipe 2' },
        ],
      },
      { username: 'mina2', recipeCount: 0, recentRecipes: [] },
    ]);
    const profile = await http()
      .get(`/api/v1/users/${mina.id}/recipes`)
      .expect(200);
    expect(profile.body.totalRecords).toBe(4);
  });

  it('pages through equal matches in a stable order, without repeats', async () => {
    for (const n of [3, 1, 5, 2, 4]) {
      await register(`cook${n}`, 'Mina', 'Park');
    }
    await indexed('mina', 5);
    const page = (n: number) =>
      search({ searchTerm: 'mina', page: n, pageSize: 2 });
    const pages = [await page(1), await page(2), await page(3)];
    expect(pages.flatMap((p) => p.users.map((u) => u.username))).toEqual([
      'cook1',
      'cook2',
      'cook3',
      'cook4',
      'cook5',
    ]);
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
      users: [],
    });
  });

  it('can sync the index again', async () => {
    await register('minaeats', 'Mina', 'Park');
    await syncSearchIndex(connection, USER_SEARCH_DEFINITION);
    await indexed('mina', 1);
  });

  it.each([
    ['a missing search term', {}],
    ['a blank search term', { searchTerm: '  ' }],
    ['a search term of only "@"', { searchTerm: '@ @@' }],
    ['a long search term', { searchTerm: 'a'.repeat(101) }],
    ['page 0', { searchTerm: 'mina', page: 0 }],
    ['a page over 10000', { searchTerm: 'mina', page: 10_001 }],
    ['a page size over 50', { searchTerm: 'mina', pageSize: 51 }],
    ['an unknown field', { searchTerm: 'mina', sort: 'new' }],
  ])('rejects %s with 400', async (_label, body) => {
    await http().post('/api/v1/users/search').send(body).expect(400);
  });

  it('rejects an invalid token with 401', async () => {
    await http()
      .post('/api/v1/users/search')
      .set('Authorization', 'Bearer nope')
      .send({ searchTerm: 'mina' })
      .expect(401);
  });
});
