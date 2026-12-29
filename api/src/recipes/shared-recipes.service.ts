import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, type QueryFilter } from 'mongoose';
import type { PageRequest } from '../pagination/pagination.js';
import { Recipe } from './recipe.schema.js';
import type { RecipeCardFields } from './recipe.views.js';

/** How many recipes a user search result previews. */
const RECENT_RECIPES = 3;

/** Newest first. The ID makes the order of equal dates stable across pages. */
const NEWEST_FIRST = { publishedAt: -1, _id: 1 } as const;

/** What an author has shared: how many recipes, and the newest few. */
export interface SharedRecipesSummary {
  count: number;
  recent: Pick<Recipe, '_id' | 'title'>[];
}

/**
 * The recipes these authors share with everyone. Private is excluded by name
 * because a missing visibility means Public.
 */
const sharedBy = (authorIds: string[]) =>
  ({
    authorId: { $in: authorIds },
    archived: false,
    visibility: { $ne: 'Private' },
  }) satisfies QueryFilter<Recipe>;

/**
 * Reads the recipes authors share on their public profiles. It doesn't check
 * that the authors are active, so callers must.
 */
@Injectable()
export class SharedRecipesService {
  constructor(
    @InjectModel(Recipe.name) private readonly recipeModel: Model<Recipe>,
  ) {}

  /** One page of an author's shared recipes, newest first, and how many there are. */
  async list(
    authorId: string,
    { page, pageSize }: PageRequest,
  ): Promise<{ recipes: RecipeCardFields[]; total: number }> {
    const filter = sharedBy([authorId]);
    const [recipes, total] = await Promise.all([
      this.recipeModel
        .find(filter)
        .sort(NEWEST_FIRST)
        .skip((page - 1) * pageSize)
        .limit(pageSize)
        .select({
          authorId: 1,
          title: 1,
          description: 1,
          tags: 1,
          timeEstimateMinutes: 1,
        })
        .lean<RecipeCardFields[]>(),
      this.recipeModel.countDocuments(filter),
    ]);
    return { recipes, total };
  }

  /** Summaries keyed by author ID. Authors who share nothing are left out. */
  async summarize(
    authorIds: string[],
  ): Promise<Map<string, SharedRecipesSummary>> {
    if (authorIds.length === 0) return new Map();
    const summaries = await this.recipeModel.aggregate<
      SharedRecipesSummary & { _id: string }
    >([
      { $match: sharedBy(authorIds) },
      {
        $group: {
          _id: '$authorId',
          count: { $sum: 1 },
          recent: {
            $topN: {
              n: RECENT_RECIPES,
              sortBy: NEWEST_FIRST,
              output: { _id: '$_id', title: '$title' },
            },
          },
        },
      },
    ]);
    return new Map(
      summaries.map(({ _id, count, recent }) => [_id, { count, recent }]),
    );
  }
}
