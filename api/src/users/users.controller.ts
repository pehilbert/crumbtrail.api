import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { type AccessToken, accessTokenSchema } from '../auth/auth.views.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { OptionalAuth } from '../auth/optional-auth.decorator.js';
import { Public } from '../auth/public.decorator.js';
import { RecipeAuthorsService } from '../recipes/recipe-authors.service.js';
import {
  type RecipePage,
  recipePageSchema,
  toRecipeCard,
  toRecipePage,
} from '../recipes/recipe.views.js';
import { SharedRecipesService } from '../recipes/shared-recipes.service.js';
import { RateLimit } from '../rate-limit/rate-limit.decorator.js';
import { authRateLimit } from '../rate-limit/rate-limit.service.js';
import {
  ApiErrors,
  CLEARS_REFRESH_COOKIE,
  SETS_REFRESH_COOKIE,
} from '../openapi/openapi.js';
import { TokenService } from '../security/token.service.js';
import { RefreshCookie } from '../sessions/refresh-cookie.js';
import { SessionsService } from '../sessions/sessions.service.js';
import { EmailVerificationService } from './email-verification.service.js';
import { UserSearchService } from './user-search.service.js';
import type { User } from './user.schema.js';
import {
  type DeactivatedUser,
  deactivatedUserSchema,
  type PrivateProfile,
  privateProfileSchema,
  type PublicProfile,
  publicProfileSchema,
  toPrivateProfile,
  toPublicProfile,
  type UserSearchResults,
  userSearchResultsSchema,
} from './user.views.js';
import {
  type CreateUserDto,
  createUserSchema,
  type SearchUsersDto,
  searchUsersSchema,
  type UpdateUserDto,
  updateUserSchema,
  userIdSchema,
  type UserRecipesQuery,
  userRecipesQuerySchema,
} from './users.schemas.js';
import { UsersService } from './users.service.js';

const NOT_FOUND = 'User does not exist or is deactivated';

// Its own, higher limit: search-as-you-type sends many requests.
const SEARCH_RATE_LIMIT = {
  name: 'user-search',
  limit: 120,
  windowMs: 60_000,
};

@ApiTags('users')
@Controller({ path: 'users', version: '1' })
export class UsersController {
  constructor(
    private readonly users: UsersService,
    private readonly tokens: TokenService,
    private readonly sessions: SessionsService,
    private readonly refreshCookie: RefreshCookie,
    private readonly emailVerification: EmailVerificationService,
    private readonly recipeAuthors: RecipeAuthorsService,
    private readonly sharedRecipes: SharedRecipesService,
    private readonly userSearch: UserSearchService,
  ) {}

  @Public()
  @RateLimit(authRateLimit('register'))
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Register a user',
    description:
      'Username and email must be unique (case-insensitive). Returns an access token and sets the refresh cookie, ' +
      'so the new user is logged in. Also emails them a verification link. Rate limited.',
  })
  @ApiCreatedResponse({
    description: 'Registered and logged in',
    standardSchema: accessTokenSchema,
    headers: SETS_REFRESH_COOKIE,
  })
  @ApiErrors(400, { 409: 'Username or email already taken' })
  async register(
    @Body({ schema: createUserSchema }) dto: CreateUserDto,
    @Res({ passthrough: true }) response: unknown,
  ): Promise<AccessToken> {
    const user = await this.users.create(dto);
    this.emailVerification.sendLinkInBackground(user);
    this.refreshCookie.set(response, await this.sessions.start(user._id));
    return { id: user._id, accessToken: await this.tokens.issue(user._id) };
  }

  // Declared before ':id' so "me" is not treated as an ID.
  @Get('me')
  @ApiOperation({ summary: 'Get my private profile' })
  @ApiOkResponse({
    description: 'The caller, including email',
    standardSchema: privateProfileSchema,
  })
  @ApiErrors(401)
  me(@CurrentUser() user: User): PrivateProfile {
    return toPrivateProfile(user);
  }

  @OptionalAuth()
  @RateLimit(SEARCH_RATE_LIMIT)
  @Post('search')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Search users',
    description:
      'Matches usernames, first names and last names, best match first, allowing for small typos and ' +
      'unfinished words. With several words, every word must match. A "@" at the start of a word is ignored. ' +
      'Emails are never searched. With a token, the caller is left out. New and changed users can take a few ' +
      'seconds to show up.',
  })
  @ApiOkResponse({
    description:
      'One page of results, each with the number of recipes the user has shared and the newest 3. A page ' +
      'past the end has no users, and 0 for its start, end and page counts.',
    standardSchema: userSearchResultsSchema,
  })
  @ApiErrors(
    { 400: 'Invalid body' },
    { 401: 'Invalid or expired token (no token is fine)' },
    { 429: 'More than 120 searches a minute from one IP' },
  )
  search(
    @CurrentUser() viewer: User | undefined,
    @Body({ schema: searchUsersSchema }) dto: SearchUsersDto,
  ): Promise<UserSearchResults> {
    return this.userSearch.search(dto, viewer);
  }

  @Public()
  @Get(':id')
  @ApiOperation({ summary: "Get a user's public profile" })
  @ApiOkResponse({
    description: 'The public profile',
    standardSchema: publicProfileSchema,
  })
  @ApiErrors({ 400: 'Invalid user ID (not a GUID)' }, { 404: NOT_FOUND })
  async findOne(
    @Param('id', { schema: userIdSchema }) id: string,
  ): Promise<PublicProfile> {
    const user = await this.users.findActiveById(id);
    if (!user) throw new NotFoundException('User not found');
    return toPublicProfile(user);
  }

  @Public()
  @Get(':id/recipes')
  @ApiOperation({
    summary: 'List the recipes a user has shared',
    description:
      'Newest first. Private and archived recipes are never included, not even for their author (use ' +
      'GET /api/v1/recipes/me for that).',
  })
  @ApiOkResponse({
    description:
      'One page of recipe cards. A page past the end has no recipes, and 0 for its start, end and page counts.',
    standardSchema: recipePageSchema,
  })
  @ApiErrors(
    { 400: 'Invalid user ID (not a GUID), page or pageSize' },
    { 404: NOT_FOUND },
  )
  async recipes(
    @Param('id', { schema: userIdSchema }) id: string,
    @Query({ schema: userRecipesQuerySchema }) query: UserRecipesQuery,
  ): Promise<RecipePage> {
    const author = await this.users.findActiveById(id);
    if (!author) throw new NotFoundException('User not found');
    const { recipes, total } = await this.sharedRecipes.list(id, query);
    return toRecipePage(
      recipes.map((recipe) => toRecipeCard(recipe, author)),
      query,
      total,
    );
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Update my profile',
    description:
      'Omitted fields are left unchanged; "pronouns": null clears pronouns. Only the user themselves may update.',
  })
  @ApiOkResponse({
    description: 'The updated private profile',
    standardSchema: privateProfileSchema,
  })
  @ApiErrors(
    { 400: 'Invalid ID, or invalid or empty body' },
    401,
    { 403: 'ID does not match the token user' },
    { 409: 'Username already taken' },
  )
  async update(
    @Param('id', { schema: userIdSchema }) id: string,
    @CurrentUser() currentUser: User,
    @Body({ schema: updateUserSchema }) dto: UpdateUserDto,
  ): Promise<PrivateProfile> {
    assertSelf(currentUser, id);
    const user = await this.users.update(id, dto);
    if (!user) throw new NotFoundException('User not found');
    return toPrivateProfile(user);
  }

  @Delete(':id')
  @ApiOperation({
    summary: 'Deactivate my account',
    description:
      'Soft delete. The username and email stay reserved, existing tokens stop working, every session ends ' +
      'and the refresh cookie is cleared.',
  })
  @ApiOkResponse({
    description: 'Deactivated',
    standardSchema: deactivatedUserSchema,
    headers: CLEARS_REFRESH_COOKIE,
  })
  @ApiErrors({ 400: 'Invalid user ID' }, 401, {
    403: 'ID does not match the token user',
  })
  async deactivate(
    @Param('id', { schema: userIdSchema }) id: string,
    @CurrentUser() currentUser: User,
    @Res({ passthrough: true }) response: unknown,
  ): Promise<DeactivatedUser> {
    assertSelf(currentUser, id);
    if (!(await this.users.deactivate(id))) {
      throw new NotFoundException('User not found');
    }
    await this.sessions.endAllForUser(id);
    await this.recipeAuthors.setActive(id, false);
    this.refreshCookie.clear(response);
    return { id, active: false };
  }
}

function assertSelf(currentUser: User, id: string): void {
  if (currentUser._id !== id) {
    throw new ForbiddenException('You can only modify your own account');
  }
}
