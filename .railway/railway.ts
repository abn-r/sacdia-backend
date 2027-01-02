// Railway Infrastructure as Code for sacdia-backend.
// https://docs.railway.com/infrastructure-as-code
//
// Railway does not read this file on deploy. It is applied by hand with the
// Railway CLI (5.42.1 or newer) from a directory linked to the project and to
// ONE environment:
//
//   railway config plan     # preview the diff, changes nothing
//   railway config apply    # apply it, asks before anything destructive
//
// The project has two environments. `production` deploys the `main` branch,
// every other environment (preproduction, used for QA) deploys `preproduction`.
// Run plan/apply once per environment.
//
// This file is the `api` partial. sacdia-admin holds the `admin` partial of the
// same project in its own .railway/railway.ts. A resource belongs to the
// partial that first applies it, so never declare the panel here.
//
// Migrations run in the pre-deploy command: after the build and before the new
// release takes traffic, while the previous release is still serving. Every
// migration must therefore stay backwards compatible with the code currently
// running (expand/contract, no destructive change in the same release). Never
// replace it with `prisma db push`.
//
// Autodeploy itself is switched on per service in the dashboard. It needs a
// project member whose Railway account is connected to a GitHub account with
// access to this repository; without one, merges do not deploy.
//
// Secrets are set in the Railway dashboard, never in this file. `preserve()`
// declares that the variable exists and keeps whatever value Railway holds.
// Variables matched by `ignore` are left alone. Anything else found on the
// service shows up in the plan as a removal, so a new variable family needs a
// line here. The catalog of names is src/config/env.validation.ts.
import {
  defineRailway,
  github,
  preserve,
  project,
  redis,
  service,
} from 'railway/iac';

export const partial = 'api';

// US East (Virginia), next to the Neon database.
const REGION = 'us-east4-eqdc4a';

export default defineRailway((ctx) => {
  const production = ctx.isEnvironment('production');

  // Cache, throttler, locks and BullMQ. Each environment gets its own instance.
  const cache = redis('redis', { region: REGION });

  const api = service('api', {
    source: github('abn-r/sacdia-backend', {
      branch: production ? 'main' : 'preproduction',
      // "Wait for CI": a commit deploys only after its GitHub Actions pass.
      checkSuites: true,
    }),
    build: {
      builder: 'RAILPACK',
      // `pnpm run build` runs `prisma generate` first (prebuild script).
      buildCommand: 'NODE_OPTIONS=--max-old-space-size=4096 pnpm run build',
    },
    // prisma.config.ts reads DATABASE_DIRECT_URL (non-pooler), then DATABASE_URL.
    preDeploy: 'node_modules/.bin/prisma migrate deploy',
    start: 'node dist/src/main.js',
    healthcheck: '/api/v1/health',
    // `deploy.region` is accepted but Railway ignores it on services.
    regions: { [REGION]: 1 },
    deploy: {
      // SIGTERM -> SIGKILL window. The OCR worker drains its in-flight job on
      // shutdown and a Vision call can take ~40 s.
      drainingSeconds: 90,
    },
    env: {
      NODE_ENV: 'production',
      TRUST_PROXY_HOPS: '1',
      SWAGGER_ENABLED: 'false',
      AUTH_REJECT_SNAKE_CASE: 'true',
      // Presentation and reminder mail also stays off unless EMAIL_ENABLED=true.
      INVESTITURE_EMAIL_ENABLED: 'false',
      // Private network URL of the Redis declared above.
      REDIS_URL: cache.env.REDIS_URL,
      ALLOWED_ORIGINS: preserve(),
      DATABASE_URL: preserve(),
      DATABASE_DIRECT_URL: preserve(),
      BETTER_AUTH_SECRET: preserve(),
      QR_JWT_SECRET: preserve(),
      ADMIN_PROXY_SECRET: preserve(),
      TOTP_ENCRYPTION_KEY: preserve(),
      OCR_MODE: preserve(),
    },
  });

  return project('sacdia', {
    resources: [api, cache],
    variables: {
      // Optional and feature variables, managed in the dashboard.
      ignore: [
        'ADMIN_PANEL_URL',
        'APPLE_*',
        'AUDIT_*',
        'AUTH_BLACKLIST_*',
        'BETTER_AUTH_BASE_URL',
        'BOOTSTRAP_SECRET',
        'BULLMQ_*',
        'CACHE_*',
        'CERTIFICATE_IMPORT_*',
        'DATABASE_APPLICATION_NAME',
        'EMAIL_ENABLED',
        'FAMILY_*',
        'FIREBASE_*',
        'FRONTEND_URL',
        'GOOGLE_*',
        'LOG_*',
        'OCR_PROXY_*',
        'POSTHOG_*',
        'PRISMA_POOL_*',
        'PROCESS_MEMORY_*',
        'R2_*',
        'RAILPACK_*',
        'REDIS_BOOT_OPTIONAL',
        'REQUEST_TIMEOUT_MS',
        'RESEND_*',
        'SENTRY_*',
        'THROTTLER_*',
      ],
    },
  });
});
