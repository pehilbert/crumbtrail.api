import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, type PipelineStage } from 'mongoose';
import type { User } from '../users/user.schema.js';
import { UsersService } from '../users/users.service.js';
import { Recipe } from './recipe.schema.js';
import {
  type RecipeCardFields,
  type RecipeSearchResults,
  toRecipeCard,
  toRecipeSearchResults,
} from './recipe.views.js';
import { RECIPE_SEARCH_INDEX } from './recipe-search.index.js';
import type { SearchRecipesDto } from './recipes.schemas.js';

/** Shorter words are too close to too many others ("pie", "pig") to allow typos. */
const MIN_FUZZY_LENGTH = 4;

/** Searches recipes with Atlas Search ($search). */
@Injectable()
export class RecipeSearchService {
  constructor(
    @InjectModel(Recipe.name) private readonly recipeModel: Model<Recipe>,
    private readonly users: UsersService,
  ) {}

  /**
   * Finds public, live recipes by active authors, best match first. The
   * viewer's own recipes are left out.
   */
  async search(
    { searchTerm, page, pageSize }: SearchRecipesDto,
    viewer: User | undefined,
  ): Promise<RecipeSearchResults> {
    const operator = {
      index: RECIPE_SEARCH_INDEX,
      compound: {
        filter: [
          { equals: { path: 'archived', value: false } },
          { equals: { path: 'authorActive', value: true } },
          { equals: { path: 'visibility', value: 'Public' } },
        ],
        mustNot: viewer
          ? [{ equals: { path: 'authorId', value: viewer._id } }]
          : [],
        should: textClauses(searchTerm),
        minimumShouldMatch: 1,
      },
    };

    const [recipes, [meta]] = await Promise.all([
      this.recipeModel.aggregate<RecipeCardFields>([
        {
          $search: {
            ...operator,
            // The last two make the order of equal scores stable across pages.
            sort: {
              score: { $meta: 'searchScore' },
              publishedAt: -1,
              _id: 1,
            },
          },
        } as unknown as PipelineStage,
        { $skip: (page - 1) * pageSize },
        { $limit: pageSize },
        {
          $project: {
            authorId: 1,
            title: 1,
            description: 1,
            tags: 1,
            timeEstimateMinutes: 1,
          },
        },
      ]),
      this.recipeModel.aggregate<{ count: { total: number } }>([
        {
          $searchMeta: { ...operator, count: { type: 'total' } },
        } as unknown as PipelineStage,
      ]),
    ]);

    const authors = await this.users.findActiveByIds(
      recipes.map((recipe) => recipe.authorId),
    );
    // The index trails the database slightly, so an author deactivated a
    // moment ago can still turn up here.
    const cards = recipes.flatMap((recipe) => {
      const author = authors.get(recipe.authorId);
      return author ? [toRecipeCard(recipe, author)] : [];
    });
    return toRecipeSearchResults(
      cards,
      { page, pageSize },
      Number(meta?.count.total ?? 0),
    );
  }
}

/** Ways a recipe can match, weighted so that whole words in the title come first. */
function textClauses(query: string): object[] {
  const text = (path: string, boost: number) => ({
    text: { query, path, score: { boost: { value: boost } } },
  });
  const startsWith = (path: string, boost: number) => ({
    autocomplete: { query, path, score: { boost: { value: boost } } },
  });
  const clauses: object[] = [
    text('title', 10),
    text('tags', 5),
    text('description', 1),
    startsWith('title', 2),
    startsWith('tags', 1),
  ];

  const fuzzyWords = query
    .split(/\s+/)
    .filter((word) => word.length >= MIN_FUZZY_LENGTH);
  if (fuzzyWords.length > 0) {
    clauses.push({
      text: {
        query: fuzzyWords.join(' '),
        path: ['title', 'tags', 'description'].map((value) => ({
          value,
          multi: 'exact',
        })),
        fuzzy: { maxEdits: 1, prefixLength: 1 },
        score: { boost: { value: 0.5 } },
      },
    });
  }
  return clauses;
}
