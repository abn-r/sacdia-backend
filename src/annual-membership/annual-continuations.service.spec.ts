import {
  gateAdultUser,
  gateDependentUser,
  gateTeenUser,
} from '../membership-requests/activation-gate.testing';
import { Test, TestingModule } from '@nestjs/testing';
import { AnnualMembershipService } from './annual-membership.service';
import { PrismaService } from '../prisma/prisma.service';
import { EcclesiasticalYearService } from '../common/services/ecclesiastical-year.service';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import { NextClassResolver } from '../classes/next-class.resolver';
import { ClassEnrollmentPolicyService } from '../classes/class-enrollment-policy.service';
import { ClassEnrollmentWriter } from '../classes/class-enrollment-writer.service';
import { AnnualMembershipPolicyService } from './annual-membership-policy.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { ErrorCode } from '../common/errors/error-codes';
import { ClassAssignmentResolverService } from '../common/services/class-assignment-resolver.service';
import { ClubRoleEligibilityService } from '../club-role-eligibility/club-role-eligibility.service';
import { PaginationDto } from '../common/dto/pagination.dto';
import {
  asg,
  emulateAggregatedSql,
  type Asg,
} from '../clubs/club-list-signals.testing';
import { expireEnrollmentsInTx } from '../investiture/enrollment-expiry';

jest.mock('../investiture/enrollment-expiry', () => ({
  expireEnrollmentsInTx: jest.fn(),
}));

const YEAR_ID_CURRENT = 2026;
const CURRENT_YEAR = {
  year_id: YEAR_ID_CURRENT,
  start_date: new Date('2026-01-01'),
  end_date: new Date('2026-12-31'),
  active: true,
};

const GM_SECTION_ID = 301;
const CQ_SECTION_ID = 101;
const AV_SECTION_ID = 201;
const AV_TYPE_ID = 1;
const CQ_TYPE_ID = 2;
const MAIN_CLUB_ID = 500;
const USER_AV_GRADUATE = 'user-av-graduate-uuid';
const USER_AV_TOO_YOUNG = 'user-av-too-young-uuid';
const CLASS_CQ_AGE = 201;
const MEMBER_ROLE_ID = 'r-member-uuid';
const DIRECTOR_ROLE_ID = 'r-director-uuid';

const USER_A = 'user-a-uuid';
const USER_RETURNED = 'user-returned-from-cq-uuid';
const USER_SKIP_YEAR = 'user-skip-year-uuid';
const USER_DIRECTOR_OTHER = 'user-director-other-section-uuid';
const ACTOR_ID = 'actor-gm-director-uuid';

function makePrismaMock() {
  return {
    club_sections: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
    },
    club_types: {
      findFirst: jest.fn(),
    },
    classes: {
      findFirst: jest.fn(),
    },
    club_role_assignments: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    roles: {
      findFirst: jest.fn(),
    },
    enrollments: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
      update: jest.fn(),
    },
    // Consent gate: adults by default (the gate reads the users row).
    users: {
      findUnique: jest.fn().mockResolvedValue(gateAdultUser()),
      findMany: jest.fn().mockResolvedValue([]),
    },
    guardianships: {
      findFirst: jest.fn().mockResolvedValue(null),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $transaction: jest.fn(),
  };
}

describe('AnnualMembershipService', () => {
  let service: AnnualMembershipService;
  let prisma: ReturnType<typeof makePrismaMock>;
  let nextClassResolver: { resolve: jest.Mock };
  let classPolicy: { evaluate: jest.Mock };
  let classWriter: { upsert: jest.Mock; carryForward: jest.Mock };
  let membershipPolicy: {
    listNotEnrolled: jest.Mock;
    ensureNotEnrolled: jest.Mock;
    resolveBase: jest.Mock;
  };
  let authContext: { invalidateUserAuthorizationCache: jest.Mock };
  let auditLogs: { recordEvent: jest.Mock };

  beforeEach(async () => {
    prisma = makePrismaMock();
    nextClassResolver = {
      resolve: jest.fn().mockResolvedValue({
        kind: 'next_class',
        class_id: 42,
        display_order: 1,
        club_type_id: 3,
        club_section_id: GM_SECTION_ID,
        ecclesiastical_year_id: YEAR_ID_CURRENT,
        crossed_type: false,
      }),
    };
    classPolicy = { evaluate: jest.fn().mockResolvedValue({ kind: 'ok' }) };
    classWriter = {
      upsert: jest.fn().mockResolvedValue({ enrollment_id: 99, created: true }),
      carryForward: jest
        .fn()
        .mockResolvedValue({ enrollment_id: 77, carried: true }),
    };
    membershipPolicy = {
      listNotEnrolled: jest.fn().mockResolvedValue([]),
      ensureNotEnrolled: jest.fn().mockResolvedValue({
        assignment_id: 'inactive-row',
        created: false,
      }),
      resolveBase: jest.fn().mockResolvedValue({
        clubId: MAIN_CLUB_ID,
        baseSectionId: GM_SECTION_ID,
        clubTypeName: 'Guías Mayores',
      }),
    };
    authContext = {
      invalidateUserAuthorizationCache: jest.fn().mockResolvedValue(undefined),
    };
    auditLogs = { recordEvent: jest.fn().mockResolvedValue(undefined) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AnnualMembershipService,
        { provide: PrismaService, useValue: prisma },
        {
          provide: EcclesiasticalYearService,
          useValue: {
            getCurrentYear: jest.fn().mockResolvedValue(CURRENT_YEAR),
          },
        },
        { provide: AuthorizationContextService, useValue: authContext },
        { provide: NextClassResolver, useValue: nextClassResolver },
        { provide: ClassEnrollmentPolicyService, useValue: classPolicy },
        { provide: ClassEnrollmentWriter, useValue: classWriter },
        { provide: AnnualMembershipPolicyService, useValue: membershipPolicy },
        { provide: AuditLogsService, useValue: auditLogs },
        ClubRoleEligibilityService,
        ClassAssignmentResolverService,
      ],
    }).compile();

    service = module.get(AnnualMembershipService);

    prisma.$transaction.mockImplementation(
      (cb: (tx: typeof prisma) => unknown) => cb(prisma),
    );
    prisma.club_sections.findUnique.mockResolvedValue({
      club_section_id: GM_SECTION_ID,
      main_club_id: MAIN_CLUB_ID,
      active: true,
    });
    prisma.roles.findFirst.mockImplementation(
      async (args: { where?: { role_name?: string } }) => {
        if (args?.where?.role_name === 'director') {
          return { role_id: DIRECTOR_ROLE_ID };
        }
        return { role_id: MEMBER_ROLE_ID };
      },
    );
  });

  afterEach(() => jest.clearAllMocks());

  function pagination(page = 1, limit = 20): PaginationDto {
    const dto = new PaginationDto();
    dto.page = page;
    dto.limit = limit;
    return dto;
  }

  describe('listContinuations — current-year not-enrolled (A02/A03)', () => {
    it('A02 GET includes returned CQ user from policy even without a prior-year GM row', async () => {
      membershipPolicy.listNotEnrolled.mockResolvedValue([
        { user_id: USER_RETURNED, name: 'Luis Pérez Soto' },
      ]);
      prisma.club_role_assignments.findMany.mockResolvedValue([]);

      const result = await service.listContinuations(
        GM_SECTION_ID,
        pagination(),
      );

      expect(membershipPolicy.listNotEnrolled).toHaveBeenCalledWith(
        expect.anything(),
        GM_SECTION_ID,
        YEAR_ID_CURRENT,
      );
      expect(result.data).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            user_id: USER_RETURNED,
            name: 'Luis Pérez Soto',
            base_section_id: GM_SECTION_ID,
            ecclesiastical_year_id: YEAR_ID_CURRENT,
            ecclesiastical_year_name: '2026',
            annual_status: 'not_enrolled',
            eligibility: 'eligible',
            blocked_reason: null,
            suggested_class: { status: 'resolved', class_id: 42 },
          }),
        ]),
      );
      expect(result.meta.total).toBe(1);
    });

    it('does not query a previous ecclesiastical year as the list source', async () => {
      membershipPolicy.listNotEnrolled.mockResolvedValue([]);
      prisma.club_role_assignments.findMany.mockResolvedValue([]);

      await service.listContinuations(GM_SECTION_ID, pagination());

      expect(prisma).not.toHaveProperty('ecclesiastical_years');
    });

    it('A03 GET includes a skip-year member with valid belonging even if last CRA is ended and active=false', async () => {
      membershipPolicy.listNotEnrolled.mockResolvedValue([]);
      prisma.club_role_assignments.findMany.mockResolvedValue([
        {
          user_id: USER_SKIP_YEAR,
          status: 'ended',
          active: false,
          ecclesiastical_year_id: 2024,
          users: {
            name: 'Marta',
            paternal_last_name: 'Díaz',
            maternal_last_name: 'Ruiz',
          },
          roles: { role_name: 'member' },
        },
      ]);
      membershipPolicy.resolveBase.mockResolvedValue({
        clubId: MAIN_CLUB_ID,
        baseSectionId: GM_SECTION_ID,
        clubTypeName: 'Guías Mayores',
      });

      const result = await service.listContinuations(
        GM_SECTION_ID,
        pagination(),
      );

      expect(result.data).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            user_id: USER_SKIP_YEAR,
            annual_status: 'not_enrolled',
            eligibility: 'eligible',
          }),
        ]),
      );
    });

    it('does not treat an active director in another section as already enrolled here', async () => {
      membershipPolicy.listNotEnrolled.mockResolvedValue([
        { user_id: USER_DIRECTOR_OTHER, name: 'Ana Directora CQ' },
      ]);
      prisma.club_role_assignments.findMany.mockResolvedValue([
        {
          user_id: USER_DIRECTOR_OTHER,
          status: 'active',
          active: true,
          ecclesiastical_year_id: YEAR_ID_CURRENT,
          club_section_id: CQ_SECTION_ID,
          users: {
            name: 'Ana',
            paternal_last_name: 'Directora',
            maternal_last_name: 'CQ',
          },
          roles: { role_name: 'director' },
        },
      ]);

      const result = await service.listContinuations(
        GM_SECTION_ID,
        pagination(),
      );

      expect(result.data).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            user_id: USER_DIRECTOR_OTHER,
            annual_status: 'not_enrolled',
            eligibility: 'eligible',
          }),
        ]),
      );
    });

    it('applies page/limit and name search', async () => {
      membershipPolicy.listNotEnrolled.mockResolvedValue([
        { user_id: USER_A, name: 'Ana López' },
        { user_id: USER_RETURNED, name: 'Luis Pérez Soto' },
      ]);
      prisma.club_role_assignments.findMany.mockResolvedValue([]);

      const result = await service.listContinuations(
        GM_SECTION_ID,
        pagination(1, 1),
        'luis',
      );

      expect(result.data).toHaveLength(1);
      expect(result.data[0].user_id).toBe(USER_RETURNED);
      expect(result.meta.total).toBe(1);
      expect(result.meta.limit).toBe(1);
    });
  });

  describe('continueUsers — directive enrollment (A02/A03/A11)', () => {
    it('A02 POST activates current-year member inactive and does not reject a returned user without prior GM row', async () => {
      prisma.club_role_assignments.findFirst.mockResolvedValueOnce({
        assignment_id: 'gm-not-enrolled-2026',
        user_id: USER_RETURNED,
        status: 'inactive',
        role_id: MEMBER_ROLE_ID,
      });

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [USER_RETURNED],
        ACTOR_ID,
      );

      expect(result.results).toEqual([
        expect.objectContaining({
          user_id: USER_RETURNED,
          outcome: 'enrolled',
          club_section_id: GM_SECTION_ID,
          ecclesiastical_year_id: YEAR_ID_CURRENT,
          enrollment_id: 99,
          error_code: null,
        }),
      ]);
      expect(prisma.club_role_assignments.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { assignment_id: 'gm-not-enrolled-2026' },
          data: expect.objectContaining({ status: 'active' }),
        }),
      );
      expect(prisma.club_role_assignments.create).not.toHaveBeenCalled();
      expect(nextClassResolver.resolve).toHaveBeenCalledWith(
        USER_RETURNED,
        GM_SECTION_ID,
        YEAR_ID_CURRENT,
      );
      expect(classPolicy.evaluate).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          userId: USER_RETURNED,
          classId: 42,
          mode: 'annual',
        }),
      );
      expect(classWriter.upsert).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          userId: USER_RETURNED,
          classId: 42,
          ecclesiasticalYearId: YEAR_ID_CURRENT,
          crossType: false,
          ifExists: 'return',
        }),
      );
      expect(prisma.enrollments.create).not.toHaveBeenCalled();
      expect(auditLogs.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_user_id: ACTOR_ID,
          entity_id: USER_RETURNED,
          action: 'ANNUAL_ENROLL',
        }),
      );
    });

    it('A11 retry of an already active member in the destination section is already_enrolled', async () => {
      prisma.club_role_assignments.findFirst.mockResolvedValueOnce({
        assignment_id: 'already-member',
        user_id: USER_RETURNED,
        status: 'active',
        role_id: MEMBER_ROLE_ID,
      });

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [USER_RETURNED],
        ACTOR_ID,
      );

      expect(result.results[0].outcome).toBe('already_enrolled');
      expect(prisma.club_role_assignments.update).not.toHaveBeenCalled();
      expect(nextClassResolver.resolve).not.toHaveBeenCalled();
      expect(classWriter.upsert).not.toHaveBeenCalled();
    });

    it('A11 does not treat a director cargo in another section as already_enrolled here', async () => {
      prisma.club_role_assignments.findFirst.mockImplementation(
        async (args: {
          where?: {
            role_id?: string;
            club_section_id?: number;
            status?: string | { in?: string[] };
          };
        }) => {
          if (args?.where?.role_id === MEMBER_ROLE_ID) {
            return {
              assignment_id: 'gm-inactive',
              status: 'inactive',
              role_id: MEMBER_ROLE_ID,
            };
          }
          return null;
        },
      );

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [USER_DIRECTOR_OTHER],
        ACTOR_ID,
      );

      expect(result.results[0].outcome).toBe('enrolled');
      expect(prisma.club_role_assignments.update).toHaveBeenCalled();
    });

    it('preserves an operational director in the destination section without creating member', async () => {
      prisma.club_role_assignments.findFirst.mockImplementation(
        async (args: { where?: { role_id?: string } }) => {
          if (args?.where?.role_id === DIRECTOR_ROLE_ID) {
            return { assignment_id: 'gm-director', status: 'active' };
          }
          return null;
        },
      );

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [USER_RETURNED],
        ACTOR_ID,
      );

      expect(result.results[0].outcome).toBe('already_enrolled');
      expect(prisma.club_role_assignments.create).not.toHaveBeenCalled();
      expect(prisma.club_role_assignments.update).not.toHaveBeenCalled();
    });

    it('A11 transaction failure yields failed for that user and does not invalidate auth cache', async () => {
      prisma.club_role_assignments.findFirst.mockResolvedValue({
        assignment_id: 'gm-inactive',
        status: 'inactive',
        role_id: MEMBER_ROLE_ID,
      });
      prisma.$transaction.mockRejectedValueOnce(new Error('class writer boom'));

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [USER_RETURNED],
        ACTOR_ID,
      );

      expect(result.results[0]).toEqual(
        expect.objectContaining({
          user_id: USER_RETURNED,
          outcome: 'failed',
        }),
      );
      expect(
        authContext.invalidateUserAuthorizationCache,
      ).not.toHaveBeenCalled();
    });

    it('returns per-user outcomes and does not abort the batch', async () => {
      prisma.club_role_assignments.findFirst.mockImplementation(
        async (args: { where?: { user_id?: string; role_id?: string } }) => {
          if (
            args?.where?.role_id === MEMBER_ROLE_ID &&
            args.where.user_id === USER_A
          ) {
            return {
              assignment_id: 'a-inactive',
              status: 'inactive',
              role_id: MEMBER_ROLE_ID,
            };
          }
          if (
            args?.where?.role_id === MEMBER_ROLE_ID &&
            args.where.user_id === USER_RETURNED
          ) {
            return {
              assignment_id: 'already',
              status: 'active',
              role_id: MEMBER_ROLE_ID,
            };
          }
          return null;
        },
      );

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [USER_A, USER_RETURNED, USER_A],
        ACTOR_ID,
      );

      expect(result.results).toHaveLength(2);
      expect(result.results.map((row) => row.user_id)).toEqual([
        USER_A,
        USER_RETURNED,
      ]);
      expect(result.results[0].outcome).toBe('enrolled');
      expect(result.results[1].outcome).toBe('already_enrolled');
    });

    it('does not enroll a pending first-time request via annual continuation', async () => {
      prisma.club_role_assignments.findFirst.mockImplementation(
        async (args: {
          where?: { status?: string | { in?: string[] }; role_id?: string };
        }) => {
          const statusIn =
            typeof args?.where?.status === 'object'
              ? args.where.status.in
              : undefined;
          if (statusIn?.includes('pending') || statusIn?.includes('rejected')) {
            return { assignment_id: 'pending-row', status: 'pending' };
          }
          return null;
        },
      );

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [USER_A],
        ACTOR_ID,
      );

      expect(result.results[0].outcome).toBe('blocked');
      expect(prisma.club_role_assignments.update).not.toHaveBeenCalled();
    });

    it('does not inject ClassesService', () => {
      expect('classesService' in service).toBe(false);
    });

    it('A11/A12 enrolls next class in the same transaction and returns enrollment_id', async () => {
      prisma.club_role_assignments.findFirst.mockResolvedValueOnce({
        assignment_id: 'gm-not-enrolled-2026',
        user_id: USER_RETURNED,
        status: 'inactive',
        role_id: MEMBER_ROLE_ID,
      });

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [USER_RETURNED],
        ACTOR_ID,
      );

      expect(result.results[0]).toMatchObject({
        outcome: 'enrolled',
        enrollment_id: 99,
      });
      expect(classWriter.upsert).toHaveBeenCalled();
    });

    it('A11 D02 configuration_error rolls back via throw and maps to blocked', async () => {
      prisma.club_role_assignments.findFirst.mockResolvedValueOnce({
        assignment_id: 'gm-not-enrolled-2026',
        status: 'inactive',
        role_id: MEMBER_ROLE_ID,
      });
      nextClassResolver.resolve.mockResolvedValue({
        kind: 'configuration_error',
        code: ErrorCode.ANNUAL_CLASS_POLICY_UNRESOLVED,
      });

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [USER_RETURNED],
        ACTOR_ID,
      );

      expect(result.results[0]).toMatchObject({
        outcome: 'blocked',
        enrollment_id: null,
        error_code: ErrorCode.ANNUAL_CLASS_POLICY_UNRESOLVED,
      });
      expect(classWriter.upsert).not.toHaveBeenCalled();
    });

    it('continues Guía Mayor membership without a new class enrollment', async () => {
      prisma.club_role_assignments.findFirst.mockResolvedValueOnce({
        assignment_id: 'gm-not-enrolled-2026',
        status: 'inactive',
        role_id: MEMBER_ROLE_ID,
      });
      nextClassResolver.resolve.mockResolvedValue({ kind: 'journey_complete' });

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [USER_RETURNED],
        ACTOR_ID,
      );

      expect(result.results[0]).toMatchObject({
        outcome: 'path_complete',
        enrollment_id: null,
        error_code: null,
      });
      expect(classWriter.upsert).not.toHaveBeenCalled();
      expect(prisma.club_role_assignments.update).toHaveBeenCalled();
    });

    it('A11 next class in another section is blocked without writing enrollment', async () => {
      prisma.club_role_assignments.findFirst.mockResolvedValueOnce({
        assignment_id: 'gm-not-enrolled-2026',
        status: 'inactive',
        role_id: MEMBER_ROLE_ID,
      });
      nextClassResolver.resolve.mockResolvedValue({
        kind: 'next_class',
        class_id: 42,
        display_order: 1,
        club_type_id: 1,
        club_section_id: CQ_SECTION_ID,
        ecclesiastical_year_id: YEAR_ID_CURRENT,
        crossed_type: false,
      });

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [USER_RETURNED],
        ACTOR_ID,
      );

      expect(result.results[0]).toMatchObject({
        outcome: 'blocked',
        error_code: ErrorCode.ANNUAL_CLASS_POLICY_UNRESOLVED,
      });
      expect(classWriter.upsert).not.toHaveBeenCalled();
    });

    it('A12 independent prerequisite failure is blocked', async () => {
      prisma.club_role_assignments.findFirst.mockResolvedValueOnce({
        assignment_id: 'gm-not-enrolled-2026',
        status: 'inactive',
        role_id: MEMBER_ROLE_ID,
      });
      classPolicy.evaluate.mockResolvedValue({
        kind: 'policy_blocked',
        code: ErrorCode.CLASS_PREREQUISITE_NOT_MET,
      });

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [USER_RETURNED],
        ACTOR_ID,
      );

      expect(result.results[0]).toMatchObject({
        outcome: 'blocked',
        error_code: ErrorCode.CLASS_PREREQUISITE_NOT_MET,
      });
      expect(classWriter.upsert).not.toHaveBeenCalled();
    });

    it('A11 writer failure yields failed and does not treat it as blocked', async () => {
      prisma.club_role_assignments.findFirst.mockResolvedValueOnce({
        assignment_id: 'gm-not-enrolled-2026',
        status: 'inactive',
        role_id: MEMBER_ROLE_ID,
      });
      classWriter.upsert.mockRejectedValueOnce(new Error('unique boom'));

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [USER_RETURNED],
        ACTOR_ID,
      );

      expect(result.results[0].outcome).toBe('failed');
      expect(
        authContext.invalidateUserAuthorizationCache,
      ).not.toHaveBeenCalled();
    });

    it('GET surfaces configuration_error as suggested_class blocked', async () => {
      membershipPolicy.listNotEnrolled.mockResolvedValue([
        { user_id: USER_RETURNED, name: 'Luis Pérez Soto' },
      ]);
      prisma.club_role_assignments.findMany.mockResolvedValue([]);
      nextClassResolver.resolve.mockResolvedValue({
        kind: 'configuration_error',
        code: ErrorCode.ANNUAL_CLASS_POLICY_UNRESOLVED,
      });

      const result = await service.listContinuations(
        GM_SECTION_ID,
        pagination(),
      );

      expect(result.data[0].suggested_class).toEqual({
        status: 'blocked',
        code: ErrorCode.ANNUAL_CLASS_POLICY_UNRESOLVED,
      });
    });
  });

  describe('listContinuations: source', () => {
    const histRow = (
      user: string,
      status: string,
      year: number,
      role = 'member',
    ) => ({
      user_id: user,
      status,
      active: status !== 'ended',
      ecclesiastical_year_id: year,
      club_section_id: GM_SECTION_ID,
      users: { name: user, paternal_last_name: 'P', maternal_last_name: 'M' },
      roles: { role_name: role },
    });

    it('tags each origin: not_enrolled, historical and type_jump', async () => {
      prisma.club_sections.findUnique.mockResolvedValue({
        club_section_id: CQ_SECTION_ID,
        main_club_id: MAIN_CLUB_ID,
        active: true,
        club_type_id: CQ_TYPE_ID,
        club_types: { name: 'Conquistadores' },
      });
      prisma.club_types.findFirst.mockResolvedValue({
        club_type_id: AV_TYPE_ID,
      });
      prisma.club_sections.findFirst.mockResolvedValue({
        club_section_id: AV_SECTION_ID,
      });
      prisma.classes.findFirst.mockResolvedValue({ class_id: 118 });
      membershipPolicy.listNotEnrolled.mockResolvedValue([
        { user_id: USER_A, name: 'A' },
      ]);
      prisma.club_role_assignments.findMany.mockResolvedValue([
        {
          ...histRow(USER_SKIP_YEAR, 'ended', 2024),
          club_section_id: CQ_SECTION_ID,
        },
      ]);
      membershipPolicy.resolveBase.mockResolvedValue({
        clubId: MAIN_CLUB_ID,
        baseSectionId: CQ_SECTION_ID,
        clubTypeName: 'Conquistadores',
      });
      prisma.enrollments.findMany.mockResolvedValue([
        { user_id: USER_AV_GRADUATE, users: { name: 'Eva' } },
      ]);
      nextClassResolver.resolve.mockResolvedValue({
        kind: 'next_class',
        class_id: CLASS_CQ_AGE,
        display_order: 1,
        club_type_id: CQ_TYPE_ID,
        club_section_id: CQ_SECTION_ID,
        ecclesiastical_year_id: YEAR_ID_CURRENT,
        crossed_type: true,
      });

      const result = await service.listContinuations(
        CQ_SECTION_ID,
        pagination(),
      );
      const sourceOf = Object.fromEntries(
        result.data.map((row) => [row.user_id, row.source]),
      );
      expect(sourceOf).toEqual({
        [USER_A]: 'not_enrolled',
        [USER_SKIP_YEAR]: 'historical',
        [USER_AV_GRADUATE]: 'type_jump',
      });
    });

    it('a user in several sources carries the first: not_enrolled over historical', async () => {
      membershipPolicy.listNotEnrolled.mockResolvedValue([
        { user_id: USER_A, name: 'A' },
      ]);
      prisma.club_role_assignments.findMany.mockResolvedValue([
        histRow(USER_A, 'inactive', YEAR_ID_CURRENT),
        histRow(USER_A, 'ended', 2024),
      ]);

      const result = await service.listContinuations(
        GM_SECTION_ID,
        pagination(),
      );

      expect(result.data).toHaveLength(1);
      expect(result.data[0].source).toBe('not_enrolled');
    });

    it('historical wins over type_jump for the same user', async () => {
      prisma.club_sections.findUnique.mockResolvedValue({
        club_section_id: CQ_SECTION_ID,
        main_club_id: MAIN_CLUB_ID,
        active: true,
        club_type_id: CQ_TYPE_ID,
        club_types: { name: 'Conquistadores' },
      });
      prisma.club_types.findFirst.mockResolvedValue({
        club_type_id: AV_TYPE_ID,
      });
      prisma.club_sections.findFirst.mockResolvedValue({
        club_section_id: AV_SECTION_ID,
      });
      prisma.classes.findFirst.mockResolvedValue({ class_id: 118 });
      prisma.club_role_assignments.findMany.mockResolvedValue([
        {
          ...histRow(USER_AV_GRADUATE, 'ended', 2024),
          club_section_id: CQ_SECTION_ID,
        },
      ]);
      membershipPolicy.resolveBase.mockResolvedValue({
        clubId: MAIN_CLUB_ID,
        baseSectionId: CQ_SECTION_ID,
        clubTypeName: 'Conquistadores',
      });
      prisma.enrollments.findMany.mockResolvedValue([
        { user_id: USER_AV_GRADUATE, users: { name: 'Eva' } },
      ]);
      nextClassResolver.resolve.mockResolvedValue({
        kind: 'next_class',
        class_id: CLASS_CQ_AGE,
        display_order: 1,
        club_type_id: CQ_TYPE_ID,
        club_section_id: CQ_SECTION_ID,
        ecclesiastical_year_id: YEAR_ID_CURRENT,
        crossed_type: true,
      });

      const result = await service.listContinuations(
        CQ_SECTION_ID,
        pagination(),
      );

      expect(result.data).toHaveLength(1);
      expect(result.data[0].source).toBe('historical');
    });

    it('count of not_enrolled items equals the club list to_enroll (R1) on a shared fixture', async () => {
      const S = GM_SECTION_ID;
      const rows: Asg[] = [
        asg(S, 'dir', 'director'),
        asg(S, 'm-inactive', 'member', 'inactive'),
        asg(S, 'm-inactive-2', 'member', 'inactive'),
        // enrolled elsewhere in the section: not counted
        asg(S, 'm-both', 'member', 'inactive'),
        asg(S, 'm-both', 'member', 'active'),
        // is the director here: not counted
        asg(S, 'dir', 'member', 'inactive'),
        // role row inactive: not counted
        asg(S, 'm-role-off', 'member', 'inactive', false),
        // frozen dependent: not counted
        { ...asg(S, 'm-frozen', 'member', 'inactive'), hidden: true },
        // cra.active false: not counted
        { ...asg(S, 'm-cra-off', 'member', 'inactive'), cra_active: false },
        // active status but cra.active=false: still enrolled for `enrolledHere`
        asg(S, 'm-act-off', 'member', 'inactive'),
        { ...asg(S, 'm-act-off', 'member', 'active'), cra_active: false },
        // another role inactive: not a member candidate
        asg(S, 'sec-inactive', 'secretary', 'inactive'),
        // another section: ignored
        asg(999, 'm-other', 'member', 'inactive'),
      ];
      const r1 = emulateAggregatedSql(rows, [S])[0].to_enroll;
      expect(r1).toBe(2);

      const visible = rows.filter((r) => r.club_section_id === S && !r.hidden);
      const mine = visible.filter((r) => r.cra_active !== false);
      membershipPolicy.listNotEnrolled.mockResolvedValue(
        mine
          .filter(
            (r) =>
              r.roles.role_name === 'member' &&
              r.roles.active &&
              r.status === 'inactive',
          )
          .map((r) => ({ user_id: r.user_id, name: r.user_id })),
      );
      prisma.club_role_assignments.findMany.mockResolvedValue(
        visible.map((r) =>
          histRow(r.user_id, r.status, YEAR_ID_CURRENT, r.roles.role_name),
        ),
      );

      const result = await service.listContinuations(S, pagination(1, 100));

      expect(
        result.data.filter((row) => row.source === 'not_enrolled'),
      ).toHaveLength(r1);
    });
  });

  describe('D02 type jump continuations', () => {
    function stubCqDestination() {
      prisma.club_sections.findUnique.mockResolvedValue({
        club_section_id: CQ_SECTION_ID,
        main_club_id: MAIN_CLUB_ID,
        active: true,
        club_type_id: CQ_TYPE_ID,
        club_types: { name: 'Conquistadores' },
      });
      prisma.club_types.findFirst.mockResolvedValue({
        club_type_id: AV_TYPE_ID,
        name: 'Aventureros',
      });
      prisma.club_sections.findFirst.mockResolvedValue({
        club_section_id: AV_SECTION_ID,
        main_club_id: MAIN_CLUB_ID,
        club_type_id: AV_TYPE_ID,
        active: true,
      });
      prisma.classes.findFirst.mockResolvedValue({
        class_id: 118,
        display_order: 18,
        club_type_id: AV_TYPE_ID,
      });
    }

    function jumpResolve(userId: string, sectionId: number) {
      if (sectionId === AV_SECTION_ID) {
        if (userId === USER_AV_TOO_YOUNG) {
          return Promise.resolve({
            kind: 'configuration_error' as const,
            code: ErrorCode.ANNUAL_CLASS_POLICY_UNRESOLVED,
          });
        }
        return Promise.resolve({
          kind: 'next_class' as const,
          class_id: CLASS_CQ_AGE,
          display_order: 1,
          club_type_id: CQ_TYPE_ID,
          club_section_id: CQ_SECTION_ID,
          ecclesiastical_year_id: YEAR_ID_CURRENT,
          crossed_type: true,
        });
      }
      return Promise.resolve({
        kind: 'next_class' as const,
        class_id: CLASS_CQ_AGE,
        display_order: 1,
        club_type_id: CQ_TYPE_ID,
        club_section_id: CQ_SECTION_ID,
        ecclesiastical_year_id: YEAR_ID_CURRENT,
        crossed_type: false,
      });
    }

    it('GET CQ lists an AV graduate with resolved dest class', async () => {
      stubCqDestination();
      membershipPolicy.listNotEnrolled.mockResolvedValue([]);
      prisma.club_role_assignments.findMany.mockResolvedValue([]);
      // The GM-01 eligibility query (asset_code filter) finds nothing: the
      // graduate is only an AV graduate.
      prisma.enrollments.findMany.mockImplementation(
        async (args: { where?: { classes?: { asset_code?: string } } }) =>
          args?.where?.classes?.asset_code
            ? []
            : [
                {
                  user_id: USER_AV_GRADUATE,
                  users: {
                    name: 'Eva',
                    paternal_last_name: 'Ávila',
                    maternal_last_name: 'Cruz',
                  },
                },
              ],
      );
      nextClassResolver.resolve.mockImplementation(jumpResolve);

      const result = await service.listContinuations(
        CQ_SECTION_ID,
        pagination(),
      );

      expect(result.data).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            user_id: USER_AV_GRADUATE,
            eligibility: 'eligible',
            suggested_class: { status: 'resolved', class_id: CLASS_CQ_AGE },
          }),
        ]),
      );
      expect(
        result.data.some(
          (row) =>
            row.suggested_class.status === 'blocked' &&
            row.suggested_class.code ===
              ErrorCode.ANNUAL_CLASS_POLICY_UNRESOLVED,
        ),
      ).toBe(false);
    });

    it('GET CQ excludes an already active CQ member', async () => {
      stubCqDestination();
      membershipPolicy.listNotEnrolled.mockResolvedValue([]);
      prisma.club_role_assignments.findMany.mockResolvedValue([
        {
          user_id: USER_AV_GRADUATE,
          status: 'active',
          active: true,
          ecclesiastical_year_id: YEAR_ID_CURRENT,
          club_section_id: CQ_SECTION_ID,
          users: {
            name: 'Eva',
            paternal_last_name: 'Ávila',
            maternal_last_name: 'Cruz',
          },
          roles: { role_name: 'member' },
        },
      ]);
      prisma.enrollments.findMany.mockResolvedValue([
        { user_id: USER_AV_GRADUATE, users: { name: 'Eva' } },
      ]);
      nextClassResolver.resolve.mockImplementation(jumpResolve);

      const result = await service.listContinuations(
        CQ_SECTION_ID,
        pagination(),
      );

      expect(result.data.map((row) => row.user_id)).not.toContain(
        USER_AV_GRADUATE,
      );
    });

    it('GET CQ does not list an R04 GM returner who is not an AV graduate', async () => {
      stubCqDestination();
      membershipPolicy.listNotEnrolled.mockResolvedValue([]);
      prisma.club_role_assignments.findMany.mockResolvedValue([]);
      prisma.enrollments.findMany.mockResolvedValue([]);
      nextClassResolver.resolve.mockImplementation(jumpResolve);

      const result = await service.listContinuations(
        CQ_SECTION_ID,
        pagination(),
      );

      expect(result.data.map((row) => row.user_id)).not.toContain(
        USER_RETURNED,
      );
    });

    it('GET CQ does not list an age-9 AV graduate as eligible', async () => {
      stubCqDestination();
      membershipPolicy.listNotEnrolled.mockResolvedValue([]);
      prisma.club_role_assignments.findMany.mockResolvedValue([]);
      prisma.enrollments.findMany.mockResolvedValue([
        {
          user_id: USER_AV_TOO_YOUNG,
          users: {
            name: 'Nico',
            paternal_last_name: 'Luna',
            maternal_last_name: 'Sol',
          },
        },
      ]);
      nextClassResolver.resolve.mockImplementation(jumpResolve);

      const result = await service.listContinuations(
        CQ_SECTION_ID,
        pagination(),
      );

      expect(
        result.data.find((row) => row.user_id === USER_AV_TOO_YOUNG)
          ?.eligibility,
      ).not.toBe('eligible');
    });

    it('POST CQ enrolls the AV graduate as member+class without rewriting origin history', async () => {
      stubCqDestination();
      prisma.club_role_assignments.findFirst.mockResolvedValue(null);
      membershipPolicy.resolveBase.mockResolvedValue({
        clubId: MAIN_CLUB_ID,
        baseSectionId: AV_SECTION_ID,
        clubTypeName: 'Aventureros',
      });
      prisma.club_role_assignments.create.mockResolvedValue({
        assignment_id: 'cq-member-new',
      });
      nextClassResolver.resolve.mockImplementation(jumpResolve);

      const result = await service.continueUsers(
        CQ_SECTION_ID,
        [USER_AV_GRADUATE],
        ACTOR_ID,
      );

      expect(result.results[0]).toMatchObject({
        user_id: USER_AV_GRADUATE,
        outcome: 'enrolled',
        club_section_id: CQ_SECTION_ID,
        enrollment_id: 99,
        error_code: null,
      });
      expect(prisma.club_role_assignments.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            user_id: USER_AV_GRADUATE,
            club_section_id: CQ_SECTION_ID,
            ecclesiastical_year_id: YEAR_ID_CURRENT,
            status: 'active',
            role_id: MEMBER_ROLE_ID,
          }),
        }),
      );
      expect(classWriter.upsert).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          userId: USER_AV_GRADUATE,
          classId: CLASS_CQ_AGE,
          ecclesiasticalYearId: YEAR_ID_CURRENT,
          crossType: false,
        }),
      );
      expect(prisma.enrollments.update).not.toHaveBeenCalled();
    });

    it('POST CQ of an already enrolled graduate is already_enrolled', async () => {
      stubCqDestination();
      prisma.club_role_assignments.findFirst.mockResolvedValue({
        assignment_id: 'cq-member',
        status: 'active',
        role_id: MEMBER_ROLE_ID,
      });

      const result = await service.continueUsers(
        CQ_SECTION_ID,
        [USER_AV_GRADUATE],
        ACTOR_ID,
      );

      expect(result.results[0].outcome).toBe('already_enrolled');
      expect(prisma.club_role_assignments.create).not.toHaveBeenCalled();
    });

    it('POST is blocked when the resolver dest section is not the posted section', async () => {
      stubCqDestination();
      prisma.club_role_assignments.findFirst.mockResolvedValue(null);
      membershipPolicy.resolveBase.mockResolvedValue({
        clubId: MAIN_CLUB_ID,
        baseSectionId: AV_SECTION_ID,
        clubTypeName: 'Aventureros',
      });
      nextClassResolver.resolve.mockResolvedValue({
        kind: 'next_class',
        class_id: CLASS_CQ_AGE,
        display_order: 1,
        club_type_id: CQ_TYPE_ID,
        club_section_id: GM_SECTION_ID,
        ecclesiastical_year_id: YEAR_ID_CURRENT,
        crossed_type: true,
      });

      const result = await service.continueUsers(
        CQ_SECTION_ID,
        [USER_AV_GRADUATE],
        ACTOR_ID,
      );

      expect(result.results[0].outcome).toBe('blocked');
      expect(prisma.club_role_assignments.create).not.toHaveBeenCalled();
      expect(classWriter.upsert).not.toHaveBeenCalled();
    });
  });

  describe('role eligibility soft-block (PR3a)', () => {
    const USER_GM = 'user-gm-eligible-uuid';
    const USER_PLAIN = 'user-not-gm-uuid';

    // GM-01 lookups (evaluateMany) return a row only for the given users.
    function stubGmEligible(userIds: string[]) {
      prisma.enrollments.findMany.mockImplementation(
        async (args: { where?: { user_id?: { in: string[] } } }) =>
          (args?.where?.user_id?.in ?? [])
            .filter((id) => userIds.includes(id))
            .map((id) => ({
              enrollment_id: 7,
              user_id: id,
              investiture_status: 'INVESTIDO',
            })),
      );
    }

    function stubSection(sectionId: number, typeName: string) {
      prisma.club_sections.findUnique.mockResolvedValue({
        club_section_id: sectionId,
        main_club_id: MAIN_CLUB_ID,
        active: true,
        club_types: { name: typeName },
      });
    }

    it('blocks a GM-eligible member placed in a CQ section, writes nothing, and the batch continues', async () => {
      stubSection(CQ_SECTION_ID, 'Conquistadores');
      stubGmEligible([USER_GM]);
      prisma.club_role_assignments.findFirst.mockResolvedValue(null);
      membershipPolicy.resolveBase.mockResolvedValue({
        clubId: MAIN_CLUB_ID,
        baseSectionId: CQ_SECTION_ID,
        clubTypeName: 'Conquistadores',
      });
      membershipPolicy.ensureNotEnrolled.mockResolvedValue({
        assignment_id: 'cq-inactive',
        created: false,
      });
      nextClassResolver.resolve.mockResolvedValue({
        kind: 'next_class',
        class_id: CLASS_CQ_AGE,
        display_order: 1,
        club_type_id: CQ_TYPE_ID,
        club_section_id: CQ_SECTION_ID,
        ecclesiastical_year_id: YEAR_ID_CURRENT,
        crossed_type: false,
      });

      const result = await service.continueUsers(
        CQ_SECTION_ID,
        [USER_GM, USER_PLAIN],
        ACTOR_ID,
      );

      expect(result.results[0]).toMatchObject({
        user_id: USER_GM,
        outcome: 'blocked',
        error_code: ErrorCode.CLUB_ROLE_MEMBER_REQUIRES_GUIDE_MAJOR_SECTION,
      });
      expect(result.results[1]).toMatchObject({
        user_id: USER_PLAIN,
        outcome: 'enrolled',
      });
      expect(prisma.club_role_assignments.update).toHaveBeenCalledTimes(1);
      expect(prisma.club_role_assignments.create).not.toHaveBeenCalled();
    });

    it('blocks reactivating an inactive member row for a GM-eligible user in a CQ section', async () => {
      stubSection(CQ_SECTION_ID, 'Conquistadores');
      stubGmEligible([USER_GM]);
      prisma.club_role_assignments.findFirst.mockResolvedValueOnce({
        assignment_id: 'cq-inactive',
        status: 'inactive',
        role_id: MEMBER_ROLE_ID,
      });

      const result = await service.continueUsers(
        CQ_SECTION_ID,
        [USER_GM],
        ACTOR_ID,
      );

      expect(result.results[0]).toMatchObject({
        outcome: 'blocked',
        error_code: ErrorCode.CLUB_ROLE_MEMBER_REQUIRES_GUIDE_MAJOR_SECTION,
      });
      expect(prisma.club_role_assignments.update).not.toHaveBeenCalled();
    });

    it('regression GM return: GM-eligible member in a GM section still enrolls (c8bf136)', async () => {
      stubSection(GM_SECTION_ID, 'Guías Mayores');
      stubGmEligible([USER_RETURNED]);
      prisma.club_role_assignments.findFirst.mockResolvedValueOnce({
        assignment_id: 'gm-not-enrolled-2026',
        status: 'inactive',
        role_id: MEMBER_ROLE_ID,
      });

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [USER_RETURNED],
        ACTOR_ID,
      );

      expect(result.results[0]).toMatchObject({
        outcome: 'enrolled',
        error_code: null,
      });
      expect(prisma.club_role_assignments.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { assignment_id: 'gm-not-enrolled-2026' },
          data: expect.objectContaining({ status: 'active' }),
        }),
      );
    });

    it('regression GM base: inactive placeholder in the GM base section is not blocked', async () => {
      stubSection(GM_SECTION_ID, 'Guías Mayores');
      stubGmEligible([USER_RETURNED]);
      prisma.club_role_assignments.findFirst.mockResolvedValue(null);

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [USER_RETURNED],
        ACTOR_ID,
      );

      expect(result.results[0].outcome).toBe('enrolled');
      expect(prisma.club_role_assignments.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { assignment_id: 'inactive-row' } }),
      );
    });

    it('regression type jump AV->CQ: non-GM member still enrolls', async () => {
      stubSection(CQ_SECTION_ID, 'Conquistadores');
      stubGmEligible([]);
      prisma.club_types.findFirst.mockResolvedValue({
        club_type_id: AV_TYPE_ID,
      });
      prisma.club_sections.findFirst.mockResolvedValue({
        club_section_id: AV_SECTION_ID,
      });
      prisma.club_role_assignments.findFirst.mockResolvedValue(null);
      prisma.club_role_assignments.create.mockResolvedValue({
        assignment_id: 'new',
      });
      membershipPolicy.resolveBase.mockResolvedValue({
        clubId: MAIN_CLUB_ID,
        baseSectionId: AV_SECTION_ID,
        clubTypeName: 'Aventureros',
      });
      nextClassResolver.resolve.mockResolvedValue({
        kind: 'next_class',
        class_id: CLASS_CQ_AGE,
        display_order: 1,
        club_type_id: CQ_TYPE_ID,
        club_section_id: CQ_SECTION_ID,
        ecclesiastical_year_id: YEAR_ID_CURRENT,
        crossed_type: true,
      });

      const result = await service.continueUsers(
        CQ_SECTION_ID,
        [USER_AV_GRADUATE],
        ACTOR_ID,
      );

      expect(result.results[0].outcome).toBe('enrolled');
      expect(prisma.club_role_assignments.create).toHaveBeenCalled();
    });

    it('regression type jump CQ->GM: GM-eligible member in the GM section still enrolls', async () => {
      stubSection(GM_SECTION_ID, 'Guías Mayores');
      stubGmEligible([USER_GM]);
      prisma.club_types.findFirst.mockResolvedValue({
        club_type_id: CQ_TYPE_ID,
      });
      prisma.club_sections.findFirst.mockResolvedValue({
        club_section_id: CQ_SECTION_ID,
      });
      prisma.club_role_assignments.findFirst.mockResolvedValue(null);
      prisma.club_role_assignments.create.mockResolvedValue({
        assignment_id: 'new',
      });
      membershipPolicy.resolveBase.mockResolvedValue({
        clubId: MAIN_CLUB_ID,
        baseSectionId: CQ_SECTION_ID,
        clubTypeName: 'Conquistadores',
      });
      nextClassResolver.resolve.mockResolvedValue({
        kind: 'next_class',
        class_id: 42,
        display_order: 1,
        club_type_id: 3,
        club_section_id: GM_SECTION_ID,
        ecclesiastical_year_id: YEAR_ID_CURRENT,
        crossed_type: true,
      });

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [USER_GM],
        ACTOR_ID,
      );

      expect(result.results[0].outcome).toBe('enrolled');
      expect(prisma.club_role_assignments.create).toHaveBeenCalled();
    });

    describe('writeTypeJumpEnrollment (year-cut path)', () => {
      const year = CURRENT_YEAR as never;

      it('returns skipped (no throw, no write) for a GM-eligible user into a CQ section', async () => {
        stubSection(CQ_SECTION_ID, 'Conquistadores');
        stubGmEligible([USER_GM]);
        prisma.club_role_assignments.findFirst.mockResolvedValue(null);

        const outcome = await service.writeTypeJumpEnrollment(prisma as never, {
          userId: USER_GM,
          destSectionId: CQ_SECTION_ID,
          year,
        });

        expect(outcome).toBe('skipped');
        expect(prisma.club_role_assignments.create).not.toHaveBeenCalled();
        expect(prisma.club_role_assignments.update).not.toHaveBeenCalled();
      });

      it('does not interfere for a non-GM user (proceeds past the guard)', async () => {
        stubSection(CQ_SECTION_ID, 'Conquistadores');
        stubGmEligible([]);
        prisma.club_role_assignments.findFirst.mockResolvedValue(null);
        prisma.club_types.findFirst.mockResolvedValue({
          club_type_id: AV_TYPE_ID,
        });
        prisma.club_sections.findFirst.mockResolvedValue({
          club_section_id: AV_SECTION_ID,
        });
        prisma.club_role_assignments.create.mockResolvedValue({
          assignment_id: 'new',
        });
        nextClassResolver.resolve.mockResolvedValue({
          kind: 'next_class',
          class_id: CLASS_CQ_AGE,
          display_order: 1,
          club_type_id: CQ_TYPE_ID,
          club_section_id: CQ_SECTION_ID,
          ecclesiastical_year_id: YEAR_ID_CURRENT,
          crossed_type: true,
        });

        const outcome = await service.writeTypeJumpEnrollment(prisma as never, {
          userId: USER_AV_GRADUATE,
          destSectionId: CQ_SECTION_ID,
          year,
        });

        expect(outcome).toBe('enrolled');
      });

      it('year-cut CQ->GM jump into a multi-year GM class now enrolls through the same path (no actor needed)', async () => {
        stubSection(GM_SECTION_ID, 'Guías Mayores');
        stubGmEligible([USER_GM]);
        prisma.club_role_assignments.findFirst.mockResolvedValue(null);
        prisma.club_types.findFirst.mockResolvedValue({
          club_type_id: CQ_TYPE_ID,
        });
        prisma.club_sections.findFirst.mockResolvedValue({
          club_section_id: CQ_SECTION_ID,
        });
        prisma.club_role_assignments.create.mockResolvedValue({
          assignment_id: 'new',
        });
        nextClassResolver.resolve.mockResolvedValue({
          kind: 'next_class',
          class_id: 308,
          display_order: 8,
          club_type_id: 3,
          club_section_id: GM_SECTION_ID,
          ecclesiastical_year_id: YEAR_ID_CURRENT,
          crossed_type: true,
        });

        const outcome = await service.writeTypeJumpEnrollment(prisma as never, {
          userId: USER_GM,
          destSectionId: GM_SECTION_ID,
          year,
        });

        expect(outcome).toBe('enrolled');
        expect(classPolicy.evaluate).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ classId: 308, mode: 'annual' }),
        );
        expect(classWriter.upsert).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ classId: 308 }),
        );
      });
    });
  });

  describe('annualEnroll — D01 blocked (A15)', () => {
    it('throws ANNUAL_ENROLL_REQUIRES_DIRECTIVE and writes nothing', async () => {
      await expect(service.annualEnroll(USER_A)).rejects.toMatchObject({
        code: ErrorCode.ANNUAL_ENROLL_REQUIRES_DIRECTIVE,
      });

      expect(prisma.club_role_assignments.findFirst).not.toHaveBeenCalled();
      expect(prisma.club_role_assignments.create).not.toHaveBeenCalled();
      expect(prisma.club_role_assignments.update).not.toHaveBeenCalled();
      expect(prisma.enrollments.create).not.toHaveBeenCalled();
      expect(
        authContext.invalidateUserAuthorizationCache,
      ).not.toHaveBeenCalled();
    });
  });

  /**
   * family-profiles C1/C2: annual continuation and the year-cut type jump make
   * a member assignment ACTIVE, so a dependent needs verified guardian consent.
   * The bulk endpoint reports it per user (outcome blocked, MR_CONSENT_NOT_VERIFIED)
   * and the batch goes on; the year-cut path skips the user without throwing.
   */
  describe('consent gate on activation (family-profiles)', () => {
    const DEPENDENT = 'dependent-minor-uuid';

    const asDependent = (verified: boolean) => {
      prisma.users.findUnique.mockResolvedValue(gateDependentUser(DEPENDENT));
      prisma.guardianships.findFirst.mockResolvedValue(
        verified ? { guardianship_id: 'g-1' } : null,
      );
    };

    const reactivate = () =>
      prisma.club_role_assignments.findFirst.mockResolvedValueOnce({
        assignment_id: 'inactive-member-2026',
        user_id: DEPENDENT,
        status: 'inactive',
        role_id: MEMBER_ROLE_ID,
      });

    it('continueUsers blocks reactivating an unverified dependent (MR_CONSENT_NOT_VERIFIED) and writes nothing', async () => {
      asDependent(false);
      reactivate();

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [DEPENDENT],
        ACTOR_ID,
      );

      expect(result.results).toEqual([
        expect.objectContaining({
          user_id: DEPENDENT,
          outcome: 'blocked',
          error_code: ErrorCode.MR_CONSENT_NOT_VERIFIED,
        }),
      ]);
      expect(prisma.club_role_assignments.update).not.toHaveBeenCalled();
      expect(auditLogs.recordEvent).not.toHaveBeenCalled();
    });

    it('continueUsers blocks reactivating an unverified self-registered 16-year-old (no dependent profile, FP3-02)', async () => {
      prisma.users.findUnique.mockResolvedValue(gateTeenUser(DEPENDENT, 16));
      prisma.guardianships.findFirst.mockResolvedValue(null);
      reactivate();

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [DEPENDENT],
        ACTOR_ID,
      );

      expect(result.results).toEqual([
        expect.objectContaining({
          user_id: DEPENDENT,
          outcome: 'blocked',
          error_code: ErrorCode.MR_CONSENT_NOT_VERIFIED,
        }),
      ]);
      expect(prisma.club_role_assignments.update).not.toHaveBeenCalled();
    });

    it('continueUsers blocks activating the base-section placeholder of an unverified dependent', async () => {
      asDependent(false);
      prisma.club_role_assignments.findFirst.mockResolvedValue(null);

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [DEPENDENT],
        ACTOR_ID,
      );

      expect(result.results[0]).toMatchObject({
        outcome: 'blocked',
        error_code: ErrorCode.MR_CONSENT_NOT_VERIFIED,
      });
      expect(prisma.club_role_assignments.update).not.toHaveBeenCalled();
      expect(prisma.club_role_assignments.create).not.toHaveBeenCalled();
    });

    it('continueUsers blocks creating an active member for an unverified dependent (type jump)', async () => {
      asDependent(false);
      // Same AV -> CQ jump as "POST CQ enrolls the AV graduate".
      prisma.club_sections.findUnique.mockResolvedValue({
        club_section_id: CQ_SECTION_ID,
        main_club_id: MAIN_CLUB_ID,
        active: true,
        club_type_id: CQ_TYPE_ID,
        club_types: { name: 'Conquistadores' },
      });
      prisma.club_types.findFirst.mockResolvedValue({
        club_type_id: AV_TYPE_ID,
        name: 'Aventureros',
      });
      prisma.club_sections.findFirst.mockResolvedValue({
        club_section_id: AV_SECTION_ID,
        main_club_id: MAIN_CLUB_ID,
        club_type_id: AV_TYPE_ID,
        active: true,
      });
      prisma.classes.findFirst.mockResolvedValue({
        class_id: 118,
        display_order: 18,
        club_type_id: AV_TYPE_ID,
      });
      prisma.club_role_assignments.findFirst.mockResolvedValue(null);
      membershipPolicy.resolveBase.mockResolvedValue({
        clubId: MAIN_CLUB_ID,
        baseSectionId: AV_SECTION_ID,
        clubTypeName: 'Aventureros',
      });
      nextClassResolver.resolve.mockResolvedValue({
        kind: 'next_class',
        class_id: CLASS_CQ_AGE,
        display_order: 1,
        club_type_id: CQ_TYPE_ID,
        club_section_id: CQ_SECTION_ID,
        ecclesiastical_year_id: YEAR_ID_CURRENT,
        crossed_type: true,
      });

      const result = await service.continueUsers(
        CQ_SECTION_ID,
        [DEPENDENT],
        ACTOR_ID,
      );

      expect(result.results[0]).toMatchObject({
        outcome: 'blocked',
        error_code: ErrorCode.MR_CONSENT_NOT_VERIFIED,
      });
      expect(prisma.club_role_assignments.create).not.toHaveBeenCalled();
    });

    it('continueUsers enrolls a verified dependent after the per-dependent lock', async () => {
      asDependent(true);
      reactivate();

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [DEPENDENT],
        ACTOR_ID,
      );

      expect(result.results[0]).toMatchObject({ outcome: 'enrolled' });
      expect(prisma.$executeRaw).toHaveBeenCalled();
      expect(prisma.club_role_assignments.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'active' }),
        }),
      );
    });

    it('continueUsers enrolls an adult without a consent lookup', async () => {
      reactivate();

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [USER_RETURNED],
        ACTOR_ID,
      );

      expect(result.results[0]).toMatchObject({ outcome: 'enrolled' });
      expect(prisma.guardianships.findFirst).not.toHaveBeenCalled();
    });

    describe('writeTypeJumpEnrollment (year-cut path)', () => {
      const year = CURRENT_YEAR as never;
      const stubJump = () => {
        prisma.club_sections.findUnique.mockResolvedValue({
          club_section_id: CQ_SECTION_ID,
          main_club_id: MAIN_CLUB_ID,
          active: true,
          club_types: { name: 'Conquistadores' },
        });
        prisma.club_role_assignments.findFirst.mockResolvedValue(null);
        prisma.club_types.findFirst.mockResolvedValue({
          club_type_id: AV_TYPE_ID,
        });
        prisma.club_sections.findFirst.mockResolvedValue({
          club_section_id: AV_SECTION_ID,
        });
        prisma.club_role_assignments.create.mockResolvedValue({
          assignment_id: 'new',
        });
        nextClassResolver.resolve.mockResolvedValue({
          kind: 'next_class',
          class_id: CLASS_CQ_AGE,
          display_order: 1,
          club_type_id: CQ_TYPE_ID,
          club_section_id: CQ_SECTION_ID,
          ecclesiastical_year_id: YEAR_ID_CURRENT,
          crossed_type: true,
        });
      };

      it('skips an unverified dependent without throwing and writes nothing', async () => {
        stubJump();
        asDependent(false);

        const outcome = await service.writeTypeJumpEnrollment(prisma as never, {
          userId: DEPENDENT,
          destSectionId: CQ_SECTION_ID,
          year,
        });

        expect(outcome).toBe('skipped');
        expect(prisma.club_role_assignments.create).not.toHaveBeenCalled();
        expect(prisma.club_role_assignments.update).not.toHaveBeenCalled();
      });

      it('enrolls a verified dependent', async () => {
        stubJump();
        asDependent(true);

        const outcome = await service.writeTypeJumpEnrollment(prisma as never, {
          userId: DEPENDENT,
          destSectionId: CQ_SECTION_ID,
          year,
        });

        expect(outcome).toBe('enrolled');
        expect(prisma.club_role_assignments.create).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe('members only, age range and GET/POST parity', () => {
    const USER_STAFF = 'user-staff-only-uuid';
    const USER_GM_COUNSELOR = 'user-gm-counselor-uuid';
    const USER_ADULT = 'user-over-age-uuid';
    const USER_CHILD = 'user-child-uuid';
    const GM_TYPE_ID = 3;

    function stubSection(
      sectionId: number,
      typeId: number,
      typeName: string,
    ): void {
      prisma.club_sections.findUnique.mockResolvedValue({
        club_section_id: sectionId,
        main_club_id: MAIN_CLUB_ID,
        active: true,
        club_type_id: typeId,
        club_types: { name: typeName },
      });
    }

    // Catalog: Aventureros starts at 4, the next older club type at 10 =>
    // Aventureros max age 9. Guías Mayores has no older type (no limit).
    function stubClassCatalog(): void {
      prisma.classes.findFirst.mockImplementation(
        async (args: {
          where?: { club_type_id?: number | { not: number } };
        }) => {
          const typeFilter = args?.where?.club_type_id;
          if (typeFilter === AV_TYPE_ID) return { minimum_age: 4 };
          if (typeFilter === GM_TYPE_ID) return { minimum_age: 16 };
          if (typeof typeFilter === 'object') {
            return typeFilter.not === AV_TYPE_ID ? { minimum_age: 10 } : null;
          }
          return null;
        },
      );
    }

    function staffRow(userId: string, roleName: string, sectionId: number) {
      return {
        user_id: userId,
        status: 'active',
        active: true,
        ecclesiastical_year_id: YEAR_ID_CURRENT,
        club_section_id: sectionId,
        users: {
          name: 'Staff',
          paternal_last_name: 'Adulto',
          maternal_last_name: 'Prueba',
        },
        roles: { role_name: roleName },
      };
    }

    function stubGmEligible(userIds: string[]): void {
      prisma.enrollments.findMany.mockImplementation(
        async (args: { where?: { user_id?: { in: string[] } } }) =>
          (args?.where?.user_id?.in ?? [])
            .filter((id) => userIds.includes(id))
            .map((id) => ({
              enrollment_id: 7,
              user_id: id,
              investiture_status: 'INVESTIDO',
            })),
      );
    }

    it('does not list a staff-only adult of an Aventureros section and never resolves their base', async () => {
      stubSection(AV_SECTION_ID, AV_TYPE_ID, 'Aventureros');
      stubClassCatalog();
      membershipPolicy.listNotEnrolled.mockResolvedValue([]);
      prisma.club_role_assignments.findMany.mockResolvedValue([
        staffRow(USER_STAFF, 'deputy-director', AV_SECTION_ID),
        staffRow('user-secretary', 'secretary', AV_SECTION_ID),
        staffRow('user-counselor', 'counselor', AV_SECTION_ID),
      ]);

      const result = await service.listContinuations(
        AV_SECTION_ID,
        pagination(),
      );

      expect(result.data).toEqual([]);
      expect(membershipPolicy.resolveBase).not.toHaveBeenCalled();
    });

    it('does not list a GM member who is counselor in AV there, and still lists them in GM', async () => {
      stubClassCatalog();
      membershipPolicy.listNotEnrolled.mockResolvedValue([]);

      stubSection(AV_SECTION_ID, AV_TYPE_ID, 'Aventureros');
      prisma.club_role_assignments.findMany.mockResolvedValue([
        staffRow(USER_GM_COUNSELOR, 'counselor', AV_SECTION_ID),
      ]);
      const inAv = await service.listContinuations(AV_SECTION_ID, pagination());
      expect(inAv.data).toEqual([]);

      stubSection(GM_SECTION_ID, GM_TYPE_ID, 'Guías Mayores');
      membershipPolicy.listNotEnrolled.mockResolvedValue([
        { user_id: USER_GM_COUNSELOR, name: 'Laura Gómez' },
      ]);
      prisma.club_role_assignments.findMany.mockResolvedValue([
        {
          ...staffRow(USER_GM_COUNSELOR, 'member', GM_SECTION_ID),
          status: 'inactive',
        },
      ]);
      stubGmEligible([USER_GM_COUNSELOR]);

      const inGm = await service.listContinuations(GM_SECTION_ID, pagination());

      expect(inGm.data).toEqual([
        expect.objectContaining({
          user_id: USER_GM_COUNSELOR,
          base_section_id: GM_SECTION_ID,
          eligibility: 'eligible',
          blocked_reason: null,
        }),
      ]);
    });

    it('lists an over-age member inactive of AV as blocked with ANNUAL_AGE_ABOVE_CLUB_TYPE', async () => {
      stubSection(AV_SECTION_ID, AV_TYPE_ID, 'Aventureros');
      stubClassCatalog();
      membershipPolicy.listNotEnrolled.mockResolvedValue([
        { user_id: USER_ADULT, name: 'Adulto Mayor' },
        { user_id: USER_CHILD, name: 'Niño Pequeño' },
      ]);
      prisma.club_role_assignments.findMany.mockResolvedValue([]);
      prisma.users.findMany.mockResolvedValue([
        { user_id: USER_ADULT, birthday: new Date('1985-05-05') },
        { user_id: USER_CHILD, birthday: new Date('2019-05-05') },
      ]);

      const result = await service.listContinuations(
        AV_SECTION_ID,
        pagination(),
      );

      const adult = result.data.find((row) => row.user_id === USER_ADULT);
      const child = result.data.find((row) => row.user_id === USER_CHILD);
      expect(adult).toMatchObject({
        eligibility: 'blocked',
        blocked_reason: ErrorCode.ANNUAL_AGE_ABOVE_CLUB_TYPE,
      });
      expect(child).toMatchObject({
        eligibility: 'eligible',
        blocked_reason: null,
      });
    });

    it('lists a GM-eligible person found in an AV section as blocked with CLUB_ROLE_MEMBER_REQUIRES_GUIDE_MAJOR_SECTION', async () => {
      stubSection(AV_SECTION_ID, AV_TYPE_ID, 'Aventureros');
      stubClassCatalog();
      membershipPolicy.listNotEnrolled.mockResolvedValue([
        { user_id: USER_ADULT, name: 'Guía Mayor' },
      ]);
      prisma.club_role_assignments.findMany.mockResolvedValue([]);
      prisma.users.findMany.mockResolvedValue([
        { user_id: USER_ADULT, birthday: new Date('1985-05-05') },
      ]);
      stubGmEligible([USER_ADULT]);

      const result = await service.listContinuations(
        AV_SECTION_ID,
        pagination(),
      );

      expect(result.data[0]).toMatchObject({
        user_id: USER_ADULT,
        eligibility: 'blocked',
        blocked_reason: ErrorCode.CLUB_ROLE_MEMBER_REQUIRES_GUIDE_MAJOR_SECTION,
      });
    });

    it('surfaces a blocked suggested class as eligibility blocked with its code', async () => {
      stubSection(GM_SECTION_ID, GM_TYPE_ID, 'Guías Mayores');
      stubClassCatalog();
      membershipPolicy.listNotEnrolled.mockResolvedValue([
        { user_id: USER_A, name: 'Ana López' },
      ]);
      prisma.club_role_assignments.findMany.mockResolvedValue([]);
      nextClassResolver.resolve.mockResolvedValue({
        kind: 'policy_blocked',
        code: ErrorCode.CLASS_PREREQUISITE_NOT_MET,
      });

      const result = await service.listContinuations(
        GM_SECTION_ID,
        pagination(),
      );

      expect(result.data[0]).toMatchObject({
        eligibility: 'blocked',
        blocked_reason: ErrorCode.CLASS_PREREQUISITE_NOT_MET,
        suggested_class: {
          status: 'blocked',
          code: ErrorCode.CLASS_PREREQUISITE_NOT_MET,
        },
      });
    });

    it('POST refuses an over-age person for an AV section (inactive row) and writes nothing', async () => {
      stubSection(AV_SECTION_ID, AV_TYPE_ID, 'Aventureros');
      stubClassCatalog();
      // Default users.findUnique is an adult born in 1990.
      prisma.club_role_assignments.findFirst.mockResolvedValueOnce({
        assignment_id: 'av-inactive',
        status: 'inactive',
        role_id: MEMBER_ROLE_ID,
      });

      const result = await service.continueUsers(
        AV_SECTION_ID,
        [USER_ADULT],
        ACTOR_ID,
      );

      expect(result.results[0]).toMatchObject({
        outcome: 'blocked',
        error_code: ErrorCode.ANNUAL_AGE_ABOVE_CLUB_TYPE,
      });
      expect(prisma.club_role_assignments.update).not.toHaveBeenCalled();
      expect(prisma.club_role_assignments.create).not.toHaveBeenCalled();
      expect(auditLogs.recordEvent).not.toHaveBeenCalled();
    });

    it('POST refuses an over-age person with no member row yet and writes nothing', async () => {
      stubSection(AV_SECTION_ID, AV_TYPE_ID, 'Aventureros');
      stubClassCatalog();
      prisma.club_role_assignments.findFirst.mockResolvedValue(null);
      membershipPolicy.resolveBase.mockResolvedValue({
        clubId: MAIN_CLUB_ID,
        baseSectionId: AV_SECTION_ID,
        clubTypeName: 'Aventureros',
      });

      const result = await service.continueUsers(
        AV_SECTION_ID,
        [USER_ADULT],
        ACTOR_ID,
      );

      expect(result.results[0]).toMatchObject({
        outcome: 'blocked',
        error_code: ErrorCode.ANNUAL_AGE_ABOVE_CLUB_TYPE,
      });
      expect(prisma.club_role_assignments.update).not.toHaveBeenCalled();
      expect(prisma.club_role_assignments.create).not.toHaveBeenCalled();
    });
  });

  describe('multi-year Guía Mayor continuation', () => {
    const gmDecision = (continuation?: unknown) => ({
      kind: 'next_class',
      class_id: 308,
      display_order: 8,
      club_type_id: 3,
      club_section_id: GM_SECTION_ID,
      ecclesiastical_year_id: YEAR_ID_CURRENT,
      crossed_type: false,
      ...(continuation ? { continuation } : {}),
    });

    beforeEach(() => {
      prisma.club_role_assignments.findFirst.mockResolvedValueOnce({
        assignment_id: 'gm-not-enrolled-2026',
        status: 'inactive',
        role_id: MEMBER_ROLE_ID,
      });
    });

    it('keep: carries the SAME enrollment into the year, no new enrollment', async () => {
      nextClassResolver.resolve.mockResolvedValue(
        gmDecision({ mode: 'keep', enrollment_id: 77 }),
      );

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [USER_RETURNED],
        ACTOR_ID,
      );

      expect(classPolicy.evaluate).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ classId: 308, continuation: 'keep' }),
      );
      expect(classWriter.carryForward).toHaveBeenCalledWith(expect.anything(), {
        enrollmentId: 77,
        toYearId: YEAR_ID_CURRENT,
      });
      expect(classWriter.upsert).not.toHaveBeenCalled();
      expect(expireEnrollmentsInTx).not.toHaveBeenCalled();
      expect(result.results[0]).toMatchObject({
        outcome: 'enrolled',
        enrollment_id: 77,
      });
    });

    it('next class after investiture goes through the normal enrollment path', async () => {
      nextClassResolver.resolve.mockResolvedValue({
        ...gmDecision(),
        class_id: 309,
      });

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [USER_RETURNED],
        ACTOR_ID,
      );

      expect(classWriter.carryForward).not.toHaveBeenCalled();
      expect(classWriter.upsert).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ classId: 309 }),
      );
      expect(result.results[0]).toMatchObject({
        outcome: 'enrolled',
        enrollment_id: 99,
      });
    });

    it('reopen: expires the old enrollment as the actor, then opens the class again', async () => {
      (expireEnrollmentsInTx as jest.Mock).mockResolvedValue([77]);
      nextClassResolver.resolve.mockResolvedValue(
        gmDecision({ mode: 'reopen', expire_enrollment_id: 77 }),
      );

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [USER_RETURNED],
        ACTOR_ID,
      );

      expect(expireEnrollmentsInTx).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          enrollmentIds: [77],
          actorId: ACTOR_ID,
        }),
      );
      expect(classWriter.upsert).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ classId: 308 }),
      );
      expect(result.results[0]).toMatchObject({
        outcome: 'enrolled',
        enrollment_id: 99,
      });
    });

    it('reopen of an already EXPIRED enrollment does not expire again', async () => {
      nextClassResolver.resolve.mockResolvedValue(
        gmDecision({ mode: 'reopen', expire_enrollment_id: null }),
      );

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [USER_RETURNED],
        ACTOR_ID,
      );

      expect(expireEnrollmentsInTx).not.toHaveBeenCalled();
      expect(classWriter.upsert).toHaveBeenCalled();
      expect(result.results[0].outcome).toBe('enrolled');
    });

    it('reopen is blocked (nothing written) while a pending investiture request locks the old enrollment', async () => {
      (expireEnrollmentsInTx as jest.Mock).mockResolvedValue([]);
      nextClassResolver.resolve.mockResolvedValue(
        gmDecision({ mode: 'reopen', expire_enrollment_id: 77 }),
      );

      const result = await service.continueUsers(
        GM_SECTION_ID,
        [USER_RETURNED],
        ACTOR_ID,
      );

      expect(result.results[0]).toMatchObject({
        outcome: 'blocked',
        error_code: ErrorCode.INVESTITURE_REQUEST_ACTIVE_EXISTS,
      });
      expect(classWriter.upsert).not.toHaveBeenCalled();
    });
  });
});
