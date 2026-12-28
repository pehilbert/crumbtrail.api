import { applyDecorators, SetMetadata } from '@nestjs/common';
import { ApiExtension } from '@nestjs/swagger';
import { OPTIONAL_AUTH_EXTENSION } from '../openapi/openapi.js';

export const IS_OPTIONAL_AUTH_KEY = 'isOptionalAuth';

/**
 * Lets anonymous callers use a route that also recognises a bearer token.
 * @CurrentUser() is undefined when no token is sent; an invalid token gets a
 * 401 rather than being treated as anonymous.
 */
export const OptionalAuth = () =>
  applyDecorators(
    SetMetadata(IS_OPTIONAL_AUTH_KEY, true),
    ApiExtension(OPTIONAL_AUTH_EXTENSION, true),
  );
