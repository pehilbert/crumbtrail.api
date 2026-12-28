import type { Connection } from 'mongoose';

export const RECIPE_SEARCH_INDEX = 'recipeSearch';

/** English word forms ("cookies" finds "cookie"). */
const stemmed = { type: 'string', analyzer: 'lucene.english' };
/** Whole words as written. Typos are matched against these, since stemming distorts misspelled words. */
const exact = { type: 'string', analyzer: 'lucene.standard' };
/** The first letters of each word, for results while typing. */
const prefixes = {
  type: 'autocomplete',
  tokenization: 'edgeGram',
  minGrams: 2,
  maxGrams: 15,
  foldDiacritics: true,
};
const searchable = { ...stemmed, multi: { exact } };

/** Atlas Search index on the recipes collection. Run `npm run search:sync` after changing it. */
export const RECIPE_SEARCH_DEFINITION = {
  mappings: {
    dynamic: false,
    fields: {
      title: [searchable, prefixes],
      tags: [searchable, prefixes],
      description: searchable,
      archived: { type: 'boolean' },
      authorActive: { type: 'boolean' },
      visibility: { type: 'token' },
      authorId: { type: 'token' },
      publishedAt: { type: 'date' },
      _id: { type: 'token' },
    },
  },
};

/**
 * Fills in the fields search filters on, for recipes that predate them, and
 * corrects any `authorActive` that no longer matches the user. Safe to repeat.
 */
export async function backfillRecipeSearchFields(
  connection: Connection,
): Promise<number> {
  const recipes = connection.collection('recipes');
  const inactive = await connection
    .collection('users')
    .distinct('_id', { active: false });
  const results = await Promise.all([
    recipes.updateMany(
      { visibility: { $exists: false } },
      { $set: { visibility: 'Public' } },
    ),
    recipes.updateMany(
      { authorId: { $in: inactive }, authorActive: { $ne: false } },
      { $set: { authorActive: false } },
    ),
    recipes.updateMany(
      { authorId: { $nin: inactive }, authorActive: { $ne: true } },
      { $set: { authorActive: true } },
    ),
  ]);
  return results.reduce((sum, result) => sum + result.modifiedCount, 0);
}

interface SearchIndexStatus {
  id: string;
  name: string;
  status: string;
  queryable: boolean;
}

/**
 * Creates the search index, or updates it to the current definition, and waits
 * until it is ready to use.
 */
export async function syncRecipeSearchIndex(
  connection: Connection,
  timeoutMs = 300_000,
): Promise<void> {
  // An index can't be created on a collection that doesn't exist yet.
  const existing = await connection.listCollections();
  if (!existing.some(({ name }) => name === 'recipes')) {
    await connection.createCollection('recipes');
  }

  const recipes = connection.collection('recipes');
  const find = async () => {
    const [index] = await recipes
      .listSearchIndexes(RECIPE_SEARCH_INDEX)
      .toArray();
    return index as unknown as SearchIndexStatus | undefined;
  };

  if (await find()) {
    await recipes.updateSearchIndex(
      RECIPE_SEARCH_INDEX,
      RECIPE_SEARCH_DEFINITION,
    );
  } else {
    await recipes.createSearchIndex({
      name: RECIPE_SEARCH_INDEX,
      definition: RECIPE_SEARCH_DEFINITION,
    });
  }

  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const index = await find();
    if (index?.status === 'READY' && index.queryable) return;
    if (index?.status === 'FAILED') {
      throw new Error('The recipe search index failed to build');
    }
    if (Date.now() > deadline) {
      throw new Error(
        `The recipe search index is not ready yet (status: ${index?.status ?? 'unknown'})`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}
