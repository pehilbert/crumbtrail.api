import mongoose from 'mongoose';
import {
  backfillRecipeSearchFields,
  RECIPE_SEARCH_DEFINITION,
} from '../recipes/recipe-search.index.js';
import { syncSearchIndex } from '../search/search-index.js';
import { USER_SEARCH_DEFINITION } from '../users/user-search.index.js';

/**
 * Prepares the database in MONGODB_URI for recipe and user search: fills in
 * missing recipe fields, then creates or updates the search indexes. Safe to
 * repeat.
 */
const uri = process.env.MONGODB_URI;
if (!uri) throw new Error('MONGODB_URI is required');

const connection = await mongoose.createConnection(uri).asPromise();
try {
  console.log(`Preparing search in "${connection.name}" on ${connection.host}`);
  const updates = await backfillRecipeSearchFields(connection);
  console.log(`Recipe backfill done (${updates} updates)`);
  for (const index of [RECIPE_SEARCH_DEFINITION, USER_SEARCH_DEFINITION]) {
    await syncSearchIndex(connection, index);
    console.log(`Search index "${index.name}" is ready`);
  }
} finally {
  await connection.close();
}
