import {
  allClassifiedEntityTypes,
  AUDIT_CATEGORIES,
  categoryOfEntityType,
  countChanges,
  deriveCategory,
  adminSegmentOfSummary,
  adminSegmentsOfCategory,
  allClassifiedAdminSegments,
  deriveClient,
  deriveKind,
  entityTypesOfCategory,
  maskLoginIdentifier,
} from './audit-log-classification';

describe('audit-log-classification', () => {
  describe('deriveKind', () => {
    it.each([
      ['auth', 'succeeded', 'sessions'],
      ['auth', 'failed', 'sessions'],
      ['supervised_login', 'succeeded', 'sessions'],
      ['supervised_login', 'failed', 'sessions'],
      ['clubs', 'succeeded', 'changes'],
      ['clubs', 'failed', 'failed'],
    ])('%s / %s -> %s', (entity_type, result, expected) => {
      expect(deriveKind({ entity_type, result })).toBe(expected);
    });
  });

  describe('categoryOfEntityType', () => {
    // Every entity_type the contract saw in Neon development.
    const NEON_ENTITY_TYPES =
      `auth admin users annual-folders guardianships camporees materials certifications clubs
      club-sections certificate-bulk-imports requests investiture-requests union-camporees insurance local-fields
      camporee-events validation guardianship_consent_evidence monthly-reports payment-orders unions linked_device
      camporee-order-products activities local-camporees resources membership_request evidence-review
      resource-categories guardianship notifications award-categories camporee-orders role_assignment districts club
      annual-ranking-configs ranking-weights support camporee-event-templates finances role_permissions inventory
      camporee-judges service_credentials club-roles investiture supervised_login dependent_profile camporee-staff
      investiture-pastor-quota divisions camporee-supply-payments enrollments member-ranking-weights system-config
      dependent ranking-tiers cron_job club_section club_role_assignment ecclesiastical_year users_roles
      member-rankings club_enrollments`.split(/\s+/);

    // `admin` is classified by its route segment (deriveCategory), not by type.
    it.each(NEON_ENTITY_TYPES.filter((type) => type !== 'admin'))(
      'classifies %s (never `other`)',
      (type) => {
        expect(categoryOfEntityType(type)).not.toBe('other');
      },
    );

    // Every entity_type the services emit (recordEvent, critical writer, @Audit).
    const EMITTED_ENTITY_TYPES =
      `ENROLLMENT USER_HONOR annual_membership class club club_enrollments club_members
      club_role_assignment club_section cron_job dependent dependent_profile director_succession_plan guardianship
      guardianship_consent_evidence honor linked_device membership_request monthly-reports monthly_report
      notification_category_settings role_permissions roles role_requirements service_credentials supervised_login system_config user
      users_permissions users_roles ecclesiastical_year`.split(/\s+/);

    it.each(EMITTED_ENTITY_TYPES)('classifies emitted type %s', (type) => {
      expect(categoryOfEntityType(type)).not.toBe('other');
    });

    it.each([
      ['auth', 'access'],
      ['users_roles', 'permissions'],
      ['roles', 'permissions'],
      ['users', 'people'],
      ['dependent_profile', 'family'],
      ['club', 'clubs'],
      ['camporees', 'activities'],
      ['certifications', 'certificates'],
      ['payment-orders', 'finance'],
      ['cron_job', 'system'],
    ])('%s is %s', (type, category) => {
      expect(categoryOfEntityType(type)).toBe(category);
    });

    it('an unknown entity_type is `other`', () => {
      expect(categoryOfEntityType('something-new')).toBe('other');
    });

    it('every category but `other` lists entity types, and the lists do not overlap', () => {
      const seen = new Set<string>();
      for (const category of AUDIT_CATEGORIES.filter((c) => c !== 'other')) {
        const types = entityTypesOfCategory(category);
        expect(types.length).toBeGreaterThan(0);
        for (const type of types) {
          expect(seen.has(type)).toBe(false);
          seen.add(type);
          expect(categoryOfEntityType(type)).toBe(category);
        }
      }
      expect([...seen].sort()).toEqual(allClassifiedEntityTypes().sort());
    });
  });

  describe('deriveCategory (admin routes)', () => {
    const admin = (summary: string | null, entity_type = 'admin') =>
      deriveCategory({ entity_type, summary });

    it.each([
      ['PATCH /api/v1/admin/users/:id/approval', 'people'],
      ['DELETE /api/v1/admin/users/:id/mfa', 'people'],
      ['PUT /api/v1/admin/rbac/roles/:id/permissions', 'permissions'],
      ['POST /api/v1/admin/certifications', 'certificates'],
      [
        'POST /api/v1/admin/certificate-bulk-imports/[REDACTED]/items/x/approve',
        'certificates',
      ],
      ['POST /api/v1/admin/quarterly-reports/generate', 'activities'],
      ['POST /api/v1/admin/districts', 'clubs'],
      ['POST /api/v1/admin/finance-categories', 'finance'],
      ['PATCH /api/v1/admin/support/reports/:id/status', 'system'],
      ['GET /api/v1/admin/audit-logs', 'system'],
    ])('%s -> %s', (summary, expected) => {
      expect(admin(summary)).toBe(expected);
      expect(admin(summary, '[REDACTED]')).toBe(expected);
    });

    it('redacted, unknown or missing segment is `other`', () => {
      expect(admin('POST /api/v1/admin/[REDACTED]/[REDACTED]/approve')).toBe(
        'other',
      );
      expect(admin('POST /api/v1/admin/brand-new-thing')).toBe('other');
      expect(admin('POST /api/v1/other/users')).toBe('other');
      expect(admin(null)).toBe('other');
      expect(admin('POST /api/v1/admin')).toBe('other');
    });

    it('does not match a longer segment by prefix', () => {
      expect(admin('POST /api/v1/admin/honors-catalog/assets')).toBe(
        'certificates',
      );
      expect(adminSegmentOfSummary('POST /api/v1/admin/honors/1')).toBe(
        'honors',
      );
    });

    it('non-admin entity types keep the table', () => {
      expect(
        deriveCategory({
          entity_type: 'clubs',
          summary: 'POST /api/v1/admin/users',
        }),
      ).toBe('clubs');
    });

    it('segment lists are disjoint across categories and never `other`', () => {
      const seen = new Set<string>();
      for (const category of AUDIT_CATEGORIES.filter((c) => c !== 'other')) {
        for (const segment of adminSegmentsOfCategory(category)) {
          expect(seen.has(segment)).toBe(false);
          seen.add(segment);
        }
      }
      expect([...seen].sort()).toEqual(allClassifiedAdminSegments().sort());
    });
  });

  describe('countChanges', () => {
    it.each([
      [null, 0],
      ['x', 0],
      [[], 0],
      [{}, 0],
      // before/after objects: keys whose value differs (union of keys)
      [
        {
          before: { status: 'PENDING_REVIEW' },
          after: { status: 'APPROVED', reason: null, expires_at: 'x' },
        },
        2,
      ],
      [{ before: { a: 1, b: 2 }, after: { a: 1, b: 3 } }, 1],
      [{ before: { a: 1 }, after: { a: 1 } }, 0],
      [{ before: { a: { n: 1 } }, after: { a: { n: 1 } } }, 0],
      // empty values (missing, null, '', []) are equal: empty -> empty is no change
      [
        {
          before: { status: 'PENDING_REVIEW' },
          after: { status: 'APPROVED', reason: null, expires_at: '2026-12-31' },
        },
        2,
      ],
      [
        { before: { a: '', b: [], c: null }, after: { a: null, b: '', d: [] } },
        0,
      ],
      [{ before: { a: null }, after: { a: 'x' } }, 1],
      [{ from_reason: null, to_reason: '' }, 0],
      // temporal / metadata beside before/after do not count
      [
        {
          before: { a: 1 },
          after: { a: 2 },
          temporal: { x: 1 },
          via: 'panel',
          method: 'PATCH',
        },
        1,
      ],
      // added / removed win over before/after arrays
      [
        {
          before: ['a', 'b'],
          after: ['a', 'c'],
          added: ['c'],
          removed: ['b', 'z'],
        },
        3,
      ],
      [{ added: ['c'] }, 1],
      // from_X / to_X pairs count once, plus the remaining flat keys
      [{ from_status: 'A', to_status: 'B' }, 1],
      [{ from_status: 'A', to_status: 'B', reason: 'x', year: 2026 }, 3],
      [{ from_only: 'A' }, 1],
      // flat
      [{ a: 1, b: 2, c: 3 }, 3],
    ])('%j -> %s', (changes, expected) => {
      expect(countChanges(changes)).toBe(expected);
    });

    it('before/after arrays without added/removed count the symmetric difference', () => {
      expect(countChanges({ before: [1, 2], after: [2, 3] })).toBe(2);
    });
  });

  describe('deriveClient', () => {
    const row = (
      user_agent: string | undefined,
      extra: Partial<Parameters<typeof deriveClient>[0]> = {},
    ) => ({
      actor_kind: 'user',
      source: 'http',
      request_context: user_agent === undefined ? {} : { user_agent },
      ...extra,
    });

    it.each([
      ['SACDIA/1.4.2 (iPhone; iOS 19.1; iPhone16,2)'],
      ['SACDIA/1.4.2 (Android 15; Google Pixel 9)'],
      ['Dart/3.11 (dart:io)'],
      ['sacdia-app'],
    ])('app: %s', (ua) => {
      expect(deriveClient(row(ua))).toBe('app');
    });

    it.each([
      ['node'],
      ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15'],
      ['SACDIAAdmin/1.0'],
    ])('panel: %s', (ua) => {
      expect(deriveClient(row(ua))).toBe('panel');
    });

    it('system when the actor is the system, whatever the User-Agent', () => {
      expect(deriveClient(row('node', { actor_kind: 'system' }))).toBe(
        'system',
      );
    });

    it('system for a service event with no actor (cron, workers)', () => {
      expect(
        deriveClient({
          actor_kind: 'anonymous',
          actor_user_id: null,
          source: 'service',
          request_context: null,
        }),
      ).toBe('system');
    });

    it('null (unknown) when a person acted and no User-Agent was stored', () => {
      expect(
        deriveClient({
          actor_kind: 'user',
          actor_user_id: 'u-1',
          source: 'service',
          request_context: null,
        }),
      ).toBeNull();
      expect(deriveClient(row(undefined, { actor_user_id: 'u-1' }))).toBeNull();
    });

    it('other for an unknown agent, or an http row with no actor and no agent', () => {
      expect(deriveClient(row('curl/8.4.0', { actor_user_id: 'u-1' }))).toBe(
        'other',
      );
      expect(
        deriveClient({
          actor_kind: 'anonymous',
          actor_user_id: null,
          source: 'http',
          request_context: null,
        }),
      ).toBe('other');
    });

    it('a service event WITH a request context is classified by its agent', () => {
      expect(
        deriveClient({
          actor_kind: 'user',
          actor_user_id: 'u-1',
          source: 'service',
          request_context: { user_agent: 'SACDIA/2.0 (iOS)' },
        }),
      ).toBe('app');
    });
  });

  describe('maskLoginIdentifier', () => {
    it('keeps 4 characters of the local part and the whole domain', () => {
      expect(maskLoginIdentifier('tomas.aguilar@correo.org')).toBe(
        'toma•••@correo.org',
      );
    });

    it('keeps only the first character when the local part has 4 or fewer', () => {
      expect(maskLoginIdentifier('ana@correo.org')).toBe('a•••@correo.org');
      expect(maskLoginIdentifier('toma@correo.org')).toBe('t•••@correo.org');
      expect(maskLoginIdentifier('tomas@correo.org')).toBe(
        'toma•••@correo.org',
      );
    });

    it('never contains the rest of the local part', () => {
      expect(maskLoginIdentifier('tomas.aguilar@correo.org')).not.toContain(
        'aguilar',
      );
    });

    it('masks a login handle (no domain) the same way', () => {
      expect(maskLoginIdentifier('ana-7kq4m9tx')).toBe('ana-•••');
    });

    it('trims and bounds the stored value', () => {
      expect(maskLoginIdentifier('  tomas@x.org ')).toBe('toma•••@x.org');
      expect(
        maskLoginIdentifier(`a@${'d'.repeat(300)}`).length,
      ).toBeLessThanOrEqual(100);
    });
  });
});
