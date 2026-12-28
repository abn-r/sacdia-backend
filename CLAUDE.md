# SACDIA Backend - Contexto Rápido

Backend NestJS para SACDIA con Prisma + Neon + Better Auth.

## Comandos clave

```bash
pnpm install
pnpm run start:dev
pnpm run build
pnpm run start:prod
pnpm run test
pnpm run test:e2e
pnpm run test:cov
pnpm prisma migrate deploy
pnpm run verify:fcm-migration
pnpm run audit:security
```

**Variables de entorno**: `.env.example` es la fuente de verdad para todos los nombres de env vars.
Copiar a `.env` y completar los valores. Claves marcadas `# <SECRET>` nunca deben commitearse.

## Módulos principales

`src/` tiene un módulo NestJS por dominio (unos 70; la lista exacta es `ls src/` y el registro está en `src/app.module.ts`). Agrupados:

- **Plataforma**: `prisma`, `config`, `common` (guards, decoradores, errores, servicios compartidos), `health`, `i18n`, `background-jobs`, `audit-logs`, `system-config`, `data-export`, `support`.
- **Auth y autorización**: `auth` (incl. `auth/acting-for`), `better-auth`, `rbac`, `admin`, `users`, `post-registration`, `emergency-contacts`, `guardianships` (tutores, dependientes, códigos de vinculación), `qr`.
- **Estructura institucional y clubes**: `catalogs`, `clubs`, `units`, `club-enrollments`, `membership-requests`, `annual-membership`, `coordination`, `institutional-history`, `requests`.
- **Formación**: `classes`, `honors`, `certifications`, `certificate-bulk-imports`, `investiture`, `validation`, `evidence-review`, `materials`, `resources` (categorías + recursos, 16 endpoints).
- **Operación de club**: `activities`, `finances`, `payment-obligations`, `field-payment-orders`, `inventory`, `insurance`, `notifications`, `dashboard`.
- **Reportes, rankings y cierre de año**: `annual-folders` (Carpeta Anual de Evidencias, flujo canónico), `annual-reports`, `monthly-reports`, `quarterly-reports`, `reports`, `rankings`, `ranking-weights`, `scoring-categories`, `member-of-month`, `achievements`, `analytics` (SLA dashboard y métricas operacionales), `year-cut`, `year-end`.
- **Camporees**: `camporees`, `camporee-events`, `camporee-event-templates`, `camporee-orders`, `camporee-scoring`, `camporee-staff`, `camporee-supplies`, `camporee-venues`.

La documentación funcional por módulo vive en `../docs/features/`.

## Stack

- NestJS 12 (paquetes ESM-only, consumidos desde CommonJS vía `require(esm)` de Node 24) + TypeScript
- Prisma 7.9 + PostgreSQL (Neon). En development, `Slow query` WARN si la query dura más de 400ms (`SLOW_QUERY_WARN_MS`). 100ms era ruido de RTT a Neon us-east-1.
- JWT via HS256 usando `BETTER_AUTH_SECRET` (Option C: BA handles auth, SACDIA signs JWT; `iss=https://api.sacdia.app`, `aud=sacdia:access`). QR member tokens usan `QR_JWT_SECRET` distinto (`aud=sacdia:qr-member`).
- Redis (`CACHE_MANAGER`, fail-fast en prod; fallback in-memory solo en dev/test):
  - catálogos geográficos/referencia (`cache:catalogs:*`, TTL 1h; año eclesiástico actual 24h);
  - catálogo público de honores agrupado + categorías (`cache:catalogs:honors:*`, TTL 1h; invalidación por epoch al mutar honores, categorías o tipos de club);
  - detalle de clase y sus módulos (`cache:catalogs:classes:detail:*`, por idioma; epochs `classes` y `honors`) y requisitos por especialidad (`cache:catalogs:honor_requirements:*`), TTL 1h. Toda escritura nueva en esas tablas debe llamar a `bumpEpoch` después del commit y registrarse en `catalog-cache.writers.spec.ts`. Tras un seed o script de importación, usar el endpoint manual;
  - categorías de recursos, inventario y finanzas (`cache:catalogs:resource_categories|inventory_categories|finance_categories:*`, TTL 1h);
  - división default de scoring (`cache:catalogs:scoring_default_division`, TTL 1h);
  - contexto de autorización (`auth:context:v9:{userId}`, TTL 5 min; las claves v2–v8 se purgan al invalidar);
  - alcance del coordinador (`coordinator-scope:v1:*`, TTL 5 min; toda escritura en asignaciones, zonas, distritos, campos locales, clubes, secciones o tipos de club llama a `CoordinatorScopeCache.invalidateAll()`);
  - blacklist JWT y lista de sesiones concurrentes.
  Invalidación en mutaciones admin. Endpoint manual: `POST /api/v1/admin/catalogs/cache/invalidate` (`catalogs:update`). Si Redis cae en runtime, lecturas de catálogo caen a DB.
- BullMQ: colas `emails`, `notifications`, `achievements`, `background-jobs`, `master-honors` y `certificate-import-ocr`. HTTP encola recálculo de rankings y generate/regenerate de informe mensual (202; poll GET). Cron nightly de rankings sigue club-only. Sin Redis, esos HTTP corren inline; data export responde 503.
- Datos de referencia en memoria del proceso (`src/common/reference-data/`): territorio y años eclesiásticos 5 min; clubes, secciones, tipos de club, `system_config` y ciclos de seguro 1 min. Solo con el `PrismaService` de la aplicación; dentro de una transacción se lee la base. Toda escritura en esas tablas llama a `forgetReferenceData(this.prisma, grupo)` después del commit; `reference-writers.inventory.spec.ts` falla si aparece un escritor sin registrar. Con varias instancias, las demás ven el cambio al vencer el plazo.
- Memoria del proceso (`Map` en el servicio, **no** Redis — canon SLA): dashboards SLA / operaciones / campo local, TTL 60s. Cada instancia tiene su copia. `CatalogCacheService.inFlightLoads` solo coalese misses concurrentes.
- Cloudflare R2 (cliente S3) para archivos; Resend para email transaccional
- Firebase FCM
- Sentry

## Convenciones operativas

- Prefijo y versionado: `/api/v1/*`
- Swagger: `/api` (opt-in con `SWAGGER_ENABLED=true`; prohibido en producción)
- Health: `/api/v1/health`
- Respuesta admin: `{ status, data }`

## Seguridad

- Guards globales (`APP_GUARD` en `src/app.module.ts`): `UserAwareThrottlerGuard`, `GlobalJwtAuthGuard` (deny-by-default; solo `@Public()` lo omite) y `PermissionsGuard` (fail-closed).
- Toda ruta no pública declara `@RequirePermissions(...)` + `@AuthorizationResource({ type, ... })`, o `@SkipPermissions()`. Sin esa metadata responde `GUARD_RBAC_MISCONFIGURATION`.
- Guards de ruta opcionales: `GlobalRolesGuard` (`admin|assistant-admin|super-admin`), `ClubRolesGuard`, `OwnerOrAdminGuard`, `MfaGuard`, `OptionalJwtAuthGuard`. `@UseGuards(JwtAuthGuard)` es redundante salvo en controladores `@Public()` a nivel de clase.
- **Acting-for (perfiles familiares)**: un tutor opera a un menor sin cuenta con `X-Acting-For: <dependentUserId>`. `JwtStrategy.validate` sustituye el principal (`kind: 'guardian_acting'`, `actor_sub` = tutor) y la autorización es **por scope**: cada ruta declara `@ActingScope('self:read' | 'profile:write' | 'registration:write' | 'classes:write' | 'honors:write' | 'evidence:upload' | 'legal:accept')`; sin scope => `403 ACTING_FOR_SCOPE_DENIED` (deny-by-default). Credenciales, sesiones, MFA, borrar cuenta, `/guardianships/*` y rutas admin/club nunca llevan scope. Al añadir o cambiar rutas con scope, actualizar `src/auth/acting-for/acting-scope-metadata.spec.ts`. Cada mutación de guardianship debe llamar `ActingForCache.bump(dependentId)` después del commit. La auditoría atribuye al tutor (`actor_kind = 'guardian_acting'`, `target_user_id` = dependiente).
- Perfiles familiares: `dependent_profiles` + `guardianships` (el consentimiento `verified` lo da un director revisando la ficha firmada; sin él `MembershipRequestsService.approve` responde `409 MR_CONSENT_NOT_VERIFIED`). Solicitudes de membresía de menores con consentimiento pendiente expiran a los 30 días; con consentimiento verificado el reloj de 8 días reinicia desde la verificación. El módulo `legal-representatives` se eliminó en Fase 4 (4c-1; la tabla `legal_representatives` cae en 4c-2). Los permisos sensibles de la ficha familiar son `guardianship:read|update` (antes `legal_representative:*`), con fallback `users:*` hasta 2027-03-31. `users.email` es nullable (los menores no tienen correo): nunca asumir que existe.
- Edad: usar siempre `src/common/age` (`ageAt`, `ageToday`, `CountryAgePolicyService`); los cortes (13 / mayoría de edad) son datos por país (`countries.minor_self_login_min_age`, `age_of_majority`), con defaults 13/18 y zona `America/Mexico_City`.
- Evidencia de consentimiento: bucket R2 **privado** `R2_BUCKET_GUARDIANSHIP_EVIDENCE` (+ `R2_PUBLIC_URL_GUARDIANSHIP_EVIDENCE`, `R2_KEY_PREFIX_GUARDIANSHIP_EVIDENCE` opcional), creado por el usuario antes del deploy; sin él la API arranca y los endpoints de evidencia fallan cerrado (503). Solo URLs firmadas de 900 s.
- Detalle en `src/common/guards/README.md`. Estado de hallazgos de seguridad: `docs/security/`.

## Migraciones recientes

- **`is_joint` en activities**: Campo booleano (default false). Actividades conjuntas crean multiples `activity_instances`, una por seccion. El `PermissionsGuard` verifica autorizacion contra todas las secciones participantes.
- **`evidence_validation_enum`**: Enum previamente definido pero no utilizado. Migrado: 6 servicios que usaban VARCHAR con valores en español (`pendiente`, `validada`, `rechazada`) ahora usan el enum (`PENDING`, `VALIDATED`, `REJECTED`). Afecta `folders_section_records.status` y `class_section_progress.status`.
- **Honor images → evidence_files**: Migracion SQL con `jsonb_array_elements` que extrajo URLs del JSON legacy `users_honors.images` hacia filas en `evidence_files` con FK `user_honor_id`. El servicio de honores usa dual-read (evidence_files primario, JSON fallback).
- **UpdateActivityDto**: Acepta `club_section_ids` para reasociar secciones en actividades conjuntas. Usa patron upsert (activar/desactivar) por el unique constraint `(activity_id, club_section_id)`.
- **FCM realtime invalidation**: Job type `realtime.invalidate` en la cola `notifications` (BullMQ). API pública: `NotificationsService.sendSilentToSection({ sectionId, resource, action, entityId, actorId, timestamp })` (`RealtimeInvalidatePayload`; `resource` admite hoy `activities` y `members`). El processor (`NotificationsProcessor.handleRealtimeInvalidate`) consulta `user_fcm_tokens` filtrando por `users.club_role_assignments.club_section_id` + grants activos y excluye al actor. Payload FCM: `data: { type: 'cache_invalidate', sectionId, resource, action: CREATED|UPDATED|DELETED, entityId, actorId, timestamp }` — data-only, APNS `content-available:1`, Android high priority. Se dispara como fire-and-forget (sin `await`) desde `ActivitiesService` (`activities`) y desde `ClubsService`, `UnitsService` y `MembershipRequestsService` (`members`).
- **i18n generic catalogs (12 nuevas tablas)**: Approach X extendido a 12 catálogos genéricos. Migraciones bundled `20260511120000_geography_translations` (countries/unions/local_fields/districts/churches) y `20260511130000_reference_translations` (relationship_types UUID FK / allergies / diseases / medicines / club_types / club_ideals con `name`+`ideal` / activity_types). Hoy `prisma/schema.prisma` tiene 27 modelos `*_translations`. Cada tabla `_translations`: BIGSERIAL PK + FK con `ON DELETE CASCADE` + `CHECK ("locale" <> 'es')` + `UNIQUE (<fk>, locale)`. `AdminGeographyService` ahora inyecta `TranslationService`; `AdminReferenceService` ya lo tenía. Reads admin incluyen `translations` para hidratar form de edit; reads públicos en `catalogs.service.ts` permanecen locale-agnostic (i18n admin-only en este cambio). club-ideals usa explícito `fields: ['name', 'ideal']` en `upsertTranslations` (NOT default `['name', 'description']`).

## Documentación

- Referencia operativa actual: `README.md`
- Índice de documentación local: `docs/README.md`
- Fuente funcional global (workspace `sacdia`): `../docs` (API: `../docs/api/ENDPOINTS-LIVE-REFERENCE.md`; DB: `../docs/database/SCHEMA-REFERENCE.md`)
- Adaptador para agentes: `AGENTS.md`

## CI/CD

- Runtime: Node 24 (`NODE_VERSION: '24.13.1'` en `.github/workflows/ci.yml`; `engines.node: >=24 <25`) + pnpm 10 + `actions/setup-node@v4`
- `FORCE_JAVASCRIPT_ACTIONS_TO_NODE24=true` sigue habilitado para que las acciones JavaScript corran alineadas con Node 24.
- Deploy: Render.com (`render.yaml`, service "API Sacdia", Free plan; `prisma migrate deploy` runs at the end of the build, no preDeploy)
- ESLint: reglas `no-unsafe-*` deshabilitadas para compatibilidad con Prisma (8328 → 0 errores)
- Jest: `transformIgnorePatterns: []` para paquetes ESM; el transform es `test/transformers/ts-jest-import-meta.transformer.js` (ts-jest + reescritura de `import.meta` en `node_modules`, que NestJS 12 usa); `prisma generate` corre antes de los tests
- Unit tests: bloqueantes; el job ya no usa `continue-on-error`
- Dependency audit: job `Dependency Audit` corre `pnpm run audit:security` (high/critical + allowlist). Bloqueante.
- Rate limiting: `@nestjs/throttler` usa storage Redis distribuido cuando `REDIS_URL` está configurado.
  En producción, Redis es requerido y la app falla al iniciar si falta, es inválido o no conecta.
  En `NODE_ENV=development` los límites son más altos (30/s, 200/10s, 1000/min) para soportar fetches paralelos del admin.
- BullMQ: handlers `error`/`failed` en workers para prevenir crashes por desconexión de Redis
- `process.on('uncaughtException'/'unhandledRejection')` como red de seguridad en producción
