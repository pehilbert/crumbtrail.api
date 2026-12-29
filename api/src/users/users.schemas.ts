import { z } from 'zod';
import { toSearchWords } from './user-search.query.js';

export const userIdSchema = z.uuid({ error: 'id must be a valid GUID' });

const username = z
  .string()
  .trim()
  .min(3)
  .max(30)
  .regex(/^[A-Za-z0-9_.]+$/, {
    error: 'username may only contain letters, digits, "_" and "."',
  });

const password = z.string().min(8).max(128);
const email = z.string().trim().toLowerCase().pipe(z.email());
const name = z.string().trim().min(1).max(50);
const pronouns = z.string().trim().min(1).max(30).nullable();

export const createUserSchema = z
  .strictObject({
    username,
    password,
    email,
    firstName: name,
    lastName: name,
    pronouns: pronouns.optional().default(null),
  })
  .meta({ id: 'CreateUserRequest' });
export type CreateUserDto = z.infer<typeof createUserSchema>;

export const updateUserSchema = z
  .strictObject({
    username,
    firstName: name,
    lastName: name,
    pronouns,
  })
  .partial()
  .refine((body) => Object.keys(body).length > 0, {
    error: 'At least one field must be provided',
  })
  .meta({ id: 'UpdateUserRequest' });
export type UpdateUserDto = z.infer<typeof updateUserSchema>;

export const searchUsersSchema = z
  .strictObject({
    searchTerm: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .refine((term) => toSearchWords(term).length > 0, {
        error: 'searchTerm must contain something besides "@" and spaces',
      }),
    page: z.int().min(1).max(10_000).optional().default(1),
    pageSize: z.int().min(1).max(50).optional().default(20),
  })
  .meta({ id: 'SearchUsersRequest' });
export type SearchUsersDto = z.infer<typeof searchUsersSchema>;

/** Query parameters arrive as strings, so these are converted. */
export const userRecipesQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(10_000).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(50).optional().default(20),
});
export type UserRecipesQuery = z.infer<typeof userRecipesQuerySchema>;
