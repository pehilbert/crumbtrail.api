import { termClauses, toSearchWords, wordClause } from './user-search.query.js';

describe('toSearchWords', () => {
  it.each([
    ['mina', ['mina']],
    ['  mina \t park ', ['mina', 'park']],
    ['@minaeats', ['minaeats']],
    ['@@mina @ park', ['mina', 'park']],
    ['mina@eats', ['mina@eats']],
    ['mina mina', ['mina']],
    ['Jose\u0301', ['José']],
    ['.', ['.']],
    [' @ @@ ', []],
  ])('splits %j into %j', (term, words) => {
    expect(toSearchWords(term)).toEqual(words);
  });
});

describe('termClauses', () => {
  it.each([
    ['mina park', 2, 0],
    ['mina p', 1, 1],
    ['p mina &', 1, 2],
    ['a b', 2, 0],
    ['a', 1, 0],
  ])('requires the longer words of %j', (term, must, should) => {
    const clauses = termClauses(term);
    expect(clauses.must).toHaveLength(must);
    expect(clauses.should).toHaveLength(should);
  });
});

describe('wordClause', () => {
  /** The fields a word may match with a typo. */
  const fuzzyPaths = (word: string) => {
    const { compound } = wordClause(word) as {
      compound: { should: { text: { path: unknown; fuzzy?: object } }[] };
    };
    return compound.should
      .filter(({ text }) => text.fuzzy)
      .map(({ text }) => text.path);
  };

  it('allows typos only in words of 4 or more letters', () => {
    expect(fuzzyPaths('tim')).toEqual([]);
    expect(fuzzyPaths('mina')).toEqual(['username', 'firstName', 'lastName']);
  });

  it('allows no typos in names when part of the word is short', () => {
    expect(fuzzyPaths('jean-luc')).toEqual(['username']);
    expect(fuzzyPaths('anna-lena')).toEqual([
      'username',
      'firstName',
      'lastName',
    ]);
  });

  it('requires at least one field to match', () => {
    expect(wordClause('mina')).toMatchObject({
      compound: { minimumShouldMatch: 1 },
    });
  });
});
