import { applyDecorators, type INestApplication } from '@nestjs/common';
import {
  ApiResponse,
  DocumentBuilder,
  type OpenAPIObject,
  SwaggerModule,
} from '@nestjs/swagger';
import { z } from 'zod';
import { REFRESH_COOKIE } from '../sessions/refresh-cookie.js';

/** Where the Swagger UI and the raw JSON document are served. */
export const DOCS_PATH = 'api/docs';
export const DOCS_JSON_PATH = 'api/docs-json';

/**
 * Marks an operation as public; `buildOpenApiDocument` turns it into
 * `security: []` unless the route declares its own (such as the refresh cookie).
 */
export const PUBLIC_EXTENSION = 'x-public';

/**
 * Marks an operation whose bearer token is optional; `buildOpenApiDocument`
 * turns it into `security: [{}, { bearer: [] }]`.
 */
export const OPTIONAL_AUTH_EXTENSION = 'x-optional-auth';

const BEARER = 'bearer';

/** Security scheme for the password reset token; use with `@ApiBearerAuth(RESET_TOKEN_AUTH)`. */
export const RESET_TOKEN_AUTH = 'resetToken';

/** Security scheme for the token in verification links; use with `@ApiBearerAuth(EMAIL_TOKEN_AUTH)`. */
export const EMAIL_TOKEN_AUTH = 'emailVerificationToken';

/** Security scheme for the refresh cookie; use with `@ApiCookieAuth(REFRESH_COOKIE_AUTH)`. */
export const REFRESH_COOKIE_AUTH = 'refreshCookie';

/** Response headers for endpoints that set or clear the refresh cookie. */
export const SETS_REFRESH_COOKIE = {
  'Set-Cookie': {
    description: `Sets the \`${REFRESH_COOKIE}\` httpOnly refresh cookie (Path=/api/v1/auth)`,
    schema: { type: 'string' as const },
  },
};
export const CLEARS_REFRESH_COOKIE = {
  'Set-Cookie': {
    description: `Clears the \`${REFRESH_COOKIE}\` refresh cookie`,
    schema: { type: 'string' as const },
  },
};

/** Nest's standard error body, shared by every error response. */
export const errorResponseSchema = z
  .object({
    statusCode: z.int(),
    message: z.union([z.string(), z.array(z.string())]),
    error: z.string().optional(),
  })
  .meta({ id: 'ErrorResponse' });

const DEFAULT_ERROR_DESCRIPTIONS = {
  400: 'Invalid request (bad ID or body)',
  401: 'Missing or invalid token',
  403: 'Not allowed to modify this resource',
  404: 'Not found',
  409: 'Conflicts with an existing value',
  429: 'Too many attempts',
} as const;

type ErrorStatus = keyof typeof DEFAULT_ERROR_DESCRIPTIONS;

/**
 * Documents an endpoint's error responses. Pass the statuses it can return,
 * optionally with an endpoint-specific description:
 * `@ApiErrors(400, 401, { 404: 'Recipe not found or archived' })`.
 */
export function ApiErrors(
  ...errors: (ErrorStatus | Partial<Record<ErrorStatus, string>>)[]
): MethodDecorator & ClassDecorator {
  const descriptions = new Map<ErrorStatus, string>();
  for (const entry of errors) {
    if (typeof entry === 'number') {
      descriptions.set(entry, DEFAULT_ERROR_DESCRIPTIONS[entry]);
    } else {
      for (const [status, description] of Object.entries(entry)) {
        descriptions.set(Number(status) as ErrorStatus, description);
      }
    }
  }
  return applyDecorators(
    ...[...descriptions].map(([status, description]) =>
      ApiResponse({ status, description, standardSchema: errorResponseSchema }),
    ),
  );
}

/**
 * Builds the OpenAPI document. Every operation requires the bearer token
 * unless it is marked @Public().
 */
export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('Crumbtrail API')
    .setDescription(
      'Backend for Crumbtrail, a recipe-sharing app. Send `Authorization: Bearer <accessToken>` ' +
        '(from POST /api/v1/users or /api/v1/auth/login) on every endpoint not marked as public. ' +
        'Where the token is optional, leave the header out to be anonymous: an invalid token still gets a 401. ' +
        'Access tokens are short-lived; browser clients renew them with POST /api/v1/auth/refresh, ' +
        `which reads the httpOnly \`${REFRESH_COOKIE}\` cookie (send credentials on the auth calls). ` +
        "Errors use Nest's standard shape (ErrorResponse).",
    )
    .setVersion('1')
    .addBearerAuth(
      { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      BEARER,
    )
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description:
          'Password reset token from POST /api/v1/auth/present-code. Access tokens are not accepted.',
      },
      RESET_TOKEN_AUTH,
    )
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description:
          'Token from the emailed verification link ("#token=..."). Access tokens are not accepted.',
      },
      EMAIL_TOKEN_AUTH,
    )
    .addCookieAuth(
      REFRESH_COOKIE,
      {
        type: 'apiKey',
        in: 'cookie',
        name: REFRESH_COOKIE,
        description:
          'Refresh token cookie set by login, registration and refresh. Browsers send it automatically.',
      },
      REFRESH_COOKIE_AUTH,
    )
    .addSecurityRequirements(BEARER)
    .build();

  const document = SwaggerModule.createDocument(app, config, {
    operationIdFactory: (controllerKey, methodKey) =>
      `${controllerKey.replace(/Controller$/, '')}_${methodKey}`,
  });

  for (const pathItem of Object.values(document.paths)) {
    for (const operation of Object.values(pathItem)) {
      if (
        operation &&
        typeof operation === 'object' &&
        PUBLIC_EXTENSION in operation
      ) {
        delete (operation as Record<string, unknown>)[PUBLIC_EXTENSION];
        // Keep a route-specific requirement such as the refresh cookie.
        (operation as { security?: unknown[] }).security ??= [];
      }
      if (
        operation &&
        typeof operation === 'object' &&
        OPTIONAL_AUTH_EXTENSION in operation
      ) {
        delete (operation as Record<string, unknown>)[OPTIONAL_AUTH_EXTENSION];
        (operation as { security?: unknown[] }).security = [
          {},
          { [BEARER]: [] },
        ];
      }
    }
  }
  return document;
}

/** Serves the Swagger UI at /api/docs and the JSON document at /api/docs-json. */
export function setupSwagger(app: INestApplication): void {
  SwaggerModule.setup(DOCS_PATH, app, () => buildOpenApiDocument(app), {
    jsonDocumentUrl: DOCS_JSON_PATH,
    customSiteTitle: 'Crumbtrail API docs',
  });
}
