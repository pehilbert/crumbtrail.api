import { z } from 'zod';
import {
  pageInfoShape,
  type PageRequest,
  toPageInfo,
} from '../pagination/pagination.js';
import type { SharedRecipesSummary } from '../recipes/shared-recipes.service.js';
import type { User } from './user.schema.js';

/** What anyone may see about a user. */
export const publicProfileSchema = z
  .object({
    id: z.uuid(),
    username: z.string(),
    firstName: z.string(),
    lastName: z.string(),
    pronouns: z.string().nullable(),
    joinDate: z.iso.datetime(),
    emailVerified: z.boolean(),
  })
  .meta({ id: 'PublicProfile' });
export type PublicProfile = z.infer<typeof publicProfileSchema>;

/** What a user may see about themselves. */
export const privateProfileSchema = publicProfileSchema
  .extend({ email: z.email() })
  .meta({ id: 'PrivateProfile' });
export type PrivateProfile = z.infer<typeof privateProfileSchema>;

/** One user search result: only what a user card needs. */
export const userCardSchema = publicProfileSchema
  .pick({
    id: true,
    username: true,
    firstName: true,
    lastName: true,
    pronouns: true,
  })
  .extend({
    recipeCount: z.int(),
    recentRecipes: z.array(
      z.object({ id: z.uuid(), title: z.string() }).meta({ id: 'RecipeLink' }),
    ),
  })
  .meta({ id: 'UserCard' });
export type UserCard = z.infer<typeof userCardSchema>;

/** POST /users/search. */
export const userSearchResultsSchema = z
  .object({ ...pageInfoShape, users: z.array(userCardSchema) })
  .meta({ id: 'UserSearchResults' });
export type UserSearchResults = z.infer<typeof userSearchResultsSchema>;

/** Response to DELETE /users/{id}. */
export const deactivatedUserSchema = z
  .object({ id: z.uuid(), active: z.literal(false) })
  .meta({ id: 'DeactivatedUser' });
export type DeactivatedUser = z.infer<typeof deactivatedUserSchema>;

export function toPublicProfile(user: User): PublicProfile {
  return {
    id: user._id,
    username: user.username,
    firstName: user.firstName,
    lastName: user.lastName,
    pronouns: user.pronouns ?? null,
    joinDate: user.joinDate.toISOString(),
    emailVerified: user.emailVerified ?? false,
  };
}

export function toPrivateProfile(user: User): PrivateProfile {
  return { ...toPublicProfile(user), email: user.email };
}

/** The fields of a user that a search result shows. */
export type UserCardFields = Pick<
  User,
  '_id' | 'username' | 'firstName' | 'lastName' | 'pronouns'
>;

/** `shared` is undefined for users who share no recipes. */
export function toUserCard(
  user: UserCardFields,
  shared: SharedRecipesSummary | undefined,
): UserCard {
  return {
    id: user._id,
    username: user.username,
    firstName: user.firstName,
    lastName: user.lastName,
    pronouns: user.pronouns ?? null,
    recipeCount: shared?.count ?? 0,
    recentRecipes: (shared?.recent ?? []).map(({ _id, title }) => ({
      id: _id,
      title,
    })),
  };
}

export function toUserSearchResults(
  users: UserCard[],
  request: PageRequest,
  totalRecords: number,
): UserSearchResults {
  return { ...toPageInfo(request, users.length, totalRecords), users };
}
