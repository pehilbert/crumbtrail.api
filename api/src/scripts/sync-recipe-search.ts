import mongoose from 'mongoose';
import {
  backfillRecipeSearchFields,
  syncRecipeSearchIndex,
} from '../recipes/recipe-search.index.js';

/**
 * Prepares the database in MONGODB_URI for recipe search: fills in missing
 * fields, then creates or updates the search index. Safe to repeat.
 */
const uri = process.env.MONGODB_URI;
if (!uri) throw new Error('MONGODB_URI is required');

const connection = await mongoose.createConnection(uri).asPromise();
try {
  console.log(
    `Preparing recipe search in "${connection.name}" on ${connection.host}`,
  );
  const updates = await backfillRecipeSearchFields(connection);
  console.log(`Backfill done (${updates} updates)`);
  await syncRecipeSearchIndex(connection);
  console.log('Search index is ready');
} finally {
  await connection.close();
}
