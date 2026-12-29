import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, type PipelineStage } from 'mongoose';
import { SharedRecipesService } from '../recipes/shared-recipes.service.js';
import { USER_SEARCH_INDEX } from './user-search.index.js';
import { termClauses } from './user-search.query.js';
import { User } from './user.schema.js';
import {
  type UserCardFields,
  type UserSearchResults,
  toUserCard,
  toUserSearchResults,
} from './user.views.js';
import type { SearchUsersDto } from './users.schemas.js';

/** Searches users with Atlas Search ($search). */
@Injectable()
export class UserSearchService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    private readonly sharedRecipes: SharedRecipesService,
  ) {}

  /** Finds active users by username and name, best match first. The viewer is left out. */
  async search(
    { searchTerm, page, pageSize }: SearchUsersDto,
    viewer: User | undefined,
  ): Promise<UserSearchResults> {
    const operator = {
      index: USER_SEARCH_INDEX,
      compound: {
        filter: [{ equals: { path: 'active', value: true } }],
        mustNot: viewer ? [{ equals: { path: '_id', value: viewer._id } }] : [],
        ...termClauses(searchTerm),
      },
    };

    const [users, [meta]] = await Promise.all([
      this.userModel.aggregate<UserCardFields>([
        {
          $search: {
            ...operator,
            // The last two make the order of equal scores stable across pages.
            sort: { score: { $meta: 'searchScore' }, username: 1, _id: 1 },
          },
        } as unknown as PipelineStage,
        { $skip: (page - 1) * pageSize },
        { $limit: pageSize },
        // The index trails the database slightly, so a user deactivated a
        // moment ago can still turn up here.
        { $match: { active: true } },
        { $project: { username: 1, firstName: 1, lastName: 1, pronouns: 1 } },
      ]),
      this.userModel.aggregate<{ count: { total: number } }>([
        {
          $searchMeta: { ...operator, count: { type: 'total' } },
        } as unknown as PipelineStage,
      ]),
    ]);

    const summaries = await this.sharedRecipes.summarize(
      users.map((user) => user._id),
    );
    return toUserSearchResults(
      users.map((user) => toUserCard(user, summaries.get(user._id))),
      { page, pageSize },
      Number(meta?.count.total ?? 0),
    );
  }
}
