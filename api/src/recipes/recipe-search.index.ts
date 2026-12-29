import type { Connection } from 'mongoose';
import type { SearchIndex } from '../search/search-index.js';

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
export const RECIPE_SEARCH_DEFINITION: SearchIndex = {
  collection: 'recipes',
  name: RECIPE_SEARCH_INDEX,
  definition: {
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
