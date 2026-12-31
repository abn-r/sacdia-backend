import * as Joi from 'joi';
import { isPlaceholderUrl } from './bullmq.config';
import {
  BULLMQ_DEFAULT_DRAIN_DELAY_SECONDS,
  BULLMQ_DEFAULT_STALLED_INTERVAL_MS,
  BULLMQ_WORKER_QUEUES,
  parseQueueList,
} from './bullmq-workers.config';
import { decodeOcrProxySecret } from './ocr-proxy-secret';
import { decodeTotpEncryptionKey } from '../common/crypto/totp-secret-cipher';

const OCR_PROXY_ENV_PATTERN = /^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$/;
const OCR_PROXY_KID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function assertRemoteOcrProxyUrl(value: string, helpers: Joi.CustomHelpers) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return helpers.error('any.invalid');
  }
  if (url.protocol === 'https:') return value;
  const parent = helpers.state.ancestors[0] as
    { NODE_ENV?: unknown } | undefined;
  if (
    parent?.NODE_ENV !== 'production' &&
    url.protocol === 'http:' &&
    url.hostname === '127.0.0.1'
  ) {
    return value;
  }
  return helpers.error('any.invalid');
}

function assertOcrProxySecret(value: string, helpers: Joi.CustomHelpers) {
  if (!decodeOcrProxySecret(value)) return helpers.error('any.invalid');
  return value.trim();
}

function assertTotpEncryptionKey(value: string, helpers: Joi.CustomHelpers) {
  if (!decodeTotpEncryptionKey(value)) return helpers.error('any.invalid');
  return value.trim();
}

const RESEND_API_KEY_PLACEHOLDER = 're_<api-key>';
const FROM_ADDRESS_PATTERN =
  /^(?:[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+|[^<>\r\n]+<[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+>)$/;

const resendApiKeySchema = Joi.string()
  .trim()
  .min(1)
  .invalid(RESEND_API_KEY_PLACEHOLDER)
  .when('EMAIL_ENABLED', {
    is: 'true',
    then: Joi.required(),
    otherwise: Joi.optional().allow(''),
  });

const resendFromEmailSchema = Joi.string()
  .trim()
  .pattern(FROM_ADDRESS_PATTERN)
  .when('EMAIL_ENABLED', {
    is: 'true',
    then: Joi.required(),
    otherwise: Joi.optional().allow(''),
  })
  .messages({
    'string.pattern.base':
      '{{#label}} must be an email or a display name followed by <email>',
  });

const redisUrlSchema = Joi.string()
  .trim()
  .uri({ scheme: ['redis', 'rediss'] })
  .custom((value: string, helpers) => {
    if (isPlaceholderUrl(value)) {
      return helpers.error('any.invalid');
    }
    return value;
  }, 'Redis URL placeholder validation')
  .when('EMAIL_ENABLED', {
    is: 'true',
    then: Joi.required(),
    otherwise: Joi.optional().allow(''),
  });

export const envValidationSchema = Joi.object({
  // Database (required)
  DATABASE_URL: Joi.string().uri().required(),
  DATABASE_DIRECT_URL: Joi.string().uri().optional(),
  DATABASE_APPLICATION_NAME: Joi.string()
    .trim()
    .max(63)
    .default('sacdia-backend'),
  PRISMA_POOL_MAX: Joi.number().integer().min(1).max(100).default(60),
  PRISMA_POOL_IDLE_TIMEOUT_MS: Joi.number()
    .integer()
    .positive()
    .default(300000),
  PRISMA_POOL_CONNECTION_TIMEOUT_MS: Joi.number()
    .integer()
    .positive()
    .default(15000),
  PRISMA_POOL_KEEP_ALIVE_INITIAL_DELAY_MS: Joi.number()
    .integer()
    .positive()
    .default(10000),

  // Better Auth (required)
  BETTER_AUTH_SECRET: Joi.string().min(32).required(),
  BETTER_AUTH_BASE_URL: Joi.string().uri().optional(),
  // AES-256-GCM key for TOTP secrets at rest: base64 of 32 random bytes
  // (openssl rand -base64 32). Required in production. Losing or changing it
  // locks every MFA user out.
  TOTP_ENCRYPTION_KEY: Joi.string()
    .trim()
    .custom(assertTotpEncryptionKey)
    .when('NODE_ENV', {
      is: 'production',
      then: Joi.required(),
      otherwise: Joi.optional().allow(''),
    })
    .messages({
      'any.required': 'TOTP_ENCRYPTION_KEY is required in production',
      'string.empty': 'TOTP_ENCRYPTION_KEY is required in production',
      'any.invalid':
        'TOTP_ENCRYPTION_KEY must be base64 of exactly 32 bytes (openssl rand -base64 32)',
    }),
  // QR member JWTs. Must not reuse BETTER_AUTH_SECRET — same key would
  // make a photographed card a valid API Bearer token.
  QR_JWT_SECRET: Joi.string()
    .min(32)
    .required()
    .invalid(Joi.ref('BETTER_AUTH_SECRET'))
    .messages({
      'any.invalid': 'QR_JWT_SECRET must be distinct from BETTER_AUTH_SECRET',
    }),

  // App
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),
  PORT: Joi.number().port().default(3000),
  // Express trust-proxy hop count. 0 = socket only (local). Production
  // default is 1 (Render). Never `true`. See resolveTrustProxyHops().
  TRUST_PROXY_HOPS: Joi.number().integer().min(0).max(5).optional(),
  DEV_LOCAL_FIELD_TIMEZONE_BOOTSTRAP: Joi.string()
    .valid('true', 'false')
    .when('NODE_ENV', { is: 'production', then: Joi.forbidden() })
    .optional(),
  FRONTEND_URL: Joi.string().uri().optional(),
  ADMIN_PANEL_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .when('INVESTITURE_EMAIL_ENABLED', {
      is: 'true',
      then: Joi.required(),
      otherwise: Joi.optional().allow(''),
    }),
  // CORS allowlist. Mandatory in production: without it the API would either
  // reject the real admin/app origins or silently run with a localhost list.
  ALLOWED_ORIGINS: Joi.string()
    .trim()
    .min(1)
    .when('NODE_ENV', {
      is: 'production',
      then: Joi.required(),
      otherwise: Joi.optional(),
    })
    .messages({
      'any.required':
        'ALLOWED_ORIGINS is required in production (comma-separated list of admin/app origins)',
    }),
  AUTH_REJECT_SNAKE_CASE: Joi.boolean().default(false),
  // Swagger UI is opt-in and must never be enabled in production: it exposes
  // the full OpenAPI surface at /api.
  SWAGGER_ENABLED: Joi.string()
    .valid('true', 'false')
    .when('NODE_ENV', {
      is: 'production',
      then: Joi.string().invalid('true').messages({
        'any.invalid': 'SWAGGER_ENABLED must be false in production',
      }),
    })
    .optional(),
  // Email feature flag — defaults to false (fail-safe: emails OFF unless explicitly enabled).
  // Checked as process.env.EMAIL_ENABLED === 'true' in auth.service.ts and better-auth.service.ts.
  EMAIL_ENABLED: Joi.string().valid('true', 'false').default('false'),
  // Investiture presentation and reminder mail. Off until the admin panel
  // route /investiture-requests/[requestId] exists. Does not gate auth mail
  // or the in-app result inbox.
  INVESTITURE_EMAIL_ENABLED: Joi.string()
    .valid('true', 'false')
    .default('false'),

  // Resend (transactional email transport)
  // API key and sender are required only while email delivery is enabled.
  RESEND_API_KEY: resendApiKeySchema,
  // Display name + sender address. Example: "SACDIA <contacto@sacdia.com>"
  RESEND_FROM_EMAIL: resendFromEmailSchema,
  // Reply-To address shown to recipients (e.g. contacto@sacdia.com)
  RESEND_REPLY_TO: Joi.string().email().allow('').optional(),
  REQUEST_TIMEOUT_MS: Joi.number().integer().positive().optional(),

  // Logging
  LOG_LEVEL: Joi.string().valid('debug', 'info', 'warn', 'error').optional(),
  LOG_PRETTY: Joi.boolean().optional(),
  LOG_PRETTY_IGNORE: Joi.string().optional(),
  // Minutes between 'Process memory' log lines (default 15). 0 disables the
  // interval but keeps the boot line. Skipped under NODE_ENV=test unless set.
  PROCESS_MEMORY_LOG_INTERVAL_MINUTES: Joi.number().integer().min(0).optional(),

  // Redis
  REDIS_URL: redisUrlSchema,
  CACHE_DEFAULT_TTL_MS: Joi.number().integer().positive().default(86400000),
  CACHE_REDIS_CONNECTION_TIMEOUT_MS: Joi.number()
    .integer()
    .positive()
    .default(5000),
  // false (default): a Redis outage during boot (cache probe / throttler
  // readiness) aborts startup in production. true: log an error and boot
  // anyway; the Redis-backed stores keep reconnecting in the background.
  // Runtime behaviour while Redis is down is governed by
  // AUTH_BLACKLIST_DEGRADED_MODE and THROTTLER_REDIS_FALLBACK.
  REDIS_BOOT_OPTIONAL: Joi.boolean().default(false),
  // What JwtStrategy does when the Redis token blacklist cannot be consulted:
  //  - db-session (default): verify the Better Auth session row named by the
  //    JWT `sid` claim in Postgres; tokens without `sid` get a 503.
  //  - reject: fail closed with 503 AUTH_REVOCATION_CHECK_UNAVAILABLE.
  //  - allow: accept the token (revoked tokens may work until they expire).
  AUTH_BLACKLIST_DEGRADED_MODE: Joi.string()
    .valid('db-session', 'reject', 'allow')
    .default('db-session'),

  // Rate limiting when Redis errors at runtime (boot-time readiness checks
  // are unaffected). THROTTLER_REDIS_FALLBACK:
  //  - closed (default): surface the Redis error as a 500; throttling is
  //    never bypassed.
  //  - memory: per-process in-memory counters with the same limits for the
  //    outage window (per instance, not shared).
  //  - open: let requests through unthrottled.
  // THROTTLER_FAIL_OPEN is the legacy boolean: true === 'open'. Precedence:
  // an explicit THROTTLER_REDIS_FALLBACK wins; when it is unset,
  // THROTTLER_FAIL_OPEN=true selects 'open', otherwise 'closed'. Combining
  // THROTTLER_FAIL_OPEN=true with closed/memory is contradictory and rejected.
  THROTTLER_REDIS_FALLBACK: Joi.any()
    .when('THROTTLER_FAIL_OPEN', {
      is: Joi.any().valid(true, 'true').required(),
      then: Joi.string().valid('open').messages({
        'any.only':
          'THROTTLER_REDIS_FALLBACK conflicts with THROTTLER_FAIL_OPEN=true (legacy alias of "open"); unset one of them or use THROTTLER_REDIS_FALLBACK=open',
      }),
      otherwise: Joi.string().valid('closed', 'memory', 'open'),
    })
    .optional(),
  THROTTLER_FAIL_OPEN: Joi.boolean().default(false),

  // Family profiles phase 3 feature flags (read through FamilyFeatureFlagsService).
  // Default false: the consent gate, pending-guardian mode and teen link codes are
  // NOT flagged; these only gate the new optional surfaces.
  // FAMILY_TEEN_LOGIN_ENABLED: guardian-enabled handle logins and the management endpoints.
  FAMILY_TEEN_LOGIN_ENABLED: Joi.boolean().default(false),
  // FAMILY_LINKED_DEVICE_ENABLED: QR pairing and device JWT authentication (3b).
  FAMILY_LINKED_DEVICE_ENABLED: Joi.boolean().default(false),
  // FAMILY_DIRECTOR_CREATE_MINOR_ENABLED: POST /club-sections/:id/dependents (3c).
  FAMILY_DIRECTOR_CREATE_MINOR_ENABLED: Joi.boolean().default(false),
  // FAMILY_MAJORITY_RELEASE_ENABLED: Phase 4 release of guardians at majority (cron + gate).
  FAMILY_MAJORITY_RELEASE_ENABLED: Joi.boolean().default(false),
  // FAMILY_MAJORITY_RELEASE_DRY_RUN: the release cron computes and logs only.
  FAMILY_MAJORITY_RELEASE_DRY_RUN: Joi.boolean().default(false),

  // Audit-log retention (daily cron, see src/audit-logs/audit-retention).
  // AUDIT_RETENTION_ENABLED: default false (destructive job, like the FAMILY_*
  // flags): exports rows without event_key older than AUDIT_RETENTION_MONTHS to
  // R2 and then deletes them. Rows with event_key (critical) are never deleted.
  AUDIT_RETENTION_ENABLED: Joi.boolean().default(false),
  // AUDIT_RETENTION_MONTHS: default 24. Not range-checked here on purpose: the
  // job treats an invalid or <= 0 value as "disabled" and logs a warning.
  AUDIT_RETENTION_MONTHS: Joi.number().default(24),
  // Private archive bucket of the exported rows. Optional at boot: without it
  // the retention job fails closed and deletes nothing.
  R2_BUCKET_AUDIT_ARCHIVE: Joi.string().optional(),
  R2_PUBLIC_URL_AUDIT_ARCHIVE: Joi.string().uri().optional(),
  R2_KEY_PREFIX_AUDIT_ARCHIVE: Joi.string().allow('').optional(),

  // BullMQ workers - idle Redis command budget (see bullmq-workers.config.ts).
  // Master switch: false creates no worker in this process (producers still
  // enqueue, nothing consumes). Default true.
  BULLMQ_WORKERS_ENABLED: Joi.boolean().default(true),
  // Comma-separated queue names whose worker is NOT created in this process.
  BULLMQ_DISABLED_QUEUES: Joi.string()
    .allow('')
    .custom((value: string, helpers) => {
      const unknown = parseQueueList(value).filter(
        (name) => !(BULLMQ_WORKER_QUEUES as readonly string[]).includes(name),
      );
      if (unknown.length > 0) {
        return helpers.message({
          custom: `{{#label}} contains unknown queue(s): ${unknown.join(', ')}. Valid: ${BULLMQ_WORKER_QUEUES.join(', ')}`,
        });
      }
      return value;
    }, 'BullMQ queue name list validation')
    .optional(),
  // Seconds an idle worker blocks waiting for a job. New jobs wake it
  // immediately (marker), so this only bounds idle polling cost.
  BULLMQ_WORKER_DRAIN_DELAY_SECONDS: Joi.number()
    .integer()
    .min(1)
    .max(300)
    .default(BULLMQ_DEFAULT_DRAIN_DELAY_SECONDS),
  // Interval of the stalled-jobs check. Crashed-worker jobs are recovered
  // within ~2x this value.
  BULLMQ_WORKER_STALLED_INTERVAL_MS: Joi.number()
    .integer()
    .min(30_000)
    .max(3_600_000)
    .default(BULLMQ_DEFAULT_STALLED_INTERVAL_MS),

  // Cloudflare R2
  R2_ACCOUNT_ID: Joi.string().optional(),
  R2_ACCESS_KEY_ID: Joi.string().optional(),
  R2_SECRET_ACCESS_KEY: Joi.string().optional(),
  R2_REGION: Joi.string().optional(),
  R2_SIGNED_URL_EXPIRES_SECONDS: Joi.number().integer().positive().optional(),

  R2_BUCKET_USER_PROFILES: Joi.string().optional(),
  R2_PUBLIC_URL_USER_PROFILES: Joi.string().uri().optional(),
  R2_KEY_PREFIX_USER_PROFILES: Joi.string().allow('').optional(),

  R2_BUCKET_USERS_HONORS: Joi.string().optional(),
  R2_PUBLIC_URL_USERS_HONORS: Joi.string().uri().optional(),
  R2_KEY_PREFIX_USERS_HONORS: Joi.string().allow('').optional(),

  R2_BUCKET_USERS_HONORS_CERT: Joi.string().optional(),
  R2_PUBLIC_URL_USERS_HONORS_CERT: Joi.string().uri().optional(),
  R2_KEY_PREFIX_USERS_HONORS_CERT: Joi.string().allow('').optional(),

  R2_BUCKET_ACTIVITIES_IMAGES: Joi.string().optional(),
  R2_PUBLIC_URL_ACTIVITIES_IMAGES: Joi.string().uri().optional(),
  R2_KEY_PREFIX_ACTIVITIES_IMAGES: Joi.string().allow('').optional(),

  R2_BUCKET_HONORS_IMAGES: Joi.string().optional(),
  R2_PUBLIC_URL_HONORS_IMAGES: Joi.string().uri().optional(),
  R2_KEY_PREFIX_HONORS_IMAGES: Joi.string().allow('').optional(),

  R2_BUCKET_HONORS_PDF: Joi.string().required(),
  R2_PUBLIC_URL_HONORS_PDF: Joi.string().uri().required(),
  R2_KEY_PREFIX_HONORS_PDF: Joi.string().allow('').optional(),

  R2_BUCKET_CLASSES_DOCUMENTS: Joi.string().optional(),
  R2_PUBLIC_URL_CLASSES_DOCUMENTS: Joi.string().uri().optional(),
  R2_KEY_PREFIX_CLASSES_DOCUMENTS: Joi.string().allow('').optional(),

  R2_BUCKET_EVIDENCE_FILES: Joi.string().required(),
  R2_PUBLIC_URL_EVIDENCE_FILES: Joi.string().uri().required(),
  R2_KEY_PREFIX_EVIDENCE_FILES: Joi.string().allow('').optional(),
  R2_KEY_PREFIX_CLASS_EVIDENCE: Joi.string().allow('').optional(),

  R2_BUCKET_INSURANCE_EVIDENCE: Joi.string().required(),
  R2_PUBLIC_URL_INSURANCE_EVIDENCE: Joi.string().uri().required(),
  R2_KEY_PREFIX_INSURANCE_EVIDENCE: Joi.string().allow('').optional(),

  // Cloudflare R2 — GDPR data exports bucket (private, presigned URLs only)
  R2_BUCKET_DATA_EXPORTS: Joi.string().required(),
  R2_PUBLIC_URL_DATA_EXPORTS: Joi.string().uri().required(),
  R2_KEY_PREFIX_DATA_EXPORTS: Joi.string().allow('').optional(),

  // Cloudflare R2 — canonical monthly-report PDF artifacts (private)
  R2_BUCKET_MONTHLY_REPORTS: Joi.string().required(),
  R2_PUBLIC_URL_MONTHLY_REPORTS: Joi.string().uri().required(),
  R2_KEY_PREFIX_MONTHLY_REPORTS: Joi.string().allow('').optional(),

  // Cloudflare R2 — resources bucket (private, presigned PUT for uploads,
  // signed GET for downloads). Usually mapped to the shared "secure-documents"
  // bucket with key prefix "resources" to mirror the rest of the private modules.
  R2_BUCKET_RESOURCES_FILES: Joi.string().required(),
  R2_PUBLIC_URL_RESOURCES_FILES: Joi.string().uri().required(),
  R2_KEY_PREFIX_RESOURCES_FILES: Joi.string().allow('').optional(),

  // Cloudflare R2 — camporee payment vouchers bucket (private, presigned URLs)
  R2_BUCKET_CAMPOREE_PAYMENT_VOUCHERS: Joi.string().optional(),
  R2_PUBLIC_URL_CAMPOREE_PAYMENT_VOUCHERS: Joi.string().uri().optional(),
  R2_KEY_PREFIX_CAMPOREE_PAYMENT_VOUCHERS: Joi.string().allow('').optional(),

  // Private certificate-import proofs. Optional so environments without the
  // bucket still boot; presign fails closed when the vars are missing.
  R2_BUCKET_CERTIFICATE_IMPORTS: Joi.string().optional(),
  R2_PUBLIC_URL_CERTIFICATE_IMPORTS: Joi.string().uri().optional(),
  R2_KEY_PREFIX_CERTIFICATE_IMPORTS: Joi.string().allow('').optional(),

  // Private parental-consent evidence (family profiles). Optional so the API
  // boots without the bucket; the evidence endpoints fail closed until it is
  // configured. The bucket MUST be private: only signed URLs are ever served.
  R2_BUCKET_GUARDIANSHIP_EVIDENCE: Joi.string().optional(),
  R2_PUBLIC_URL_GUARDIANSHIP_EVIDENCE: Joi.string().uri().optional(),
  R2_KEY_PREFIX_GUARDIANSHIP_EVIDENCE: Joi.string().allow('').optional(),
  R2_BUCKET_CAMPOREE_EVENT_ATTACHMENTS: Joi.string().optional(),
  R2_PUBLIC_URL_CAMPOREE_EVENT_ATTACHMENTS: Joi.string().uri().optional(),
  R2_KEY_PREFIX_CAMPOREE_EVENT_ATTACHMENTS: Joi.string().allow('').optional(),

  // Extra https hosts for certificate-bulk-import file_url (comma-separated).
  // Hosts from R2_PUBLIC_URL_* are always included. Loopback/private IPs
  // are dropped even if listed here.
  CERTIFICATE_IMPORT_ALLOWED_FILE_HOSTS: Joi.string().allow('').optional(),
  // Vision SDK uses ADC lazily. Local: gcloud application-default login.
  // Render: secret-file path only; never inline a service-account JSON/key.
  GOOGLE_APPLICATION_CREDENTIALS: Joi.string().trim().allow('').optional(),
  GOOGLE_CLOUD_PROJECT: Joi.string().trim().allow('').optional(),
  // Google Auth reads this standard env var to override ADC quota project.
  GOOGLE_CLOUD_QUOTA_PROJECT: Joi.string().trim().allow('').optional(),
  // direct: ADC on the Mac. remote: signed HTTPS to the OCR proxy.
  // Incomplete remote fails at boot and does not fall back to ADC.
  OCR_MODE: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().valid('direct', 'remote').required().messages({
      'any.required': 'OCR_MODE is required',
    }),
    otherwise: Joi.string().valid('direct', 'remote').default('direct'),
  }),
  OCR_PROXY_URL: Joi.string().when('OCR_MODE', {
    is: 'remote',
    then: Joi.string().required().custom(assertRemoteOcrProxyUrl),
    otherwise: Joi.string().allow('').optional(),
  }),
  OCR_PROXY_ENV: Joi.string().when('OCR_MODE', {
    is: 'remote',
    then: Joi.string().pattern(OCR_PROXY_ENV_PATTERN).required(),
    otherwise: Joi.string().allow('').optional(),
  }),
  OCR_PROXY_KID: Joi.string().when('OCR_MODE', {
    is: 'remote',
    then: Joi.string().pattern(OCR_PROXY_KID_PATTERN).required(),
    otherwise: Joi.string().allow('').optional(),
  }),
  OCR_PROXY_SECRET: Joi.string().when('OCR_MODE', {
    is: 'remote',
    then: Joi.string().required().custom(assertOcrProxySecret).messages({
      'any.required': 'OCR_PROXY_SECRET is required',
      'string.empty': 'OCR_PROXY_SECRET is required',
      'any.invalid': 'OCR_PROXY_SECRET is invalid',
    }),
    otherwise: Joi.string().allow('').optional(),
  }),

  // Firebase
  FIREBASE_SERVICE_ACCOUNT_JSON_BASE64: Joi.string().allow('').optional(),
  FIREBASE_SERVICE_ACCOUNT_JSON: Joi.string().allow('').optional(),
  FIREBASE_PROJECT_ID: Joi.string().allow('').optional(),
  FIREBASE_PRIVATE_KEY: Joi.string().allow('').optional(),
  FIREBASE_CLIENT_EMAIL: Joi.string().email().allow('').optional(),

  // Native social sign-in (POST /auth/oauth/:provider/token)
  // Comma-separated Google client IDs accepted as `aud`. Must include the
  // Web client ID the app passes as serverClientId.
  GOOGLE_OAUTH_AUDIENCES: Joi.string().allow('').optional(),
  // `aud` of Apple id tokens and client_id of the Apple token endpoint.
  APPLE_BUNDLE_ID: Joi.string().allow('').optional(),
  // Sign in with Apple key (.p8) used to sign the per-call client_secret.
  APPLE_TEAM_ID: Joi.string().allow('').optional(),
  APPLE_KEY_ID: Joi.string().allow('').optional(),
  APPLE_PRIVATE_KEY: Joi.string().allow('').optional(),

  // Sentry
  SENTRY_DSN: Joi.string().uri().allow('').optional(),

  // PostHog product analytics. Empty token disables the client.
  POSTHOG_PROJECT_TOKEN: Joi.string().allow('').optional(),
  POSTHOG_HOST: Joi.string().uri().allow('').optional(),

  // Bootstrap admin (one-time setup secret)
  // If not set, POST /api/v1/admin/rbac/bootstrap-admin returns 403 (disabled).
  BOOTSTRAP_SECRET: Joi.string().trim().min(32).optional(),

  // Shared secret the admin panel server sends (x-sacdia-proxy-secret) so the
  // real client IP in x-sacdia-client-ip is trusted. Unset = headers ignored.
  ADMIN_PROXY_SECRET: Joi.string().min(32).optional(),
});

const validateEnvSchema =
  envValidationSchema.validate.bind(envValidationSchema);
envValidationSchema.validate = ((
  value: unknown,
  options?: Joi.ValidationOptions,
) => {
  const result = validateEnvSchema(value, options);
  redactOcrProxySecret(result.error);
  return result;
}) as typeof envValidationSchema.validate;

function redactOcrProxySecret(error: Joi.ValidationError | undefined): void {
  if (!error) return;
  const original = error._original as
    { OCR_PROXY_SECRET?: unknown } | undefined;
  const secret = original?.OCR_PROXY_SECRET;
  if (typeof secret !== 'string' || secret.length === 0 || !original) return;
  delete original.OCR_PROXY_SECRET;
  error.message = error.message.split(secret).join('OCR_PROXY_SECRET');
  for (const detail of error.details) {
    detail.message = detail.message.split(secret).join('OCR_PROXY_SECRET');
    if (detail.context && detail.context.value === secret) {
      delete detail.context.value;
    }
  }
}
