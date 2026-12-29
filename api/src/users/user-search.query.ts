/** Shorter words are too close to too many others ("Tim", "Tom") to allow typos. */
const MIN_FUZZY_LENGTH = 4;

const NAMES = ['firstName', 'lastName'];
const FIELDS = ['username', ...NAMES];

/**
 * Fixed scores, so that a better kind of match always wins. A word adds up
 * every way it matches (an exact username is also a prefix and a "typo"), so
 * each score is higher than all the lower ones can reach together, in every
 * field: 3 typos < 1 prefix, 3 of both < 1 whole name, and so on.
 */
const SCORES = { username: 100, name: 20, prefix: 4, typo: 1 };

/** The words of a search term, without the "@" people put before usernames. */
export function toSearchWords(searchTerm: string): string[] {
  const words = searchTerm
    .normalize('NFC')
    .split(/\s+/)
    .map((word) => word.replace(/^@+/, ''))
    .filter((word) => word.length > 0);
  return [...new Set(words)];
}

/**
 * Every word has to match, except that a single letter next to longer words
 * only helps the ranking. The index has no one-letter prefixes, so otherwise
 * results would vanish at "mina p" on the way to "mina park".
 */
export function termClauses(searchTerm: string): {
  must: object[];
  should: object[];
} {
  const words = toSearchWords(searchTerm);
  const long = words.filter((word) => Array.from(word).length > 1);
  if (long.length === 0) return { must: words.map(wordClause), should: [] };
  return {
    must: long.map(wordClause),
    should: words.filter((word) => !long.includes(word)).map(wordClause),
  };
}

/** The ways one word can match a user. It has to match at least one of them. */
export function wordClause(word: string): object {
  const text = (path: string | object, score: number, options = {}) => ({
    text: {
      query: word,
      path,
      // A word like "Jean-Luc" is split in two, which must both match.
      matchCriteria: 'all',
      score: { constant: { value: score } },
      ...options,
    },
  });
  return {
    compound: {
      should: [
        text('username', SCORES.username),
        ...NAMES.map((path) => text(path, SCORES.name)),
        ...FIELDS.map((value) =>
          text({ value, multi: 'prefixes' }, SCORES.prefix),
        ),
        ...fuzzyFields(word).map((path) =>
          text(path, SCORES.typo, { fuzzy: { maxEdits: 1, prefixLength: 1 } }),
        ),
      ],
      minimumShouldMatch: 1,
    },
  };
}

/** The fields in which this word may have a typo. */
function fuzzyFields(word: string): string[] {
  const isLong = (text: string) => Array.from(text).length >= MIN_FUZZY_LENGTH;
  if (!isLong(word)) return [];
  // Names are matched part by part, so every part has to be long enough.
  const parts = word.split(/[^\p{L}\p{M}\p{N}'’]+/u).filter(Boolean);
  return parts.every(isLong) ? FIELDS : ['username'];
}
