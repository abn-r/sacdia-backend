import { ZonedBusinessTimeService } from '../common/clock/zoned-business-time.service';
import { ServiceCredentialReviewScopeService } from '../common/authorization/service-credential-review-scope.service';
import {
  AppConflictException,
  AppException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { StorageBucketAlias } from '../common/services/file-storage.service';
import { RoleRequirementService } from '../role-requirements/role-requirement.service';
import { ServiceCredentialReviewService } from './service-credential-review.service';
import {
  makeCredential,
  newFakeDb,
  newFakePrisma,
  type FakeAssignment,
  type FakeDb,
} from './service-credentials.testing';

const NOW = new Date('2026-11-10T18:00:00.000Z');
const YEAR = 5;

// People
const U1 = '00000001-0000-4000-8000-000000000001'; // club A (field 1, district 10)
const U2 = '00000002-0000-4000-8000-000000000002'; // club B (field 1, district 11)
const U3 = '00000003-0000-4000-8000-000000000003'; // club C (field 2, district 20)
const U4 = '00000004-0000-4000-8000-000000000004'; // no club assignment
// Reviewers
const LF1 = 'aaaaaaa1-0000-4000-8000-000000000001';
const LF2 = 'aaaaaaa2-0000-4000-8000-000000000002';
const COORD = 'bbbbbbb1-0000-4000-8000-000000000001';
const PASTOR = 'ccccccc1-0000-4000-8000-000000000001';
const PASTOR_OFF = 'ccccccc2-0000-4000-8000-000000000002';
const ADMIN = 'ddddddd1-0000-4000-8000-000000000001';
const SUPER = 'ddddddd2-0000-4000-8000-000000000002';
const ADMIN_NO_TERRITORY = 'ddddddd3-0000-4000-8000-000000000003';
const DUAL = 'eeeeeee1-0000-4000-8000-000000000001'; // pastor + director-lf

const PERM = 'service_credentials:review';

type Profile = { roles: string[]; localFieldId?: number; noPerm?: boolean };
const PROFILES: Record<string, Profile> = {
  [LF1]: { roles: ['director-lf', 'user'], localFieldId: 1 },
  [LF2]: { roles: ['assistant-lf'], localFieldId: 2 },
  [COORD]: { roles: ['zone-coordinator'] },
  [PASTOR]: { roles: ['pastor'] },
  [PASTOR_OFF]: { roles: ['pastor'] },
  [ADMIN]: { roles: ['admin'], localFieldId: 1 },
  [SUPER]: { roles: ['super-admin'] },
  [ADMIN_NO_TERRITORY]: { roles: ['admin'] },
  [DUAL]: { roles: ['pastor', 'director-lf'], localFieldId: 1 },
};

function resolved(userId: string) {
  const profile = PROFILES[userId] ?? { roles: ['user'] };
  return {
    profile: { user_id: userId },
    authorization: {
      grants: {
        global_roles: profile.roles.map((role_name) => ({
          role_name,
          permissions: role_name === 'user' ? [] : [PERM],
        })),
        club_assignments: [],
      },
      effective: {
        scope: {
          global: profile.localFieldId
            ? { local_field: { id: profile.localFieldId } }
            : {},
        },
      },
    },
  };
}

function assignment(
  user_id: string,
  sectionId: number,
  clubId: number,
  localFieldId: number,
  districtId: number,
  overrides: Partial<FakeAssignment> = {},
): FakeAssignment {
  return {
    user_id,
    active: true,
    status: 'active',
    ecclesiastical_year_id: YEAR,
    start_date: new Date('2026-01-01T00:00:00Z'),
    club_section_id: sectionId,
    roles: { role_name: 'counselor' },
    club_sections: {
      club_section_id: sectionId,
      club_types: { name: 'Conquistadores' },
      clubs: {
        club_id: clubId,
        name: `Club ${clubId}`,
        local_field_id: localFieldId,
        districlub_type_id: districtId,
        local_fields: { name: `Campo ${localFieldId}` },
      },
    },
    ...overrides,
  };
}

function setup() {
  const db: FakeDb = newFakeDb();
  db.users = [
    [U1, 'Ana', 'Pérez', 'Gómez'],
    [U2, 'Beto', 'Ruiz', null],
    [U3, 'Carla', 'Soto', null],
    [U4, 'Dani', 'Vega', null],
  ].map(([user_id, name, paternal_last_name, maternal_last_name]) => ({
    user_id: user_id as string,
    name: name as string,
    paternal_last_name: paternal_last_name as string,
    maternal_last_name: maternal_last_name,
    user_image: null,
  }));
  db.assignments = [
    assignment(U1, 101, 1, 1, 10),
    assignment(U2, 102, 2, 1, 11),
    assignment(U3, 103, 3, 2, 20),
    // Reviewers that also sit in a club (for the self-review rule).
    assignment(LF1, 101, 1, 1, 10),
  ];
  db.pastorDistricts.set(PASTOR, [10]);
  db.pastorDistricts.set(PASTOR_OFF, [10]);
  db.pastorDistricts.set(DUAL, [10]);
  db.eligiblePastors.add(PASTOR);
  db.eligiblePastors.add(DUAL);
  // PASTOR_OFF holds the assignment but is not an eligible pastor.

  const prisma = newFakePrisma(db);
  const authorizationContext = {
    resolveUserAuthorization: jest.fn(async (id: string) => resolved(id)),
  };
  const coordination = {
    getEffectiveCoordinatorSectionIds: jest.fn(async (id: string) =>
      id === COORD ? [102] : [],
    ),
  };
  const ecclesiasticalYear = {
    getCurrentYear: jest.fn(async () => ({ year_id: YEAR })),
  };
  const scope = new ServiceCredentialReviewScopeService(
    prisma as never,
    authorizationContext as never,
    coordination as never,
    ecclesiasticalYear as never,
  );
  const storage = {
    getSignedDownloadUrl: jest.fn(
      async (_bucket: StorageBucketAlias, key: string) =>
        `https://signed.example/${key}`,
    ),
  };
  const audit = {
    write: jest.fn(async () => ({ auditLogId: BigInt(1), replayed: false })),
  };
  const notifications = { notifySafe: jest.fn(async () => undefined) };
  const years = {
    getCurrentYear: jest.fn(async () => ({
      year_id: YEAR,
      start_date: new Date('2026-01-01T00:00:00.000Z'),
      end_date: new Date('2026-12-31T00:00:00.000Z'),
    })),
  };
  const service = new ServiceCredentialReviewService(
    prisma as never,
    scope,
    storage as never,
    audit as never,
    notifications as never,
    { now: () => NOW },
    new ZonedBusinessTimeService(),
    years as never,
  );
  const add = (userId: string, overrides = {}) => {
    const row = makeCredential({ user_id: userId, ...overrides });
    db.credentials.push(row);
    return row;
  };
  return {
    db,
    prisma,
    service,
    scope,
    storage,
    audit,
    notifications,
    years,
    add,
  };
}

const query = (overrides = {}) => ({ page: 1, limit: 20, ...overrides });

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error instanceof AppException
      ? { code: error.code, status: error.getStatus() }
      : String(error);
  }
  return undefined;
}

const ownersOf = (result: { items: Array<{ user: { user_id: string } }> }) =>
  result.items.map((item) => item.user.user_id).sort();

describe('ServiceCredentialReviewService scope', () => {
  it('Local Field sees its own field only (in and out)', async () => {
    const { service, add } = setup();
    add(U1);
    add(U2);
    add(U3);
    expect(ownersOf(await service.list(LF1, query()))).toEqual([U1, U2]);
    expect(ownersOf(await service.list(LF2, query()))).toEqual([U3]);
  });

  it('a coordinator sees the sections of their assignments only', async () => {
    const { service, add } = setup();
    add(U1);
    add(U2);
    add(U3);
    expect(ownersOf(await service.list(COORD, query()))).toEqual([U2]);
  });

  it('a pastor sees the districts they are assigned to, only while eligible', async () => {
    const { service, add } = setup();
    add(U1);
    add(U2);
    add(U3);
    expect(ownersOf(await service.list(PASTOR, query()))).toEqual([U1]);
    expect(ownersOf(await service.list(PASTOR_OFF, query()))).toEqual([]);
  });

  it('super-admin sees everyone, even people without a club', async () => {
    const { service, add } = setup();
    add(U1);
    add(U3);
    add(U4);
    expect(ownersOf(await service.list(SUPER, query()))).toEqual([U1, U3, U4]);
  });

  it('admin only sees the people of the clubs of their territory', async () => {
    const { service, add } = setup();
    add(U1);
    add(U3);
    add(U4);
    expect(ownersOf(await service.list(ADMIN, query()))).toEqual([U1]);
  });

  it('admin without a territory sees an empty queue', async () => {
    const { service, add } = setup();
    add(U1);
    const result = await service.list(ADMIN_NO_TERRITORY, query());
    expect(result.items).toEqual([]);
  });

  it('a reviewer without any scope sees an empty queue', async () => {
    const { service, add } = setup();
    add(U1);
    const result = await service.list(
      '99999999-0000-4000-8000-000000000009',
      query(),
    );
    expect(result.items).toEqual([]);
    expect(result.meta.total).toBe(0);
  });

  it('only an active assignment of the current year opens the scope', async () => {
    const { service, db, add } = setup();
    add(U1);
    db.assignments = [
      assignment(U1, 101, 1, 1, 10, { status: 'inactive' }),
      assignment(U1, 101, 1, 1, 10, { active: false }),
      assignment(U1, 101, 1, 1, 10, { ecclesiastical_year_id: YEAR - 1 }),
    ];
    expect(ownersOf(await service.list(LF1, query()))).toEqual([]);
    // Super-admin does not need an assignment.
    expect(ownersOf(await service.list(SUPER, query()))).toEqual([U1]);
  });

  it('out-of-scope detail, approve and reject are 404', async () => {
    const { service, add } = setup();
    const outside = add(U3);
    const expected = {
      code: ErrorCode.SERVICE_CREDENTIAL_NOT_FOUND,
      status: 404,
    };
    expect(
      await failure(service.getDetail(LF1, outside.credential_id)),
    ).toEqual(expected);
    expect(
      await failure(service.approve(LF1, outside.credential_id, {})),
    ).toEqual(expected);
    expect(
      await failure(
        service.reject(LF1, outside.credential_id, { reason: 'No es legible' }),
      ),
    ).toEqual(expected);
    expect(outside.status).toBe('PENDING_REVIEW');
  });

  it('unconfirmed and withdrawn credentials never reach a reviewer', async () => {
    const { service, add } = setup();
    const draft = add(U1, { upload_status: 'PENDING_UPLOAD' });
    const withdrawn = add(U1, { active: false });
    expect((await service.list(LF1, query())).items).toEqual([]);
    expect(
      await failure(service.getDetail(LF1, draft.credential_id)),
    ).toMatchObject({ status: 404 });
    expect(
      await failure(service.approve(LF1, withdrawn.credential_id, {})),
    ).toMatchObject({ status: 404 });
  });
});

describe('ServiceCredentialReviewService decisions', () => {
  it('approves, stores the reviewer and the role through which scope was granted', async () => {
    const { service, add, audit, notifications } = setup();
    const row = add(U1);

    const result = await service.approve(LF1, row.credential_id, {});

    expect(row).toMatchObject({
      status: 'APPROVED',
      reviewed_by_id: LF1,
      reviewer_role: 'director-lf',
      reviewed_at: NOW,
      decision_reason: null,
    });
    expect(row.expires_at?.toISOString()).toBe('2026-12-31T00:00:00.000Z');
    expect(result).toMatchObject({
      status: 'APPROVED',
      reviewer_role: 'director-lf',
      expires_at: '2026-12-31',
    });
    expect(audit.write).toHaveBeenCalledTimes(1);
    const [, event] = audit.write.mock.calls[0] as unknown as [
      unknown,
      Record<string, any>,
    ];
    expect(event).toMatchObject({
      entityType: 'service_credentials',
      entityId: row.credential_id,
      action: 'SERVICE_CREDENTIAL_APPROVED',
      eventKey: `service-credential:approved:${row.credential_id}`,
      actor: { kind: 'user', userId: LF1, roleName: 'director-lf' },
      target: { userId: U1 },
      before: { status: 'PENDING_REVIEW' },
      after: { status: 'APPROVED', expires_at: '2026-12-31' },
      result: 'succeeded',
    });
    expect(notifications.notifySafe).toHaveBeenCalledWith(
      U1,
      expect.any(String),
      expect.stringContaining('aprobada'),
      expect.objectContaining({
        entity_id: row.credential_id,
        action: 'approved',
      }),
      'service-credentials:reviewed',
    );
  });

  it('rejects with a reason, clears expiry and notifies with the reason', async () => {
    const { service, add, audit, notifications } = setup();
    const row = add(U2);

    await service.reject(COORD, row.credential_id, {
      reason: 'Archivo ilegible',
    });

    expect(row).toMatchObject({
      status: 'REJECTED',
      reviewed_by_id: COORD,
      reviewer_role: 'zone-coordinator',
      decision_reason: 'Archivo ilegible',
      expires_at: null,
    });
    const [, event] = audit.write.mock.calls[0] as unknown as [
      unknown,
      Record<string, any>,
    ];
    expect(event.action).toBe('SERVICE_CREDENTIAL_REJECTED');
    expect(event.after).toMatchObject({
      status: 'REJECTED',
      reason: 'Archivo ilegible',
    });
    expect(notifications.notifySafe).toHaveBeenCalledWith(
      U2,
      expect.any(String),
      expect.stringContaining('Archivo ilegible'),
      expect.objectContaining({ action: 'rejected' }),
      'service-credentials:reviewed',
    );
  });

  it('writes the role of the channel that covers the person', async () => {
    const { service, add } = setup();
    const byPastor = add(U1);
    await service.approve(PASTOR, byPastor.credential_id, {});
    expect(byPastor.reviewer_role).toBe('pastor');

    const byAdmin = add(U1);
    await service.approve(ADMIN, byAdmin.credential_id, {});
    expect(byAdmin.reviewer_role).toBe('admin');

    const bySuper = add(U4);
    await service.approve(SUPER, bySuper.credential_id, {});
    expect(bySuper.reviewer_role).toBe('super-admin');
  });

  it('with several roles the first channel in priority order wins (Local Field before pastor)', async () => {
    const { service, add } = setup();
    const row = add(U1);
    await service.approve(DUAL, row.credential_id, {});
    expect(row.reviewer_role).toBe('director-lf');
  });

  it('nobody reviews their own credential, not even an admin', async () => {
    const { service, add, db } = setup();
    const own = add(LF1);
    const adminOwn = add(ADMIN);
    const expected = {
      code: ErrorCode.SERVICE_CREDENTIAL_SELF_REVIEW,
      status: 403,
    };
    expect(await failure(service.approve(LF1, own.credential_id, {}))).toEqual(
      expected,
    );
    expect(
      await failure(
        service.reject(LF1, own.credential_id, { reason: 'Motivo claro' }),
      ),
    ).toEqual(expected);
    expect(
      await failure(service.approve(ADMIN, adminOwn.credential_id, {})),
    ).toEqual(expected);
    expect(db.credentials.every((c) => c.status === 'PENDING_REVIEW')).toBe(
      true,
    );
    // And their own row never shows up in their queue.
    expect((await service.list(LF1, query())).items).toEqual([]);
  });

  it('answers 409 when it is not pending any more', async () => {
    const { service, add } = setup();
    const approved = add(U1, { status: 'APPROVED' });
    const rejected = add(U1, { status: 'REJECTED' });
    const expected = {
      code: ErrorCode.SERVICE_CREDENTIAL_NOT_PENDING,
      status: 409,
    };
    expect(
      await failure(service.approve(LF1, approved.credential_id, {})),
    ).toEqual(expected);
    expect(
      await failure(
        service.reject(LF1, rejected.credential_id, { reason: 'Otra vez' }),
      ),
    ).toEqual(expected);
  });

  it('a lost race (already decided between read and write) is 409 and writes no audit', async () => {
    const { service, add, prisma, audit, notifications } = setup();
    const row = add(U1);
    prisma.service_credentials.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await failure(service.approve(LF1, row.credential_id, {}))).toEqual({
      code: ErrorCode.SERVICE_CREDENTIAL_NOT_PENDING,
      status: 409,
    });
    expect(audit.write).not.toHaveBeenCalled();
    expect(notifications.notifySafe).not.toHaveBeenCalled();
  });

  it.each([['2026-11-10'], ['2025-01-01'], ['2030-01-01'], [undefined]])(
    'ignores the body expires_at (%s): the year in force sets the validity',
    async (expires_at) => {
      const { service, add } = setup();
      const row = add(U1);
      await service.approve(LF1, row.credential_id, { expires_at });
      expect(row.status).toBe('APPROVED');
      expect(row.expires_at?.toISOString()).toBe('2026-12-31T00:00:00.000Z');
    },
  );

  it('the course date does not decide: a course of last year expires at the end of the year in force', async () => {
    const { service, add } = setup();
    const row = add(U1, { completed_at: dayOf('2025-12-10') });
    const result = await service.approve(LF1, row.credential_id, {});
    expect(result).toMatchObject({
      status: 'APPROVED',
      expires_at: '2026-12-31',
      validity: 'expiring',
    });
  });

  it('uses the end of whatever year is in force (not the calendar)', async () => {
    const { service, add, years } = setup();
    years.getCurrentYear.mockResolvedValue({
      year_id: YEAR,
      start_date: dayOf('2026-07-01'),
      end_date: dayOf('2027-06-30'),
    });
    const row = add(U1);
    await service.approve(LF1, row.credential_id, {});
    expect(row.expires_at?.toISOString()).toBe('2027-06-30T00:00:00.000Z');
  });

  it.each([
    [ErrorCode.CLASS_ACTIVE_YEAR_NOT_FOUND, 404],
    [ErrorCode.ECCLESIASTICAL_YEAR_AMBIGUOUS, 409],
  ])(
    'the year service failing with %s fails the approve and writes nothing',
    async (code, status) => {
      const { service, add, years, audit } = setup();
      years.getCurrentYear.mockRejectedValue(
        status === 404
          ? new AppNotFoundException(code)
          : new AppConflictException(code),
      );
      const row = add(U1);
      expect(
        await failure(service.approve(LF1, row.credential_id, {})),
      ).toEqual({ code, status });
      expect(row.status).toBe('PENDING_REVIEW');
      expect(audit.write).not.toHaveBeenCalled();
    },
  );

  it('rejecting never needs a year', async () => {
    const { service, add, years } = setup();
    years.getCurrentYear.mockRejectedValue(
      new AppNotFoundException(ErrorCode.CLASS_ACTIVE_YEAR_NOT_FOUND),
    );
    const row = add(U1);
    await service.reject(LF1, row.credential_id, {
      reason: 'Archivo ilegible',
    });
    expect(row.status).toBe('REJECTED');
  });

  it('a failing audit write rolls the decision back to an error (no notification)', async () => {
    const { service, add, audit, notifications } = setup();
    const row = add(U1);
    audit.write.mockRejectedValueOnce(new Error('audit down'));
    await expect(service.approve(LF1, row.credential_id, {})).rejects.toThrow(
      'audit down',
    );
    expect(notifications.notifySafe).not.toHaveBeenCalled();
  });

  it('after an approval RoleRequirementService reports the requirement as MET', async () => {
    const { service, add, prisma } = setup();
    const row = add(U1);
    const requirements = new RoleRequirementService();
    const db = {
      ...prisma,
      role_requirements: {
        findMany: jest.fn(async () => [
          {
            requirement_type: 'COUNSELOR_TRAINING',
            mode: 'INFO',
            effective_from: null,
            equivalent_certification_id: null,
            roles: { role_name: 'director' },
          },
        ]),
      },
      users_certifications: { findMany: jest.fn(async () => []) },
    };
    const evaluate = async () =>
      (
        await requirements.evaluate(db as never, {
          userIds: [U1],
          roleNames: ['director'],
          clubTypeId: 1,
          today: NOW,
        })
      ).get(U1)?.[0].status;

    expect(await evaluate()).toBe('PENDING_REVIEW');
    await service.approve(LF1, row.credential_id, {});
    expect(await evaluate()).toBe('MET');
  });

  it('a rejection leaves the requirement MISSING', async () => {
    const { service, add, prisma } = setup();
    const row = add(U1);
    await service.reject(LF1, row.credential_id, { reason: 'Sin firma' });
    const requirements = new RoleRequirementService();
    const db = {
      ...prisma,
      role_requirements: {
        findMany: jest.fn(async () => [
          {
            requirement_type: 'COUNSELOR_TRAINING',
            mode: 'INFO',
            effective_from: null,
            equivalent_certification_id: null,
            roles: { role_name: 'director' },
          },
        ]),
      },
      users_certifications: { findMany: jest.fn(async () => []) },
    };
    const result = await requirements.evaluate(db as never, {
      userIds: [U1],
      roleNames: ['director'],
      clubTypeId: 1,
      today: NOW,
    });
    expect(result.get(U1)?.[0].status).toBe('MISSING');
  });
});

describe('ServiceCredentialReviewService reads', () => {
  it('lists pending by default, with counts over the whole scope', async () => {
    const { service, add } = setup();
    add(U1);
    add(U2);
    add(U2, {
      status: 'APPROVED',
      reviewer_role: 'director-lf',
      reviewed_at: NOW,
    });
    add(U1, { status: 'REJECTED' });
    add(U3); // out of scope: not counted

    const result = await service.list(LF1, query());

    expect(result.items).toHaveLength(2);
    expect(result.items.every((item) => item.status === 'PENDING_REVIEW')).toBe(
      true,
    );
    expect(result.meta).toEqual({
      page: 1,
      limit: 20,
      total: 2,
      counts: {
        pending: 2,
        approved: 1,
        rejected: 1,
        approved_expiring: 0,
        approved_expired: 0,
      },
      pending_late: 2,
      oldest_pending: expect.objectContaining({ name: expect.any(String) }),
      local_fields: [{ id: 1, name: 'Campo 1' }],
    });

    const approved = await service.list(LF1, query({ status: 'APPROVED' }));
    expect(approved.items).toHaveLength(1);
    expect(approved.items[0]).toMatchObject({
      reviewer_role: 'director-lf',
      reviewed_at: NOW.toISOString(),
    });
    expect(approved.meta.total).toBe(1);
    expect(approved.meta.counts).toEqual(result.meta.counts);
  });

  it('items carry no course_year and the list does not read the year service', async () => {
    const { service, add, years } = setup();
    add(U1);
    years.getCurrentYear.mockClear();
    const result = await service.list(LF1, query());
    expect(result.items[0]).not.toHaveProperty('course_year');
    expect(result.items[0]).not.toHaveProperty('current_year');
    expect(years.getCurrentYear).not.toHaveBeenCalled();
  });

  it('paginates', async () => {
    const { service, add } = setup();
    for (let index = 0; index < 5; index += 1) add(U1);
    const second = await service.list(LF1, query({ page: 2, limit: 2 }));
    expect(second.items).toHaveLength(2);
    expect(second.meta).toMatchObject({ page: 2, limit: 2, total: 5 });
  });

  it('searches by name parts, never by email or phone', async () => {
    const { service, add } = setup();
    add(U1);
    add(U2);
    expect(
      ownersOf(await service.list(LF1, query({ search: 'ana pérez' }))),
    ).toEqual([U1]);
    expect(
      ownersOf(await service.list(LF1, query({ search: 'RUIZ' }))),
    ).toEqual([U2]);
    expect(ownersOf(await service.list(LF1, query({ search: 'zzz' })))).toEqual(
      [],
    );
  });

  it('list items carry the agreed shape, the club name and no contact data or file url', async () => {
    const { service, add } = setup();
    const row = add(U1);
    const result = await service.list(LF1, query());
    const [item] = result.items;
    expect(item).toEqual({
      credential_id: row.credential_id,
      user: { user_id: U1, name: 'Ana Pérez Gómez', photo_url: null },
      club_name: 'Club 1',
      type: 'COUNSELOR_TRAINING',
      completed_at: '2026-05-20',
      status: 'PENDING_REVIEW',
      created_at: row.created_at.toISOString(),
      reviewed_at: null,
      reviewer_role: null,
      reviewer_name: null,
      decision_reason: null,
      expires_at: null,
      owner_roles: ['counselor'],
      club_type: 'conquistadores',
      local_field_name: 'Campo 1',
      file_kind: 'pdf',
      validity: null,
      previous: null,
      next: null,
    });
    expect(JSON.stringify(result)).not.toMatch(
      /email|phone|file_url|object_key/,
    );
  });

  it('pending is oldest first (the queue that waits longest)', async () => {
    const { service, add } = setup();
    const newer = add(U1, { created_at: new Date('2026-09-01T00:00:00Z') });
    const older = add(U2, { created_at: new Date('2026-03-01T00:00:00Z') });
    const result = await service.list(LF1, query());
    expect(result.items.map((i) => i.credential_id)).toEqual([
      older.credential_id,
      newer.credential_id,
    ]);
  });

  it('only the detail carries a 900 s signed file url, mime type and decision data', async () => {
    const { service, add, storage } = setup();
    const row = add(U1, {
      status: 'REJECTED',
      decision_reason: 'Sin firma',
      expires_at: null,
    });

    const detail = await service.getDetail(LF1, row.credential_id);

    expect(detail).toMatchObject({
      credential_id: row.credential_id,
      file_url: `https://signed.example/${row.object_key}`,
      mime_type: 'application/pdf',
      decision_reason: 'Sin firma',
      expires_at: null,
      club_name: 'Club 1',
    });
    expect(storage.getSignedDownloadUrl).toHaveBeenCalledWith(
      StorageBucketAlias.CERTIFICATION_EVIDENCE,
      row.object_key,
      { expiresInSeconds: 900 },
    );
    storage.getSignedDownloadUrl.mockClear();
    await service.list(LF1, query({ status: 'REJECTED' }));
    expect(storage.getSignedDownloadUrl).not.toHaveBeenCalled();
  });
});

const DAY = 24 * 60 * 60 * 1000;
const dayOf = (value: string) => new Date(`${value}T00:00:00.000Z`);

describe('ServiceCredentialReviewService validity filter', () => {
  function approvedWith(add: ReturnType<typeof setup>['add']) {
    const reviewed = { status: 'APPROVED', reviewed_at: NOW };
    return {
      yesterday: add(U1, { ...reviewed, expires_at: dayOf('2026-11-09') }),
      today: add(U1, { ...reviewed, expires_at: dayOf('2026-11-10') }),
      horizon: add(U2, { ...reviewed, expires_at: dayOf('2027-01-09') }),
      beyond: add(U2, { ...reviewed, expires_at: dayOf('2027-01-10') }),
      none: add(U2, { ...reviewed, expires_at: null }),
    };
  }
  const ids = (result: { items: Array<{ credential_id: string }> }) =>
    result.items.map((item) => item.credential_id).sort();

  it('expired is strictly before today; expiring is today through today + 60 days', async () => {
    const { service, add } = setup();
    const rows = approvedWith(add);
    const approved = { status: 'APPROVED' };

    const expired = await service.list(
      LF1,
      query({ ...approved, validity: 'expired' }),
    );
    expect(ids(expired)).toEqual([rows.yesterday.credential_id]);
    expect(expired.meta.total).toBe(1);

    const expiring = await service.list(
      LF1,
      query({ ...approved, validity: 'expiring' }),
    );
    expect(ids(expiring)).toEqual(
      [rows.today.credential_id, rows.horizon.credential_id].sort(),
    );

    const all = await service.list(
      LF1,
      query({ ...approved, validity: 'all' }),
    );
    expect(all.items).toHaveLength(5);
    expect(
      Object.fromEntries(
        all.items.map((item) => [item.credential_id, item.validity]),
      ),
    ).toEqual({
      [rows.yesterday.credential_id]: 'expired',
      [rows.today.credential_id]: 'expiring',
      [rows.horizon.credential_id]: 'expiring',
      [rows.beyond.credential_id]: 'valid',
      [rows.none.credential_id]: 'none',
    });
  });

  it('counts approved_expiring and approved_expired whatever the tab and filter', async () => {
    const { service, add } = setup();
    approvedWith(add);
    add(U1);
    const result = await service.list(LF1, query());
    expect(result.meta.counts).toMatchObject({
      pending: 1,
      approved: 5,
      approved_expiring: 2,
      approved_expired: 1,
    });
    const filtered = await service.list(
      LF1,
      query({ status: 'APPROVED', validity: 'expired' }),
    );
    expect(filtered.meta.counts).toEqual(result.meta.counts);
  });

  it('is ignored with any status other than APPROVED, and validity is null there', async () => {
    const { service, add } = setup();
    approvedWith(add);
    const pending = add(U1);
    const rejected = add(U2, { status: 'REJECTED', expires_at: null });
    const p = await service.list(LF1, query({ validity: 'expired' }));
    expect(ids(p)).toEqual([pending.credential_id]);
    expect(p.items[0].validity).toBeNull();
    const r = await service.list(
      LF1,
      query({ status: 'REJECTED', validity: 'expiring' }),
    );
    expect(ids(r)).toEqual([rejected.credential_id]);
    expect(r.items[0].validity).toBeNull();
  });

  it('exposes expires_at on the approved rows for the Vigencia column', async () => {
    const { service, add } = setup();
    approvedWith(add);
    const result = await service.list(
      LF1,
      query({ status: 'APPROVED', validity: 'expired' }),
    );
    expect(result.items[0]).toMatchObject({
      expires_at: '2026-11-09',
      validity: 'expired',
    });
  });
});

describe('ServiceCredentialReviewService search and local field', () => {
  it('each word matches the person or the club name', async () => {
    const { service, add } = setup();
    add(U1);
    add(U2);
    const search = async (text: string) =>
      ownersOf(await service.list(LF1, query({ search: text })));
    expect(await search('club')).toEqual([U1, U2]);
    expect(await search('club 2')).toEqual([U2]);
    expect(await search('ana club')).toEqual([U1]);
    expect(await search('ruiz club 2')).toEqual([U2]);
    expect(await search('ana club 2')).toEqual([]);
    expect(await search('CLUB 1')).toEqual([U1]);
  });

  it('a club outside the reviewer scope never matches', async () => {
    const { service, db, add } = setup();
    add(U1);
    db.assignments.push(assignment(U1, 103, 3, 2, 20));
    expect(
      ownersOf(await service.list(LF1, query({ search: 'club 3' }))),
    ).toEqual([]);
    expect(
      ownersOf(await service.list(LF2, query({ search: 'club 3' }))),
    ).toEqual([U1]);
    expect(
      ownersOf(await service.list(SUPER, query({ search: 'club 3' }))),
    ).toEqual([U1]);
  });

  it('search counts follow the search; the oldest and late counters do not', async () => {
    const { service, add } = setup();
    add(U1, { created_at: new Date(NOW.getTime() - 20 * DAY) });
    add(U2, { created_at: new Date(NOW.getTime() - DAY) });
    const result = await service.list(LF1, query({ search: 'ruiz' }));
    expect(result.meta.counts.pending).toBe(1);
    expect(result.meta.pending_late).toBe(1);
    expect(result.meta.oldest_pending?.name).toBe('Ana Pérez Gómez');
  });

  it('local_field_id filters by the field of the club inside the scope', async () => {
    const { service, add } = setup();
    add(U1);
    add(U2);
    add(U3);
    expect(
      ownersOf(await service.list(SUPER, query({ local_field_id: 1 }))),
    ).toEqual([U1, U2]);
    expect(
      ownersOf(await service.list(SUPER, query({ local_field_id: 2 }))),
    ).toEqual([U3]);
    const mine = await service.list(LF1, query({ local_field_id: 1 }));
    expect(ownersOf(mine)).toEqual([U1, U2]);
    expect(mine.meta.counts.pending).toBe(2);
  });

  it('a field out of scope answers an empty list, never a 403', async () => {
    const { service, add } = setup();
    add(U1);
    add(U3);
    const result = await service.list(LF1, query({ local_field_id: 2 }));
    expect(result.items).toEqual([]);
    expect(result.meta.total).toBe(0);
    expect(result.meta.counts).toMatchObject({ pending: 0, approved: 0 });
    const none = await service.list(
      'ffffffff-0000-4000-8000-00000000000f',
      query({ local_field_id: 1 }),
    );
    expect(none.items).toEqual([]);
  });

  it('combines search, field and validity', async () => {
    const { service, add } = setup();
    add(U1, { status: 'APPROVED', expires_at: dayOf('2026-01-01') });
    add(U2, { status: 'APPROVED', expires_at: dayOf('2026-01-01') });
    const result = await service.list(
      LF1,
      query({
        status: 'APPROVED',
        validity: 'expired',
        search: 'club 2',
        local_field_id: 1,
      }),
    );
    expect(ownersOf(result)).toEqual([U2]);
  });
});

describe('ServiceCredentialReviewService row context', () => {
  it('owner_roles: active, current year, inside the scope, no duplicates', async () => {
    const { service, db, add } = setup();
    add(U1);
    db.assignments.push(
      assignment(U1, 101, 1, 1, 10, {
        roles: { role_name: 'director' },
        start_date: new Date('2026-02-01T00:00:00Z'),
      }),
      assignment(U1, 101, 1, 1, 10, {
        roles: { role_name: 'counselor' },
        start_date: new Date('2026-03-01T00:00:00Z'),
      }),
      assignment(U1, 101, 1, 1, 10, {
        roles: { role_name: 'treasurer' },
        ecclesiastical_year_id: YEAR - 1,
      }),
      assignment(U1, 101, 1, 1, 10, {
        roles: { role_name: 'secretary' },
        status: 'inactive',
      }),
      assignment(U1, 101, 1, 1, 10, {
        roles: { role_name: 'deputy' },
        active: false,
      }),
      assignment(U1, 103, 3, 2, 20, { roles: { role_name: 'out-of-scope' } }),
    );
    const [item] = (await service.list(LF1, query())).items;
    expect([...item.owner_roles].sort()).toEqual(['counselor', 'director']);
  });

  it('club, club type and local field name come from the latest assignment in scope', async () => {
    const { service, db, add } = setup();
    add(U1);
    db.assignments.push(
      assignment(U1, 103, 3, 2, 20, {
        start_date: new Date('2026-09-01T00:00:00Z'),
      }),
    );
    db.assignments[0].club_sections.club_types = { name: 'Guías Mayores' };
    const [item] = (await service.list(LF1, query())).items;
    expect(item).toMatchObject({
      club_name: 'Club 1',
      club_type: 'guias-mayores',
      local_field_name: 'Campo 1',
    });
    db.assignments[0].club_sections.club_types = { name: 'Aventureros' };
    expect((await service.list(LF1, query())).items[0].club_type).toBe(
      'aventureros',
    );
  });

  it('a person with no club (seen by super-admin) has empty context', async () => {
    const { service, add } = setup();
    add(U4);
    const [item] = (await service.list(SUPER, query())).items;
    expect(item).toMatchObject({
      club_name: null,
      club_type: null,
      local_field_name: null,
      owner_roles: [],
    });
  });

  it('reviewer_name is the display name of reviewed_by; null while pending', async () => {
    const { service, db, add } = setup();
    db.users.push({
      user_id: LF1,
      name: 'Laura',
      paternal_last_name: 'Fuentes',
      maternal_last_name: null,
      user_image: null,
    });
    add(U1);
    add(U2, {
      status: 'APPROVED',
      reviewed_by_id: LF1,
      reviewer_role: 'director-lf',
      reviewed_at: NOW,
    });
    const pending = await service.list(LF1, query());
    expect(pending.items[0].reviewer_name).toBeNull();
    const approved = await service.list(LF1, query({ status: 'APPROVED' }));
    expect(approved.items[0].reviewer_name).toBe('Laura Fuentes');
  });

  it('file_kind from the mime type, then from the file name', async () => {
    const { service, add } = setup();
    add(U1, { mime_type: 'image/png', original_filename: 'foto.png' });
    add(U2, { mime_type: null, original_filename: 'scan.PDF' });
    add(U1, { mime_type: null, original_filename: null });
    const kinds = (await service.list(LF1, query())).items
      .map((item) => item.file_kind)
      .sort();
    expect(kinds).toEqual(['image', 'pdf', null].sort());
  });

  it('previous and next only count visible credentials of the same owner and type', async () => {
    const { service, add } = setup();
    const first = add(U1, {
      status: 'REJECTED',
      reviewed_at: new Date('2026-02-02T00:00:00Z'),
      created_at: new Date('2026-02-01T00:00:00Z'),
    });
    const middle = add(U1, {
      created_at: new Date('2026-04-01T00:00:00Z'),
    });
    const last = add(U1, {
      status: 'APPROVED',
      reviewed_at: new Date('2026-06-02T00:00:00Z'),
      created_at: new Date('2026-06-01T00:00:00Z'),
    });
    add(U1, {
      upload_status: 'PENDING_UPLOAD',
      created_at: new Date('2026-05-01T00:00:00Z'),
    });
    add(U1, { active: false, created_at: new Date('2026-05-02T00:00:00Z') });
    add(U2, { created_at: new Date('2026-05-03T00:00:00Z') });

    const result = await service.list(LF1, query());
    const item = result.items.find(
      (i) => i.credential_id === middle.credential_id,
    );
    expect(item?.previous).toEqual({
      status: 'REJECTED',
      submitted_at: first.created_at.toISOString(),
      reviewed_at: '2026-02-02T00:00:00.000Z',
    });
    expect(item?.next).toEqual({
      status: 'APPROVED',
      submitted_at: last.created_at.toISOString(),
      reviewed_at: '2026-06-02T00:00:00.000Z',
    });
    const other = result.items.find((i) => i.user.user_id === U2);
    expect(other).toMatchObject({ previous: null, next: null });

    const approved = await service.list(LF1, query({ status: 'APPROVED' }));
    expect(approved.items[0].next).toBeNull();
    expect(approved.items[0].previous?.status).toBe('PENDING_REVIEW');
  });

  it('resolves a whole page with one query per relation (no N+1)', async () => {
    const { service, prisma, add } = setup();
    for (let index = 0; index < 6; index += 1) {
      add(index % 2 === 0 ? U1 : U2);
    }
    prisma.service_credentials.findMany.mockClear();
    prisma.club_role_assignments.findMany.mockClear();
    prisma.local_fields.findMany.mockClear();

    const result = await service.list(LF1, query());

    expect(result.items).toHaveLength(6);
    // the page itself + every visible credential of the page owners
    expect(prisma.service_credentials.findMany).toHaveBeenCalledTimes(2);
    expect(prisma.club_role_assignments.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.local_fields.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.service_credentials.findFirst).toHaveBeenCalledTimes(1);
  });
});

describe('ServiceCredentialReviewService meta', () => {
  it('pending_late counts pending credentials with 10 days of wait or more', async () => {
    const { service, add } = setup();
    add(U1, { created_at: new Date(NOW.getTime() - 10 * DAY) });
    add(U1, { created_at: new Date(NOW.getTime() - 10 * DAY + 1) });
    add(U2, { created_at: new Date(NOW.getTime() - 30 * DAY) });
    add(U2, {
      status: 'APPROVED',
      created_at: new Date(NOW.getTime() - 90 * DAY),
    });
    add(U3, { created_at: new Date(NOW.getTime() - 90 * DAY) });
    const result = await service.list(LF1, query());
    expect(result.meta.pending_late).toBe(2);
    expect(result.meta.counts.pending).toBe(3);
    const approved = await service.list(LF1, query({ status: 'APPROVED' }));
    expect(approved.meta.pending_late).toBe(2);
  });

  it('oldest_pending is the name and date of the longest wait, null without pending', async () => {
    const { service, add } = setup();
    expect((await service.list(LF1, query())).meta.oldest_pending).toBeNull();
    add(U1, { created_at: new Date('2026-09-01T00:00:00Z') });
    add(U2, { created_at: new Date('2026-03-01T00:00:00Z') });
    add(U3, { created_at: new Date('2026-01-01T00:00:00Z') });
    const result = await service.list(LF1, query({ status: 'REJECTED' }));
    expect(result.meta.oldest_pending).toEqual({
      name: 'Beto Ruiz',
      submitted_at: '2026-03-01T00:00:00.000Z',
    });
  });

  it('local_fields lists the fields of the reviewer scope sorted by name', async () => {
    const { service, db, add } = setup();
    add(U1);
    db.localFields.set(1, 'Zeta');
    db.localFields.set(2, 'Alfa');
    db.localFields.set(3, 'Sin acceso');
    expect((await service.list(LF1, query())).meta.local_fields).toEqual([
      { id: 1, name: 'Zeta' },
    ]);
    expect((await service.list(LF2, query())).meta.local_fields).toEqual([
      { id: 2, name: 'Alfa' },
    ]);
    expect((await service.list(SUPER, query())).meta.local_fields).toEqual([
      { id: 2, name: 'Alfa' },
      { id: 1, name: 'Zeta' },
    ]);
    expect(
      (await service.list('ffffffff-0000-4000-8000-00000000000f', query())).meta
        .local_fields,
    ).toEqual([]);
  });
});

describe('ServiceCredentialReviewService detail V2', () => {
  it('carries the row context plus the other visible credentials, newest first', async () => {
    const { service, prisma, db, add } = setup();
    db.users.push({
      user_id: LF1,
      name: 'Laura',
      paternal_last_name: 'Fuentes',
      maternal_last_name: null,
      user_image: null,
    });
    const old = add(U1, {
      status: 'REJECTED',
      reviewed_by_id: LF1,
      reviewer_role: 'director-lf',
      reviewed_at: new Date('2026-02-02T00:00:00Z'),
      decision_reason: 'Sin firma',
      created_at: new Date('2026-02-01T00:00:00Z'),
    });
    const approved = add(U1, {
      status: 'APPROVED',
      reviewed_by_id: LF1,
      reviewer_role: 'director-lf',
      reviewed_at: new Date('2026-04-02T00:00:00Z'),
      expires_at: dayOf('2028-01-01'),
      created_at: new Date('2026-04-01T00:00:00Z'),
    });
    const current = add(U1, { created_at: new Date('2026-06-01T00:00:00Z') });
    add(U1, {
      upload_status: 'PENDING_UPLOAD',
      created_at: new Date('2026-07-01T00:00:00Z'),
    });
    add(U1, { active: false, created_at: new Date('2026-07-02T00:00:00Z') });
    add(U2, { created_at: new Date('2026-07-03T00:00:00Z') });
    prisma.service_credentials.findMany.mockClear();

    const detail = await service.getDetail(LF1, current.credential_id);

    expect(detail).toMatchObject({
      credential_id: current.credential_id,
      reviewer_name: null,
      owner_roles: ['counselor'],
      club_type: 'conquistadores',
      local_field_name: 'Campo 1',
      file_kind: 'pdf',
      validity: null,
      previous: { status: 'APPROVED' },
      next: null,
    });
    expect(detail.other_credentials).toEqual([
      {
        credential_id: approved.credential_id,
        status: 'APPROVED',
        completed_at: '2026-05-20',
        submitted_at: '2026-04-01T00:00:00.000Z',
        reviewed_at: '2026-04-02T00:00:00.000Z',
        reviewer_name: 'Laura Fuentes',
        reviewer_role: 'director-lf',
        decision_reason: null,
        expires_at: '2028-01-01',
      },
      {
        credential_id: old.credential_id,
        status: 'REJECTED',
        completed_at: '2026-05-20',
        submitted_at: '2026-02-01T00:00:00.000Z',
        reviewed_at: '2026-02-02T00:00:00.000Z',
        reviewer_name: 'Laura Fuentes',
        reviewer_role: 'director-lf',
        decision_reason: 'Sin firma',
        expires_at: null,
      },
    ]);
    expect(prisma.service_credentials.findMany).toHaveBeenCalledTimes(1);
  });

  it('detail carries current_year, the year approval would use', async () => {
    const { service, add } = setup();
    const row = add(U1, { status: 'REJECTED', reviewed_at: NOW });
    const detail = await service.getDetail(LF1, row.credential_id);
    expect(detail.current_year).toEqual({
      name: '2026',
      ends_on: '2026-12-31',
    });
    expect(detail).not.toHaveProperty('course_year');
  });

  it('detail names a two-calendar-year year', async () => {
    const { service, add, years } = setup();
    years.getCurrentYear.mockResolvedValue({
      year_id: YEAR,
      start_date: dayOf('2026-07-01'),
      end_date: dayOf('2027-06-30'),
    });
    const row = add(U1);
    const detail = await service.getDetail(LF1, row.credential_id);
    expect(detail.current_year).toEqual({
      name: '2026-2027',
      ends_on: '2027-06-30',
    });
  });

  it.each([
    [
      'not found',
      new AppNotFoundException(ErrorCode.CLASS_ACTIVE_YEAR_NOT_FOUND),
    ],
    [
      'ambiguous',
      new AppConflictException(ErrorCode.ECCLESIASTICAL_YEAR_AMBIGUOUS),
    ],
  ])(
    'detail current_year is null when the year is %s',
    async (_name, error) => {
      const { service, add, years } = setup();
      years.getCurrentYear.mockRejectedValue(error);
      const row = add(U1);
      const detail = await service.getDetail(LF1, row.credential_id);
      expect(detail.current_year).toBeNull();
    },
  );

  it('detail does not swallow other year errors', async () => {
    const { service, add, years } = setup();
    years.getCurrentYear.mockRejectedValue(new Error('db down'));
    const row = add(U1);
    await expect(service.getDetail(LF1, row.credential_id)).rejects.toThrow(
      'db down',
    );
  });

  it('an only credential has no other credentials; an approved one reports its validity', async () => {
    const { service, add } = setup();
    const row = add(U1, {
      status: 'APPROVED',
      expires_at: dayOf('2026-12-01'),
      reviewed_at: NOW,
    });
    const detail = await service.getDetail(LF1, row.credential_id);
    expect(detail.other_credentials).toEqual([]);
    expect(detail).toMatchObject({
      validity: 'expiring',
      expires_at: '2026-12-01',
    });
  });

  it('other credentials never leak across scope: an out-of-scope owner is a 404', async () => {
    const { service, add } = setup();
    const outside = add(U3);
    expect(
      await failure(service.getDetail(LF1, outside.credential_id)),
    ).toMatchObject({ status: 404 });
  });
});
