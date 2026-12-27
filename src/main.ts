// Must be the first import: populates process.env from .env BEFORE any
// @Module decorator body or top-level module code runs. Without this, all
// isRedisConfigured() / buildBullRootConfig() checks execute at file-load
// time with an empty process.env, causing BullMQ queue registration to be
// skipped even when REDIS_URL is present in .env.
import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { Logger as NestLogger, VersioningType } from '@nestjs/common';
import { I18nValidationPipe } from 'nestjs-i18n';
import { createValidationExceptionFilter } from './common/validation/validation-exception-filter';
import { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { Logger } from 'nestjs-pino';
import helmet from 'helmet';
import compression from 'compression';
import * as Sentry from '@sentry/node';
import { AppModule } from './app.module';
import { timeoutMiddleware } from './common/middleware/timeout.middleware';
import { SanitizePipe } from './common/pipes/sanitize.pipe';
import { auditContextMiddleware } from './audit-logs/audit-request-context';
import { requestMemoMiddleware } from './common/context/request-memo';
import { SentryInterceptor } from './common/interceptors/sentry.interceptor';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from './config/i18n-validation-details';
import {
  jsonBodyLimitForPath,
  urlencodedBodyLimitForPath,
} from './config/request-body-limits';
import { resolveTrustProxyHops } from './config/trust-proxy';
import { buildCorsOriginCallback } from './config/cors.config';
import express from 'express';
// NOTE: HttpExceptionFilter and AllExceptionsFilter are registered via APP_FILTER
// in CommonModule so they receive I18nService via DI. Do NOT use useGlobalFilters()
// here — that would instantiate them without injection and break i18n.

// ==========================================
// PROCESS-LEVEL SAFETY NET
// Prevents unhandled Redis / BullMQ 'error' events from killing the process.
// Individual modules should handle errors themselves (see NotificationsProcessor),
// but this guard catches anything that slips through.
// ==========================================
process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled promise rejection at:', promise, 'reason:', reason);
  // Do NOT call process.exit() — let the app keep running unless it's truly fatal.
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught exception:', err.message, err.stack);
  // Only exit on truly unrecoverable errors (not Redis blips).
  if (err.message?.includes('ENOMEM') || err.message?.includes('ENOSPC')) {
    process.exit(1);
  }
});

async function bootstrap() {
  // ==========================================
  // SENTRY - Error Monitoring
  // ==========================================
  let sentryEnabled = false;
  if (process.env.SENTRY_DSN) {
    const SENSITIVE_HEADERS = new Set([
      'authorization',
      'x-session-token',
      'x-refresh-token',
      'x-bootstrap-secret',
      'x-sacdia-proxy-secret',
    ]);
    const SENSITIVE_BODY_FIELDS = new Set([
      'password',
      // Login identifier (email or supervised login handle) and the handle.
      'identifier',
      'login_handle',
      // Device pairing token (QR) and its deep-link payload.
      'pairing_token',
      'qr_payload',
      'refresh_token',
      'refreshToken',
      'access_token',
      'accessToken',
      'idToken',
      'id_token',
      'nonce',
      'authorizationCode',
      'authorization_code',
      'blood',
      'birthday',
      'allergies',
      'diseases',
      'medicines',
    ]);

    Sentry.init({
      dsn: process.env.SENTRY_DSN,
      environment: process.env.NODE_ENV || 'development',
      release:
        process.env.SENTRY_RELEASE ||
        process.env.RENDER_GIT_COMMIT ||
        undefined,
      tracesSampleRate: process.env.NODE_ENV === 'production' ? 0.1 : 1.0,
      beforeSend(event) {
        // Strip sensitive request headers
        if (event.request?.headers) {
          const cleaned: Record<string, string> = {};
          for (const [key, value] of Object.entries(event.request.headers)) {
            cleaned[key] = SENSITIVE_HEADERS.has(key.toLowerCase())
              ? '[REDACTED]'
              : value;
          }
          event.request.headers = cleaned;
        }

        // Strip sensitive request body fields
        if (event.request?.data && typeof event.request.data === 'object') {
          const body = event.request.data as Record<string, unknown>;
          for (const field of SENSITIVE_BODY_FIELDS) {
            if (field in body) {
              body[field] = '[REDACTED]';
            }
          }
        }

        // Strip sensitive query string parameters
        if (event.request?.url) {
          try {
            const url = new URL(event.request.url, 'http://localhost');
            const sensitiveParams = [
              'password',
              'token',
              'secret',
              'authorization',
              'refreshtoken',
              'refresh_token',
            ];
            for (const param of sensitiveParams) {
              if (url.searchParams.has(param)) {
                url.searchParams.set(param, '[REDACTED]');
              }
            }
            event.request.url = url.pathname + url.search;
          } catch {
            // URL parsing failed — use original path
          }
        }

        return event;
      },
    });
    sentryEnabled = true;
    console.log('✅ Sentry monitoring initialized');
  }

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
  });
  app.useLogger(app.get(Logger));
  // Run the shutdown lifecycle on SIGTERM/SIGINT (Render deploys and
  // restarts): queue workers drain their in-flight job, then the DB pool and
  // Redis connections close. Without it a deploy behaved like a crash.
  app.enableShutdownHooks();

  // ==========================================
  // TRUST PROXY — Client IP detection behind reverse proxies
  // ==========================================
  // Must be set BEFORE any middleware that reads the client IP (helmet, throttler, etc.).
  // Never `true`: leftmost X-Forwarded-For is client-spoofable.
  // Production default is 1 (Render rewrites XFF; see resolveTrustProxyHops).
  // Unauthenticated throttle keys on req.ip after this setting.
  app.set('trust proxy', resolveTrustProxyHops());

  // ==========================================
  // SEGURIDAD - Helmet (Security Headers)
  // ==========================================
  const isDevelopment = process.env.NODE_ENV !== 'production';

  app.use(
    helmet({
      // Development: disable CSP entirely so Swagger UI works
      // Production: strict CSP — no 'unsafe-inline', no CDN sources (Swagger is disabled)
      contentSecurityPolicy: isDevelopment
        ? false
        : {
            directives: {
              defaultSrc: ["'self'"],
              styleSrc: ["'self'"],
              scriptSrc: ["'self'"],
              imgSrc: ["'self'", 'data:', 'https:'],
              fontSrc: ["'self'"],
            },
          },
      // crossOriginEmbedderPolicy disabled intentionally: the mobile app and admin panel
      // load assets (profile pictures, evidence files, PDF resources) from Cloudflare R2
      // and other cross-origin CDN sources. COEP requires all cross-origin resources to
      // opt in via CORP/COEP headers, which third-party storage buckets do not set by
      // default. Enabling this would break image rendering across the entire application.
      // Re-evaluate if all CDN/storage resources are brought under the same origin.
      crossOriginEmbedderPolicy: false,
      hsts: isDevelopment
        ? false
        : {
            maxAge: 31536000,
            includeSubDomains: true,
          },
    }),
  );

  // ==========================================
  // PERFORMANCE - Compression
  // ==========================================
  app.use(compression());

  // ==========================================
  // SEGURIDAD - Request Timeout
  // ==========================================
  app.use(timeoutMiddleware);

  // ==========================================
  // AUDITORÍA - Request Context (AsyncLocalStorage)
  // ==========================================
  // Opens the per-request audit context (correlation_id + dedup flag) that
  // HttpAuditInterceptor, AuditLogsService and CriticalAuditWriterService
  // share. Must wrap the whole request, hence middleware — an interceptor's
  // ALS scope would not cover the controller handler execution.
  app.use(auditContextMiddleware);

  // Per-request memo: permissions and coordinator scope are looked up once per
  // request even when several guards and services ask for them.
  app.use(requestMemoMiddleware);

  // ==========================================
  // SEGURIDAD - Request Size Limits
  // ==========================================
  // JSON/urlencoded default 512kb (SEC-009). Rare admin catalog writes may use
  // 10mb via request-body-limits.ts. Multipart uploads use MulterModule (10mb).
  // Do NOT add a raw body parser for multipart here — it consumes the stream
  // before Multer can parse boundaries, causing "Unexpected end of form" 400s.
  app.use((req, res, next) => {
    express.json({ limit: jsonBodyLimitForPath(req.path) })(req, res, (err) => {
      if (err) {
        next(err);
        return;
      }
      express.urlencoded({
        extended: true,
        limit: urlencodedBodyLimitForPath(req.path),
      })(req, res, next);
    });
  });

  // ==========================================
  // CORS
  // ==========================================
  const isProduction = process.env.NODE_ENV === 'production';
  const envOrigins = process.env.ALLOWED_ORIGINS?.split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  // Localhost fallbacks exist only outside production. In production the Joi
  // env schema already requires ALLOWED_ORIGINS; the guard below covers
  // degenerate values (e.g. ",") that survive the schema.
  if (isProduction && (!envOrigins || envOrigins.length === 0)) {
    throw new Error(
      'ALLOWED_ORIGINS must contain at least one origin in production',
    );
  }
  const defaultOrigins = isProduction
    ? []
    : ['http://localhost:5173', 'http://localhost:3000'];
  // In non-production, always allow common local admin dev ports so worktree
  // setups (3001 main, 3002 worktree) work without touching .env.
  const localDevOrigins = isProduction
    ? []
    : ['http://localhost:3001', 'http://localhost:3002'];
  const allowedOrigins = Array.from(
    new Set([
      ...(envOrigins && envOrigins.length > 0 ? envOrigins : defaultOrigins),
      ...localDevOrigins,
    ]),
  );

  app.enableCors({
    // Disallowed origins get no CORS headers (browser blocks) instead of an
    // Error that Express would turn into a logged 500 on the preflight.
    origin: buildCorsOriginCallback(allowedOrigins, new NestLogger('Cors')),
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
    exposedHeaders: ['Content-Disposition'],
    maxAge: 3600,
  });

  // ==========================================
  // VALIDACIÓN - Global Pipes
  // ==========================================
  // I18nValidationPipe extends ValidationPipe and throws I18nValidationException
  // (instead of vanilla BadRequestException) so the I18nValidationExceptionFilter
  // below can translate class-validator messages via nestjs-i18n.
  app.useGlobalPipes(
    new SanitizePipe(), // XSS Sanitization
    new I18nValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS),
  );

  // ==========================================
  // VALIDACIÓN - I18n Validation Exception Filter
  // ==========================================
  // Registered here (not via APP_FILTER DI) because I18nValidationExceptionFilter
  // does NOT require injected services — it reads I18nContext from the CLS store
  // populated by nestjs-i18n middleware. Catches I18nValidationException thrown by
  // I18nValidationPipe and returns translated field-level messages.
  // Body: { code: VALIDATION_FAILED, message: string[], errors: [{ field, message }] }.
  // Constraint names are only added outside production; rejected values never.
  app.useGlobalFilters(createValidationExceptionFilter());

  // ==========================================
  // SEGURIDAD - Global Filters (Exception Handling)
  // ==========================================
  // Filters are registered via APP_FILTER providers in CommonModule so that
  // I18nService can be injected via NestJS DI. The specificity guarantee
  // (@Catch(HttpException) > @Catch()) ensures HttpExceptionFilter handles
  // all HttpException subclasses (including AppException) before AllExceptionsFilter.
  // DO NOT call app.useGlobalFilters() here — it bypasses DI and breaks i18n injection.

  // ==========================================
  // AUDITORÍA / OBSERVABILIDAD - Global Interceptors
  // ==========================================
  // HttpAuditInterceptor is registered via APP_INTERCEPTOR in AuditLogsModule
  // (needs AuditLogsService through DI). Only Sentry is registered here.
  if (sentryEnabled) {
    app.useGlobalInterceptors(new SentryInterceptor());
  }

  // ==========================================
  // API Prefix + Versioning (URI-based)
  // ==========================================
  // Prefijo global: /api
  app.setGlobalPrefix('api');

  // Versionado URI: /api/v1, /api/v2, etc.
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: '1',
  });
  // Resultado final: /api/v1/*

  // ==========================================
  // SWAGGER — opt-in via SWAGGER_ENABLED=true
  // ==========================================
  if (process.env.SWAGGER_ENABLED === 'true') {
    const config = new DocumentBuilder()
      .setTitle('SACDIA API')
      .setDescription(
        `## Sistema de Administración de Clubes de Conquistadores y Aventureros

### Módulos Disponibles
- **Auth**: Better Auth self-hosted + JWT SACDIA HS256
- **Users**: Gestión de perfiles de usuario
- **Catalogs**: Catálogos de referencia (países, iglesias, roles, etc.)
- **Clubs**: Gestión de clubes e instancias (Aventureros, Conquistadores, GM)
- **Classes**: Clases progresivas y seguimiento de progreso
- **Honors**: Especialidades y honores
- **Activities**: Actividades de club y asistencia
- **Finances**: Control financiero

### Autenticación
Todos los endpoints protegidos requieren Bearer Token (JWT SACDIA HS256)
emitido por Better Auth self-hosted.

### Paginación
Los endpoints de listado soportan: \`?page=1&limit=20\`
`,
      )
      .setVersion('2.2.0')
      .setContact('SACDIA Team', 'https://sacdia.app', 'dev@sacdia.app')
      .setLicense('Proprietary', '')
      .addBearerAuth()
      .addTag('auth', 'Autenticación y registro')
      .addTag('users', 'Gestión de usuarios')
      .addTag('emergency-contacts', 'Contactos de emergencia')
      .addTag('post-registration', 'Post-registro y onboarding')
      .addTag('catalogs', 'Catálogos de referencia')
      .addTag('clubs', 'Gestión de clubes')
      .addTag('classes', 'Clases progresivas')
      .addTag('honors', 'Catálogo de honores/especialidades')
      .addTag('user-honors', 'Progreso de honores por usuario')
      .addTag('activities', 'Actividades de club')
      .addTag('finances', 'Control financiero')
      .addTag('notifications', 'Push notifications vía Firebase FCM')
      .addTag('fcm-tokens', 'Gestión de tokens FCM de dispositivos')
      .addTag('admin-geography', 'CRUD admin de jerarquía geográfica')
      .addTag('admin-reference', 'CRUD admin de catálogos de referencia')
      .addTag(
        'admin-users',
        'Gestión admin de usuarios con alcance territorial',
      )
      .build();

    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api', app, document, {
      swaggerOptions: {
        docExpansion: 'none',
        filter: true,
        showRequestDuration: true,
      },
    });
  }

  const port = parseInt(process.env.PORT || '3000', 10);
  await app.listen(port, '0.0.0.0');

  console.log(`\n🚀 Server running on: http://localhost:${port}`);
  if (process.env.SWAGGER_ENABLED === 'true') {
    console.log(`📖 Swagger docs on: http://localhost:${port}/api`);
  }
  console.log(`✅ API Version: v1 (default)`);
  console.log(`📍 Base URL: http://localhost:${port}/api/v1`);
  console.log(`🔒 Security: Helmet, Rate Limiting, Compression enabled`);
}
bootstrap().catch((error: unknown) => {
  // A failed bootstrap must not leave a zombie process with no listening
  // port: exit non-zero so the platform (Render) restarts it and reports the
  // real failure instead of "No open ports detected".
  console.error('Bootstrap failed; exiting with code 1', error);
  process.exit(1);
});
