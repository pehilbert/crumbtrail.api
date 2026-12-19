import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // The first run downloads a MongoDB binary for mongodb-memory-server.
    hookTimeout: 300_000,
    env: {
      OBSERVE_ENABLED: 'false',
      RATE_LIMIT_ENABLED: 'false',
      RESET_CODE_SECRET: 'e2e-reset-code-secret-at-least-32-chars',
      RESET_TOKEN_SECRET: 'e2e-reset-token-secret-at-least-32-chars',
      JWT_SECRET: 'e2e-test-secret-that-is-at-least-32-chars',
      JWT_EXPIRES_IN: '1h',
      CORS_ORIGINS: 'http://localhost:4200',
      // Pinned so a developer's local .env can't change the cookie attributes the tests assert.
      REFRESH_COOKIE_SECURE: 'true',
      REFRESH_COOKIE_SAME_SITE: 'strict',
    },
  },
});
