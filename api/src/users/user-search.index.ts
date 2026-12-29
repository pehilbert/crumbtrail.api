import type { SearchIndex } from '../search/search-index.js';

export const USER_SEARCH_INDEX = 'userSearch';

/** Ignores case and accents, so "jose" finds "José" and the other way around. */
const folded = { type: 'icuFolding' };
/** The first letters of a word, up to the longest value the field allows. */
const prefixes = (maxGram: number) => ({
  type: 'edgeGram',
  minGram: 2,
  maxGram,
});

/** Usernames are one word, whatever "_" and "." they contain. */
const wholeUsername = {
  name: 'wholeUsername',
  tokenizer: { type: 'keyword' },
  tokenFilters: [folded],
};
const usernamePrefixes = {
  ...wholeUsername,
  name: 'usernamePrefixes',
  tokenFilters: [folded, prefixes(30)],
};
/** Names are split into words but, unlike recipe text, never stemmed. */
const nameWords = {
  name: 'nameWords',
  tokenizer: { type: 'standard' },
  tokenFilters: [folded],
};
const namePrefixes = {
  ...nameWords,
  name: 'namePrefixes',
  tokenFilters: [folded, prefixes(50)],
};

/** Whole words, plus their prefixes under "prefixes", for results while typing. */
const searchable = (whole: string, prefix: string) => ({
  type: 'string',
  analyzer: whole,
  multi: {
    // Only the stored side is cut into prefixes, not the search term.
    prefixes: { type: 'string', analyzer: prefix, searchAnalyzer: whole },
  },
});
const name = searchable(nameWords.name, namePrefixes.name);

/**
 * Atlas Search index on the users collection. Run `npm run search:sync` after
 * changing it. Never add email or passwordHash.
 */
export const USER_SEARCH_DEFINITION: SearchIndex = {
  collection: 'users',
  name: USER_SEARCH_INDEX,
  definition: {
    analyzers: [wholeUsername, usernamePrefixes, nameWords, namePrefixes],
    mappings: {
      dynamic: false,
      fields: {
        username: [
          searchable(wholeUsername.name, usernamePrefixes.name),
          // For sorting equal matches.
          { type: 'token', normalizer: 'lowercase' },
        ],
        firstName: name,
        lastName: name,
        active: { type: 'boolean' },
        _id: { type: 'token' },
      },
    },
  },
};
