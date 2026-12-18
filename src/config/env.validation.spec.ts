import { envValidationSchema } from './env.validation';

const validBaseEnv = {
  DATABASE_URL: 'postgresql://user:password@example.com:5432/sacdia',
  BETTER_AUTH_SECRET: 'a-secure-test-secret-that-is-32-chars',
  QR_JWT_SECRET: 'a-distinct-qr-secret-that-is-32ch',
  TOTP_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64'),
  R2_BUCKET_HONORS_PDF: 'honors-pdf',
  R2_PUBLIC_URL_HONORS_PDF: 'https://storage.example.com/honors',
  R2_BUCKET_EVIDENCE_FILES: 'evidence-files',
  R2_PUBLIC_URL_EVIDENCE_FILES: 'https://storage.example.com/evidence',
  R2_BUCKET_INSURANCE_EVIDENCE: 'insurance-evidence',
  R2_PUBLIC_URL_INSURANCE_EVIDENCE: 'https://storage.example.com/insurance',
  R2_BUCKET_DATA_EXPORTS: 'data-exports',
  R2_PUBLIC_URL_DATA_EXPORTS: 'https://storage.example.com/exports',
  R2_BUCKET_MONTHLY_REPORTS: 'monthly-reports',
  R2_PUBLIC_URL_MONTHLY_REPORTS: 'https://storage.example.com/monthly-reports',
  R2_BUCKET_RESOURCES_FILES: 'resources',
  R2_PUBLIC_URL_RESOURCES_FILES: 'https://storage.example.com/resources',
};

function validate(overrides: Record<string, unknown> = {}) {
  return envValidationSchema.validate(
    {
      ...validBaseEnv,
      ...overrides,
    },
    { abortEarly: false },
  );
}

describe('envValidationSchema email configuration', () => {
  it('allows Resend configuration to be omitted when email is disabled', () => {
    const { error } = validate({ EMAIL_ENABLED: 'false' });

    expect(error).toBeUndefined();
  });

  it('accepts a complete Resend configuration when email is enabled', () => {
    const { error } = validate({
      EMAIL_ENABLED: 'true',
      RESEND_API_KEY: 're_test_backend_key',
      RESEND_FROM_EMAIL: 'SACDIA <contacto@sacdia.com>',
      RESEND_REPLY_TO: 'contacto@sacdia.com',
      REDIS_URL: 'rediss://default:test-password@redis.example.com:6379',
      ADMIN_PANEL_URL: 'https://admin.example.com',
    });

    expect(error).toBeUndefined();
  });

  it('allows global email without the admin panel URL while investiture email is off', () => {
    const { error } = validate({
      EMAIL_ENABLED: 'true',
      INVESTITURE_EMAIL_ENABLED: 'false',
      RESEND_API_KEY: 're_test_backend_key',
      RESEND_FROM_EMAIL: 'SACDIA <contacto@sacdia.com>',
      REDIS_URL: 'rediss://default:test-password@redis.example.com:6379',
    });

    expect(error).toBeUndefined();
  });

  it('requires the admin panel URL only when investiture email is on', () => {
    const { error } = validate({
      EMAIL_ENABLED: 'true',
      INVESTITURE_EMAIL_ENABLED: 'true',
      RESEND_API_KEY: 're_test_backend_key',
      RESEND_FROM_EMAIL: 'SACDIA <contacto@sacdia.com>',
      REDIS_URL: 'rediss://default:test-password@redis.example.com:6379',
    });

    expect(error?.message).toContain('ADMIN_PANEL_URL');
  });

  it('does not require the admin panel URL for global email alone', () => {
    const { error } = validate({
      EMAIL_ENABLED: 'true',
      RESEND_API_KEY: 're_test_backend_key',
      RESEND_FROM_EMAIL: 'SACDIA <contacto@sacdia.com>',
      REDIS_URL: 'rediss://default:test-password@redis.example.com:6379',
    });

    expect(error).toBeUndefined();
  });

  it('requires the Resend API key when email is enabled', () => {
    const { error } = validate({
      EMAIL_ENABLED: 'true',
      RESEND_FROM_EMAIL: 'SACDIA <contacto@sacdia.com>',
    });

    expect(error?.message).toContain('RESEND_API_KEY');
  });

  it('rejects a placeholder Resend API key when email is enabled', () => {
    const { error } = validate({
      EMAIL_ENABLED: 'true',
      RESEND_API_KEY: 're_<api-key>',
      RESEND_FROM_EMAIL: 'SACDIA <contacto@sacdia.com>',
    });

    expect(error?.message).toContain('RESEND_API_KEY');
  });

  it('requires the From header when email is enabled', () => {
    const { error } = validate({
      EMAIL_ENABLED: 'true',
      RESEND_API_KEY: 're_test_backend_key',
    });

    expect(error?.message).toContain('RESEND_FROM_EMAIL');
  });

  it('rejects an invalid mailbox in the From header', () => {
    const { error } = validate({
      EMAIL_ENABLED: 'true',
      RESEND_API_KEY: 're_test_backend_key',
      RESEND_FROM_EMAIL: 'SACDIA <not-an-email>',
    });

    expect(error?.message).toContain('RESEND_FROM_EMAIL');
  });

  it('rejects an invalid Reply-To address', () => {
    const { error } = validate({
      EMAIL_ENABLED: 'true',
      RESEND_API_KEY: 're_test_backend_key',
      RESEND_FROM_EMAIL: 'contacto@sacdia.com',
      RESEND_REPLY_TO: 'not-an-email',
      REDIS_URL: 'rediss://default:test-password@redis.example.com:6379',
    });

    expect(error?.message).toContain('RESEND_REPLY_TO');
  });

  it('requires Redis when email is enabled', () => {
    const { error } = validate({
      EMAIL_ENABLED: 'true',
      RESEND_API_KEY: 're_test_backend_key',
      RESEND_FROM_EMAIL: 'SACDIA <contacto@sacdia.com>',
    });

    expect(error?.message).toContain('REDIS_URL');
  });

  it('rejects a placeholder Redis URL when email is enabled', () => {
    const { error } = validate({
      EMAIL_ENABLED: 'true',
      RESEND_API_KEY: 're_test_backend_key',
      RESEND_FROM_EMAIL: 'SACDIA <contacto@sacdia.com>',
      REDIS_URL:
        'rediss://default:YOUR_PASSWORD@YOUR_REGION.redis.example.com:6379',
    });

    expect(error?.message).toContain('REDIS_URL');
  });
});

describe('QR JWT secret validation', () => {
  it('requires QR_JWT_SECRET', () => {
    const { error } = validate({ QR_JWT_SECRET: undefined });

    expect(error?.message).toContain('QR_JWT_SECRET');
  });

  it('rejects QR_JWT_SECRET when it matches BETTER_AUTH_SECRET', () => {
    const { error } = validate({
      QR_JWT_SECRET: 'a-secure-test-secret-that-is-32-chars',
    });

    expect(error?.message).toContain('QR_JWT_SECRET');
  });
});

describe('infrastructure environment validation', () => {
  it('applies bounded positive defaults for PostgreSQL pool settings', () => {
    expect(
      envValidationSchema.extract('PRISMA_POOL_MAX').validate(undefined),
    ).toMatchObject({ value: 60 });
    expect(
      envValidationSchema
        .extract('PRISMA_POOL_IDLE_TIMEOUT_MS')
        .validate(undefined),
    ).toMatchObject({ value: 300_000 });
    expect(
      envValidationSchema.extract('PRISMA_POOL_MAX').validate(0).error,
    ).toBeDefined();
    expect(
      envValidationSchema.extract('PRISMA_POOL_MAX').validate(101).error,
    ).toBeDefined();
  });

  it('validates cache TTL and Redis connection timeout as positive integers', () => {
    expect(
      envValidationSchema.extract('CACHE_DEFAULT_TTL_MS').validate(undefined),
    ).toMatchObject({ value: 86_400_000 });
    expect(
      envValidationSchema
        .extract('CACHE_REDIS_CONNECTION_TIMEOUT_MS')
        .validate(undefined),
    ).toMatchObject({ value: 5_000 });
    expect(
      envValidationSchema.extract('CACHE_DEFAULT_TTL_MS').validate(-1).error,
    ).toBeDefined();
  });

  it('only accepts Redis-compatible URL schemes', () => {
    expect(
      validate({ REDIS_URL: 'rediss://default:secret@cache.example.com' })
        .error,
    ).toBeUndefined();
    expect(
      validate({ REDIS_URL: 'https://cache.example.com' }).error,
    ).toBeDefined();
  });
});

describe('production hardening validation', () => {
  const productionEnv = {
    NODE_ENV: 'production',
    ALLOWED_ORIGINS: 'https://app.sacdia.app,https://admin.sacdia.app',
    OCR_MODE: 'direct',
  };

  it('requires ALLOWED_ORIGINS in production', () => {
    const { error } = validate({ NODE_ENV: 'production' });

    expect(error?.message).toContain('ALLOWED_ORIGINS');
  });

  it('accepts a production config with explicit origins', () => {
    const { error } = validate(productionEnv);

    expect(error).toBeUndefined();
  });

  it('does not require ALLOWED_ORIGINS outside production', () => {
    const { error } = validate({ NODE_ENV: 'development' });

    expect(error).toBeUndefined();
  });

  it('rejects SWAGGER_ENABLED=true in production', () => {
    const { error } = validate({
      ...productionEnv,
      SWAGGER_ENABLED: 'true',
    });

    expect(error?.message).toContain('SWAGGER_ENABLED');
  });

  it('allows SWAGGER_ENABLED=false in production', () => {
    const { error } = validate({
      ...productionEnv,
      SWAGGER_ENABLED: 'false',
    });

    expect(error).toBeUndefined();
  });

  it('allows SWAGGER_ENABLED=true outside production', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'true' });

    expect(error).toBeUndefined();
  });
});

describe('trust proxy hops environment validation', () => {
  it('allows TRUST_PROXY_HOPS to be omitted or 0–5', () => {
    expect(validate().error).toBeUndefined();
    expect(validate({ TRUST_PROXY_HOPS: 0 }).error).toBeUndefined();
    expect(validate({ TRUST_PROXY_HOPS: 1 }).error).toBeUndefined();
    expect(validate({ TRUST_PROXY_HOPS: 5 }).error).toBeUndefined();
  });

  it.each([-1, 6, 1.5, 'true'])(
    'rejects TRUST_PROXY_HOPS=%s',
    (TRUST_PROXY_HOPS) => {
      expect(validate({ TRUST_PROXY_HOPS }).error).toBeDefined();
    },
  );
});

describe('certificate import file host allowlist', () => {
  it('allows CERTIFICATE_IMPORT_ALLOWED_FILE_HOSTS to be omitted or empty', () => {
    expect(validate().error).toBeUndefined();
    expect(
      validate({ CERTIFICATE_IMPORT_ALLOWED_FILE_HOSTS: '' }).error,
    ).toBeUndefined();
    expect(
      validate({
        CERTIFICATE_IMPORT_ALLOWED_FILE_HOSTS: 'files.sacdia.app,cdn.example',
      }).error,
    ).toBeUndefined();
  });
});

describe('guardianship evidence bucket (private, optional at boot)', () => {
  it('boots without any R2_*_GUARDIANSHIP_EVIDENCE variable: the endpoints fail closed instead', () => {
    const { error } = validate();

    expect(error).toBeUndefined();
  });

  it('accepts the bucket name alone (the public URL is never needed)', () => {
    const { error } = validate({
      R2_BUCKET_GUARDIANSHIP_EVIDENCE: 'sacdia-guardianship-evidence',
    });

    expect(error).toBeUndefined();
  });

  it('accepts a custom key prefix', () => {
    const { error } = validate({
      R2_BUCKET_GUARDIANSHIP_EVIDENCE: 'sacdia-guardianship-evidence',
      R2_KEY_PREFIX_GUARDIANSHIP_EVIDENCE: 'custom/consent',
    });

    expect(error).toBeUndefined();
  });
});

describe('timezone bootstrap environment validation', () => {
  it.each(['development', 'test'])(
    'permits bootstrap only in %s',
    (NODE_ENV) => {
      expect(
        validate({ NODE_ENV, DEV_LOCAL_FIELD_TIMEZONE_BOOTSTRAP: 'true' })
          .error,
      ).toBeUndefined();
    },
  );

  it('rejects timezone bootstrap in production, including false-like values', () => {
    for (const value of ['true', 'false']) {
      expect(
        validate({
          NODE_ENV: 'production',
          DEV_LOCAL_FIELD_TIMEZONE_BOOTSTRAP: value,
        }).error?.message,
      ).toContain('DEV_LOCAL_FIELD_TIMEZONE_BOOTSTRAP');
    }
  });
});

describe('optional Vision ADC configuration', () => {
  it('does not require credentials for application boot', () => {
    expect(validate().error).toBeUndefined();
  });
  it('accepts a Render secret path and explicit project/quota', () => {
    expect(
      validate({
        GOOGLE_APPLICATION_CREDENTIALS: '/etc/secrets/vision.json',
        GOOGLE_CLOUD_PROJECT: 'test-project',
        GOOGLE_CLOUD_QUOTA_PROJECT: 'test-quota',
      }).error,
    ).toBeUndefined();
  });
  it.each([
    'GOOGLE_APPLICATION_CREDENTIALS',
    'GOOGLE_CLOUD_PROJECT',
    'GOOGLE_CLOUD_QUOTA_PROJECT',
  ])('rejects non-string %s', (key) => {
    expect(validate({ [key]: 123 }).error?.message).toContain(key);
  });
});

describe('OCR proxy mode', () => {
  const remote = {
    OCR_MODE: 'remote',
    OCR_PROXY_URL: 'https://ocr.example/v1/ocr',
    OCR_PROXY_ENV: 'development',
    OCR_PROXY_KID: 'k-current',
    OCR_PROXY_SECRET: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
  };

  it('requires OCR_MODE in production and keeps direct as the other default', () => {
    expect(
      validate({
        NODE_ENV: 'production',
        ALLOWED_ORIGINS: 'https://admin.example.com',
      }).error?.message,
    ).toContain('OCR_MODE');
    expect(validate({ NODE_ENV: 'test' }).value.OCR_MODE).toBe('direct');
    expect(validate({ NODE_ENV: 'development' }).value.OCR_MODE).toBe('direct');
  });

  it('allows loopback HTTP only outside production', () => {
    const loopback = {
      ...remote,
      OCR_PROXY_URL: 'http://127.0.0.1:18080/v1/ocr',
    };
    expect(validate(loopback).error).toBeUndefined();
    const production = {
      ...loopback,
      NODE_ENV: 'production',
      ALLOWED_ORIGINS: 'https://admin.example.com',
      OCR_MODE: 'remote',
    };
    expect(validate(production).error).toBeDefined();
    expect(JSON.stringify(validate(production).error)).not.toContain(
      remote.OCR_PROXY_SECRET,
    );
    expect(
      validate({
        ...production,
        OCR_PROXY_URL: 'https://ocr.example/v1/ocr',
      }).error,
    ).toBeUndefined();
  });

  it('keeps direct mode valid when the proxy settings are omitted', () => {
    const result = validate();

    expect(result.error).toBeUndefined();
    expect(result.value.OCR_MODE).toBe('direct');
  });

  it('accepts a complete remote https configuration', () => {
    expect(validate(remote).error).toBeUndefined();
    expect(
      validate({
        ...remote,
        OCR_PROXY_SECRET: `${remote.OCR_PROXY_SECRET}\n`,
      }).value.OCR_PROXY_SECRET,
    ).toBe(remote.OCR_PROXY_SECRET);
    expect(
      validate({
        ...remote,
        OCR_PROXY_URL: 'http://127.0.0.1:18080/v1/ocr',
      }).error,
    ).toBeUndefined();
  });

  it('fails closed when remote mode is incomplete', () => {
    const secret = 'super-secret-hmac-value';
    for (const key of [
      'OCR_PROXY_URL',
      'OCR_PROXY_ENV',
      'OCR_PROXY_KID',
      'OCR_PROXY_SECRET',
    ]) {
      const input = { ...remote, OCR_PROXY_SECRET: secret };
      delete input[key as keyof typeof input];
      const { error } = validate(input);
      expect(error).toBeDefined();
      expect(JSON.stringify(error)).not.toContain(secret);
    }
  });

  it('rejects a non-loopback http proxy URL', () => {
    const { error } = validate({
      ...remote,
      OCR_PROXY_URL: 'http://evil.test/v1/ocr',
    });

    expect(error).toBeDefined();
    expect(JSON.stringify(error)).not.toContain(remote.OCR_PROXY_SECRET);
  });

  it('rejects a decoded secret shorter than 32 bytes without echoing it', () => {
    const short = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==';
    const { error } = validate({ ...remote, OCR_PROXY_SECRET: short });

    expect(error?.message).toContain('OCR_PROXY_SECRET');
    expect(JSON.stringify(error)).not.toContain(short);
  });

  it('rejects an invalid environment or kid', () => {
    expect(
      validate({ ...remote, OCR_PROXY_ENV: 'Bad Env' }).error,
    ).toBeDefined();
    expect(
      validate({ ...remote, OCR_PROXY_KID: 'bad kid' }).error,
    ).toBeDefined();
  });
});

describe('envValidationSchema process memory logging', () => {
  it('allows PROCESS_MEMORY_LOG_INTERVAL_MINUTES to be omitted', () => {
    const { error } = validate();

    expect(error).toBeUndefined();
  });

  it.each(['0', '15', 5, 0])('accepts %p', (value) => {
    const { error } = validate({ PROCESS_MEMORY_LOG_INTERVAL_MINUTES: value });

    expect(error).toBeUndefined();
  });

  it.each(['-1', '1.5', 'abc'])('rejects %p', (value) => {
    const { error } = validate({ PROCESS_MEMORY_LOG_INTERVAL_MINUTES: value });

    expect(error?.message).toContain('PROCESS_MEMORY_LOG_INTERVAL_MINUTES');
  });
});

describe('envValidationSchema BullMQ worker configuration', () => {
  it('applies cheap idle-polling defaults', () => {
    const { error, value } = validate();

    expect(error).toBeUndefined();
    expect(value.BULLMQ_WORKERS_ENABLED).toBe(true);
    expect(value.BULLMQ_WORKER_DRAIN_DELAY_SECONDS).toBe(30);
    expect(value.BULLMQ_WORKER_STALLED_INTERVAL_MS).toBe(300_000);
    expect(value.BULLMQ_DISABLED_QUEUES).toBeUndefined();
  });

  it('accepts explicit values', () => {
    const { error, value } = validate({
      BULLMQ_WORKERS_ENABLED: 'false',
      BULLMQ_DISABLED_QUEUES: 'emails,certificate-import-ocr',
      BULLMQ_WORKER_DRAIN_DELAY_SECONDS: '60',
      BULLMQ_WORKER_STALLED_INTERVAL_MS: '600000',
    });

    expect(error).toBeUndefined();
    expect(value.BULLMQ_WORKERS_ENABLED).toBe(false);
    expect(value.BULLMQ_WORKER_DRAIN_DELAY_SECONDS).toBe(60);
    expect(value.BULLMQ_WORKER_STALLED_INTERVAL_MS).toBe(600_000);
  });

  it('allows an empty disabled-queue list', () => {
    expect(validate({ BULLMQ_DISABLED_QUEUES: '' }).error).toBeUndefined();
  });

  it('rejects unknown queue names with the valid list', () => {
    const { error } = validate({ BULLMQ_DISABLED_QUEUES: 'emails,typo' });

    expect(error?.message).toContain('typo');
    expect(error?.message).toContain('certificate-import-ocr');
  });

  it.each([
    ['BULLMQ_WORKERS_ENABLED', 'maybe'],
    ['BULLMQ_WORKER_DRAIN_DELAY_SECONDS', '0'],
    ['BULLMQ_WORKER_DRAIN_DELAY_SECONDS', '301'],
    ['BULLMQ_WORKER_DRAIN_DELAY_SECONDS', '1.5'],
    ['BULLMQ_WORKER_STALLED_INTERVAL_MS', '1000'],
    ['BULLMQ_WORKER_STALLED_INTERVAL_MS', '3600001'],
  ])('rejects %s=%s', (key, rawValue) => {
    expect(validate({ [key]: rawValue }).error).toBeDefined();
  });
});

describe('envValidationSchema throttler fail-open', () => {
  it('defaults to fail-closed', () => {
    const { error, value } = validate();

    expect(error).toBeUndefined();
    expect(value.THROTTLER_FAIL_OPEN).toBe(false);
  });

  it('accepts an explicit opt-in and rejects garbage', () => {
    expect(
      validate({ THROTTLER_FAIL_OPEN: 'true' }).value.THROTTLER_FAIL_OPEN,
    ).toBe(true);
    expect(validate({ THROTTLER_FAIL_OPEN: 'maybe' }).error).toBeDefined();
  });
});

describe('REDIS_BOOT_OPTIONAL validation', () => {
  it('defaults to false', () => {
    const { error, value } = validate();

    expect(error).toBeUndefined();
    expect(value.REDIS_BOOT_OPTIONAL).toBe(false);
  });

  it.each([
    ['true', true],
    ['false', false],
    [true, true],
  ])('coerces %p to %p', (raw, expected) => {
    const { error, value } = validate({ REDIS_BOOT_OPTIONAL: raw });

    expect(error).toBeUndefined();
    expect(value.REDIS_BOOT_OPTIONAL).toBe(expected);
  });

  it('rejects non-boolean values', () => {
    const { error } = validate({ REDIS_BOOT_OPTIONAL: 'maybe' });

    expect(error?.message).toContain('REDIS_BOOT_OPTIONAL');
  });
});

describe('AUTH_BLACKLIST_DEGRADED_MODE validation', () => {
  it('defaults to db-session', () => {
    const { error, value } = validate();

    expect(error).toBeUndefined();
    expect(value.AUTH_BLACKLIST_DEGRADED_MODE).toBe('db-session');
  });

  it.each(['db-session', 'reject', 'allow'])('accepts %s', (mode) => {
    const { error, value } = validate({ AUTH_BLACKLIST_DEGRADED_MODE: mode });

    expect(error).toBeUndefined();
    expect(value.AUTH_BLACKLIST_DEGRADED_MODE).toBe(mode);
  });

  it.each(['', 'open', 'true', 'DB-SESSION'])('rejects %p', (mode) => {
    const { error } = validate({ AUTH_BLACKLIST_DEGRADED_MODE: mode });

    expect(error?.message).toContain('AUTH_BLACKLIST_DEGRADED_MODE');
  });
});

describe('THROTTLER_REDIS_FALLBACK validation', () => {
  it('is optional and keeps THROTTLER_FAIL_OPEN defaulting to false', () => {
    const { error, value } = validate();

    expect(error).toBeUndefined();
    expect(value.THROTTLER_REDIS_FALLBACK).toBeUndefined();
    expect(value.THROTTLER_FAIL_OPEN).toBe(false);
  });

  it.each(['closed', 'memory', 'open'])('accepts %s', (mode) => {
    const { error, value } = validate({ THROTTLER_REDIS_FALLBACK: mode });

    expect(error).toBeUndefined();
    expect(value.THROTTLER_REDIS_FALLBACK).toBe(mode);
  });

  it.each(['', 'fail-open', 'MEMORY', 'true'])('rejects %p', (mode) => {
    const { error } = validate({ THROTTLER_REDIS_FALLBACK: mode });

    expect(error?.message).toContain('THROTTLER_REDIS_FALLBACK');
  });

  it.each([
    ['true', 'closed'],
    ['true', 'memory'],
    [true, 'memory'],
  ])(
    'rejects THROTTLER_FAIL_OPEN=%p combined with THROTTLER_REDIS_FALLBACK=%p',
    (failOpen, fallback) => {
      const { error } = validate({
        THROTTLER_FAIL_OPEN: failOpen,
        THROTTLER_REDIS_FALLBACK: fallback,
      });

      expect(error?.message).toContain('conflicts with THROTTLER_FAIL_OPEN');
    },
  );

  it.each([
    ['true', 'open'],
    ['false', 'closed'],
    ['false', 'memory'],
    ['false', 'open'],
    [undefined, 'memory'],
  ])(
    'accepts THROTTLER_FAIL_OPEN=%p with THROTTLER_REDIS_FALLBACK=%p',
    (failOpen, fallback) => {
      const { error } = validate({
        THROTTLER_FAIL_OPEN: failOpen,
        THROTTLER_REDIS_FALLBACK: fallback,
      });

      expect(error).toBeUndefined();
    },
  );

  it('still accepts the legacy THROTTLER_FAIL_OPEN=true alone', () => {
    const { error, value } = validate({ THROTTLER_FAIL_OPEN: 'true' });

    expect(error).toBeUndefined();
    expect(value.THROTTLER_FAIL_OPEN).toBe(true);
  });
});

describe('family profiles phase 3 and 4 flags', () => {
  const FLAGS = [
    'FAMILY_TEEN_LOGIN_ENABLED',
    'FAMILY_LINKED_DEVICE_ENABLED',
    'FAMILY_DIRECTOR_CREATE_MINOR_ENABLED',
    'FAMILY_MAJORITY_RELEASE_ENABLED',
    'FAMILY_MAJORITY_RELEASE_DRY_RUN',
  ] as const;

  it('defaults every flag to false', () => {
    const { error, value } = validate();

    expect(error).toBeUndefined();
    for (const flag of FLAGS) {
      expect(value[flag]).toBe(false);
    }
  });

  it.each(FLAGS)('parses %s=true as a boolean', (flag) => {
    const { error, value } = validate({ [flag]: 'true' });

    expect(error).toBeUndefined();
    expect(value[flag]).toBe(true);
  });

  it.each(FLAGS)('rejects %s=maybe', (flag) => {
    expect(validate({ [flag]: 'maybe' }).error).toBeDefined();
  });
});

describe('TOTP_ENCRYPTION_KEY validation', () => {
  const goodKey = Buffer.alloc(32, 7).toString('base64');
  const prod = {
    NODE_ENV: 'production',
    ALLOWED_ORIGINS: 'https://admin.example.com',
    OCR_MODE: 'direct',
  };

  it('is required in production', () => {
    expect(
      validate({ ...prod, TOTP_ENCRYPTION_KEY: undefined }).error?.message,
    ).toContain('TOTP_ENCRYPTION_KEY');
    expect(
      validate({ ...prod, TOTP_ENCRYPTION_KEY: '' }).error?.message,
    ).toContain('TOTP_ENCRYPTION_KEY');
  });

  it('accepts a valid key in production', () => {
    expect(
      validate({ ...prod, TOTP_ENCRYPTION_KEY: goodKey }).error,
    ).toBeUndefined();
  });

  it('is optional outside production', () => {
    expect(
      validate({ NODE_ENV: 'development', TOTP_ENCRYPTION_KEY: undefined })
        .error,
    ).toBeUndefined();
    expect(validate({ TOTP_ENCRYPTION_KEY: '' }).error).toBeUndefined();
  });

  it.each([
    ['too short', Buffer.alloc(16, 1).toString('base64')],
    ['too long', Buffer.alloc(33, 1).toString('base64')],
    ['not base64', 'not-a-base64-key!!'],
  ])('rejects a key that is %s', (_label, value) => {
    expect(
      validate({ NODE_ENV: 'development', TOTP_ENCRYPTION_KEY: value }).error
        ?.message,
    ).toContain('TOTP_ENCRYPTION_KEY');
    expect(
      validate({ ...prod, TOTP_ENCRYPTION_KEY: value }).error?.message,
    ).toContain('TOTP_ENCRYPTION_KEY');
  });
});

describe('audit-log retention settings', () => {
  it('is off by default, keeps 24 months and boots without the archive bucket', () => {
    const { error, value } = validate();

    expect(error).toBeUndefined();
    expect(value.AUDIT_RETENTION_ENABLED).toBe(false);
    expect(value.AUDIT_RETENTION_MONTHS).toBe(24);
    expect(value.R2_BUCKET_AUDIT_ARCHIVE).toBeUndefined();
  });

  it('parses the flag, the months and the bucket', () => {
    const { error, value } = validate({
      AUDIT_RETENTION_ENABLED: 'true',
      AUDIT_RETENTION_MONTHS: '36',
      R2_BUCKET_AUDIT_ARCHIVE: 'sacdia-audit-archive',
      R2_KEY_PREFIX_AUDIT_ARCHIVE: 'audit-logs/archive',
    });

    expect(error).toBeUndefined();
    expect(value.AUDIT_RETENTION_ENABLED).toBe(true);
    expect(value.AUDIT_RETENTION_MONTHS).toBe(36);
  });

  it('does not reject a bad months value at boot (the job disables itself and warns)', () => {
    expect(validate({ AUDIT_RETENTION_MONTHS: '0' }).error).toBeUndefined();
    expect(validate({ AUDIT_RETENTION_MONTHS: '-3' }).error).toBeUndefined();
  });
});
