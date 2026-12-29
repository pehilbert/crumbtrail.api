# Crumbtrail API

Backend for Crumbtrail, a recipe-sharing app. Built with NestJS 12 and MongoDB (through Mongoose). The Angular frontend lives in a separate project.

@api/AGENTS.md

## Repo layout

- `docs/` holds the design docs. They are the source of truth for what to build.
  - `high_level_design.md`: feature phases and which phase is current.
  - `model/*.txt`: data models.
  - `endpoints/*.txt`: endpoint contracts (request and response shapes, status codes).
  - `openapi.json`: the OpenAPI 3 spec, **generated from the code** (never edit by hand). It is the reference for API consumers such as the frontend repo's agents.
- `api/` holds the Nest app. Run all npm commands from `api/`.

## How to work on a feature

1. Read `high_level_design.md` and the model and endpoint docs for the feature.
2. Audit the design for the part being built, and bring questions or suggestions to the user before writing code.
3. When a decision changes the design, update `docs/` in the same change so the docs and code stay in sync.
4. Branch off `dev` (for example `feature/<name>`) and open the PR into `dev`. Don't commit until the user has reviewed the work.

## Commands (run in `api/`)

- `npm run start:dev`: needs MongoDB with Atlas Search (`docker compose up -d`, port 27018) and a `.env` file (see `.env.example`).
- `npm run search:sync`: prepares the database in `.env` for recipe and user search (backfills recipe fields, creates or updates both search indexes). Run it once per database, and again after changing `src/recipes/recipe-search.index.ts` or `src/users/user-search.index.ts`.
- `npm test`: unit tests (`*.spec.ts`, kept next to the source file).
- `npm run test:e2e`: e2e tests (`test/*.e2e-spec.ts`). They run against `mongodb-memory-server`, so no database is needed, except `recipe-search.e2e-spec.ts` and `user-search.e2e-spec.ts`, which start an Atlas Search container and need Docker running.
- `npm run openapi`: regenerates `docs/openapi.json`. Run it whenever routes, request schemas or views change, and commit the result; `npm run test:e2e` fails while the committed spec is stale.
- `npm run lint`, `npm run format`, `npx tsc --noEmit -p tsconfig.json`

## Code conventions

- **Folder per feature:** `src/<feature>/` contains:
  - `*.module.ts`, `*.controller.ts`, `*.service.ts`
  - `*.schema.ts`: Mongoose schema
  - `*.schemas.ts`: Zod request schemas, each body schema named with `.meta({ id: '<Name>Request' })`
  - `*.views.ts`: a Zod schema per response shape (named with `.meta({ id })`, type via `z.infer`) and the functions that map documents to it. Dates are ISO strings (`z.iso.datetime()`, `.toISOString()`).
- **Routes:** use `@Controller({ path, version: '1' })`, which serves `/api/v1/...`. The global prefix, versioning and validation pipe are set in `src/app.setup.ts`, which both `main.ts` and the e2e tests use.
- **Validation:** Zod with `@Body({ schema })` and `@Param('id', { schema })`. Use `z.strictObject` so unknown fields get a 400.
- **Auth:**
  - A global `AuthGuard` requires a bearer JWT on every route unless the route is marked `@Public()`.
  - `@OptionalAuth()` is for routes that allow anonymous callers but recognise a token: `@CurrentUser()` is then `User | undefined`, and an invalid token still gets a 401.
  - Get the caller with `@CurrentUser()`.
  - When a user tries to change something they don't own, return 403.
  - Rate limiting is MongoDB-backed so it holds across serverless instances (`@nestjs/throttler` is CommonJS and crashes on Vercel, so don't use it). `RateLimitModule` (imported once in `AppModule`) registers a global guard: every route gets `DEFAULT_RATE_LIMIT` (100/min per IP) from `src/rate-limit/`. Put `@RateLimit(authRateLimit('<name>'))` on endpoints that accept credentials (10/min), or `@RateLimit({ name, limit, windowMs })` for a custom limit. Counters are keyed by client IP (set `TRUST_PROXY` behind a proxy).
  - Sessions live in `src/sessions/` (`SessionsModule`): refresh tokens are random values stored as SHA-256 hashes in `refreshTokens`, rotated on every refresh, and sent only in the httpOnly cookie that `RefreshCookie` sets and clears. Anything that starts or ends sessions (login, registration, logout, deactivation) goes through `SessionsService`.
  - CORS and CSRF are configured in `configureApp` from `CORS_ORIGINS`. `enableCsrfProtection` rejects state-changing requests from untrusted browser origins, so a new frontend origin must be added there.
- **IDs:** GUID strings stored as Mongo `_id` (default `randomUUID()`), validated with `z.uuid()`.
- **Responses:** map documents through view functions (for example `toPublicProfile`). Never return `passwordHash`, which is `select: false` on the schema.
- **Soft deletes:** users use an `active` flag (deactivation); recipes use an `archived` flag (archiving, which may be reversible later). Lookups of live records filter on the flag. Recipes also carry `authorActive`, a copy of the author's `active` for search; change it through `RecipeAuthorsService.setActive` whenever `active` changes. Journal entries are hard-deleted.
- **Sub-entities:** journals live in `src/recipes/` as part of `RecipesModule`, since an entry only exists as part of a recipe and both sides need each other. Ownership of an entry is checked through its recipe (`RecipesService.getOwned`).
- **Recipe visibility:** private recipes return 404 (never 403) to everyone but the author. Read recipes through `RecipesService.getLive(id, viewer)` or `getOwned`, which enforce it. `SharedRecipesService` (exported by `RecipeAuthorsModule`, so `UsersModule` can use it) lists and counts what authors share with everyone.
- **Search:** `RecipeSearchService` and `UserSearchService` use Atlas Search (`$search`). Each index is defined in a `*-search.index.ts` file, and `syncSearchIndex` in `src/search/` creates or updates it. The indexes trail writes slightly, so tests retry assertions about results. Never add emails to the user index.
- **Pagination:** build paginated responses from `pageInfoShape` and `toPageInfo` in `src/pagination/`.
- **Uniqueness:** enforce with unique indexes, not check-then-insert. Translate Mongo duplicate key errors (code 11000) into a 409.
- **OpenAPI:** `@nestjs/swagger`, set up in `src/openapi/openapi.ts` and mounted by `configureApp` when `SWAGGER_ENABLED` is true (UI at `/api/docs`, JSON at `/api/docs-json`). Request bodies and params come from the Zod schemas automatically. On every route, add:
  - `@ApiTags` on the controller and `@ApiOperation({ summary, description })` on the handler.
  - The success response with its view schema, for example `@ApiOkResponse({ description, standardSchema: fullRecipeSchema })` (wrap in `z.array()` for lists).
  - `@ApiErrors(...)` with each documented error code, overriding the default description where the endpoint's meaning is specific.
  - Bearer auth applies to every operation by default; `@Public()` also marks the operation as needing no token.
  - Endpoints that set or clear the refresh cookie add `headers: SETS_REFRESH_COOKIE` (or `CLEARS_REFRESH_COOKIE`) to their success response; endpoints that read it add `@ApiCookieAuth(REFRESH_COOKIE_AUTH)`.
- **Config:** add every new environment variable to the schema in `src/config/env.ts` and to `.env.example`. Read values through `ConfigService<Env, true>`.

## Testing

- Every endpoint gets e2e tests for its success case and each documented error code.
- Postman: when endpoints change, update the **Crumbtrail API** collection in the user's Postman workspace through the Postman MCP. Use the **Crumbtrail Local** environment.
  - The collection is ordered so the Collection Runner can run it top to bottom: registration first, deactivation last.
  - Before uploading changes, run them against the app with newman.

## Status

Update this section as work lands.

- **Current phase:** Phase 0 (MVP).
- **Done:** users and auth (PR #1). Recipes and journals CRUD (PR #2, see `docs/endpoints/recipes.txt` and `docs/endpoints/journals.txt`). Swagger/OpenAPI with the committed spec at `docs/openapi.json` (PR #3). Refresh tokens, logout, CORS and CSRF protection (`feature/auth-refresh`, see `docs/endpoints/auth.txt`). Password reset and the mail service (`feat/password-reset`, see `docs/endpoints/password_reset.txt` and `docs/services/mail.txt`), with a MongoDB-backed `@RateLimit` in `src/rate-limit/`. Email verification (`feat/email-verification`, see `docs/endpoints/email_verification.txt`); the `emailVerified` flag is recorded but restricts nothing yet. Recipe visibility and search (`feature/recipe-search`, see `docs/endpoints/recipes.txt`), the first Phase 1 discovery feature. User search and the public list of a user's recipes (`feature/user-search`, see `docs/endpoints/users.txt`).
- **Not done yet:** nothing outstanding for Phase 0 on the API side.
- **Resolved design questions:** journals have no author field (always the recipe author); time estimates are whole minutes (`timeEstimateMinutes`).
- **Deferred:** pagination on `GET /recipes/me` and journal lists; un-archiving recipes; refresh tokens for native mobile clients (GitHub issue #4; needed for the Capacitor/Ionic port, not before);
