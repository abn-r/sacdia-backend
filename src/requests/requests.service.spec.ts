import { clubRoleLabel } from '../common/constants/club-directiva-roles';
import {
  gateAwareUserFindUnique,
  gateDependentUser,
  gateTeenUser,
} from '../membership-requests/activation-gate.testing';
import { RequestsService } from './requests.service';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import { ErrorCode } from '../common/errors/error-codes';
import {
  AppConflictException,
  AppForbiddenException,
} from '../common/errors/app.exception';
import { ClubRoleEligibilityService } from '../club-role-eligibility/club-role-eligibility.service';
import { ActorSectionScopeService } from '../coordination/actor-section-scope.service';

describe('RequestsService', () => {
  const createTransactionMock = () => ({
    club_role_assignments: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      updateManyAndReturn: jest.fn().mockResolvedValue([{ user_id: 'user-1' }]),
      findMany: jest
        .fn()
        .mockResolvedValue([{ roles: { role_name: 'member' } }]),
      count: jest.fn().mockResolvedValue(0),
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ assignment_id: 'assignment-1' }),
    },
    roles: {
      findUnique: jest.fn().mockResolvedValue({ role_name: 'member' }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    role_slot_limits: {
      findUnique: jest.fn().mockResolvedValue(null),
    },
    role_assignment_requests: {
      update: jest.fn().mockResolvedValue({ request_id: 'role-request-1' }),
    },
    club_transfer_requests: {
      update: jest.fn().mockResolvedValue({
        transfer_request_id: 'transfer-1',
        user_id: 'user-1',
        status: 'approved',
        user: { user_id: 'user-1', name: 'Ana', paternal_last_name: 'López' },
        from_section: { club_types: { name: 'Aventureros' } },
        to_section: { club_types: { name: 'Conquistadores' } },
        reviewer: {
          user_id: 'reviewer-1',
          name: 'Dir',
          paternal_last_name: 'Ector',
        },
      }),
    },
    club_sections: {
      findUnique: jest.fn().mockResolvedValue({
        club_section_id: 20,
        club_type_id: 2,
      }),
    },
    ecclesiastical_years: {
      findFirst: jest.fn().mockResolvedValue({
        year_id: 2026,
        start_date: new Date('2026-01-01'),
      }),
    },
    // `birthday` serves class-enrollment logic; the consent gate selects
    // `dependent_profile` and gets an adult unless a test says otherwise.
    users: {
      findUnique: gateAwareUserFindUnique({ birthday: new Date('2016-01-01') }),
    },
    enrollments: {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ enrollment_id: 101 }),
      update: jest.fn().mockResolvedValue({ enrollment_id: 101 }),
    },
    guardianships: {
      findFirst: jest.fn().mockResolvedValue(null),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
  });

  let transactionMock: ReturnType<typeof createTransactionMock>;

  const prisma = {
    $transaction: jest.fn(),
    club_transfer_requests: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
    },
    club_role_assignments: {
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn(),
    },
    users_pr: {
      findUnique: jest.fn(),
    },
    club_sections: {
      findUnique: jest.fn(),
    },
    users: {
      findUnique: jest.fn(),
    },
    roles: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
    },
    role_assignment_requests: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
    },
    role_slot_limits: {
      findUnique: jest.fn(),
    },
    ecclesiastical_years: {
      findFirst: jest.fn(),
    },
  };

  const notifications = {
    sendToSectionRole: jest.fn(),
    sendToUser: jest.fn(),
    notifySafe: jest.fn(),
  };

  const authorizationContext = {
    canManageClub: jest.fn().mockResolvedValue(false),
    resolveUserAuthorization: jest.fn(),
    invalidateUserAuthorizationCache: jest.fn().mockResolvedValue(undefined),
  };

  const roleEligibility = {
    assertAssignment: jest.fn(),
  };

  const actorSectionScope = {
    resolve: jest.fn(),
    includesSection: jest.fn(),
  };

  let service: RequestsService;

  beforeEach(() => {
    jest.clearAllMocks();
    roleEligibility.assertAssignment.mockReset().mockResolvedValue({
      allowed: true,
    });
    authorizationContext.canManageClub.mockResolvedValue(false);
    actorSectionScope.resolve.mockResolvedValue({
      all: false,
      sectionIds: [20],
      clubs: null,
    });
    actorSectionScope.includesSection.mockImplementation(
      (scope: { sectionIds: number[] }, sectionId: number) =>
        Promise.resolve(scope.sectionIds.includes(sectionId)),
    );
    transactionMock = createTransactionMock();
    prisma.$transaction.mockImplementation(
      (
        callback: (
          tx: ReturnType<typeof createTransactionMock>,
        ) => Promise<unknown>,
      ) => callback(transactionMock),
    );
    prisma.club_transfer_requests.findUnique.mockResolvedValue({
      transfer_request_id: 'transfer-1',
      user_id: 'user-1',
      from_section_id: 10,
      to_section_id: 20,
      status: 'pending',
      user: { user_id: 'user-1', name: 'Ana' },
    });
    prisma.users_pr.findUnique.mockResolvedValue({
      active_club_assignment_id: 'assignment-1',
    });
    prisma.club_role_assignments.findFirst.mockResolvedValue({
      assignment_id: 'assignment-1',
      club_section_id: 10,
      club_sections: { club_type_id: 2 },
    });
    prisma.club_sections.findUnique.mockResolvedValue({
      club_section_id: 20,
      club_type_id: 2,
      main_club_id: 12,
    });
    authorizationContext.resolveUserAuthorization.mockResolvedValue({
      authorization: {
        grants: {
          club_assignments: [
            {
              status: 'active',
              section: { club_section_id: 20 },
            },
          ],
        },
      },
    });

    service = new RequestsService(
      prisma as unknown as PrismaService,
      notifications as unknown as NotificationsService,
      authorizationContext as unknown as AuthorizationContextService,
      roleEligibility as unknown as ClubRoleEligibilityService,
      actorSectionScope as unknown as ActorSectionScopeService,
    );
  });

  describe('reviewTransfer', () => {
    it('keeps current class enrollment unchanged when transfer is approved', async () => {
      await service.reviewTransfer('transfer-1', 'reviewer-1', 'approved');

      expect(transactionMock.enrollments.updateMany).not.toHaveBeenCalled();
      expect(transactionMock.enrollments.create).not.toHaveBeenCalled();
      expect(
        transactionMock.club_role_assignments.updateManyAndReturn,
      ).toHaveBeenCalledWith({
        where: {
          user_id: 'user-1',
          club_section_id: 10,
          active: true,
          status: 'active',
        },
        data: {
          club_section_id: 20,
          modified_at: expect.any(Date),
        },
        select: { user_id: true },
      });
      expect(
        authorizationContext.invalidateUserAuthorizationCache,
      ).toHaveBeenCalledWith('user-1');
      expect(notifications.notifySafe).toHaveBeenCalledWith(
        'user-1',
        expect.any(String),
        expect.any(String),
        expect.objectContaining({
          type: 'transfer',
          entity_id: 'transfer-1',
          action: 'approved',
          route: '/transfer/transfer-1',
        }),
        'requests:transfer_approved',
      );
    });

    it('asserts every moved active assignment against the destination section', async () => {
      transactionMock.club_role_assignments.findMany.mockResolvedValueOnce([
        { roles: { role_name: 'member' } },
        { roles: { role_name: 'secretary' } },
      ]);

      await service.reviewTransfer('transfer-1', 'reviewer-1', 'approved');

      expect(roleEligibility.assertAssignment).toHaveBeenCalledTimes(2);
      expect(roleEligibility.assertAssignment).toHaveBeenCalledWith({
        userId: 'user-1',
        roleName: 'secretary',
        clubSectionId: 20,
        db: transactionMock,
      });
      expect(
        transactionMock.club_role_assignments.updateManyAndReturn,
      ).toHaveBeenCalled();
    });

    it.each([
      ErrorCode.CLUB_ROLE_GUIDE_MAJOR_REQUIRED,
      ErrorCode.CLUB_ROLE_MEMBER_REQUIRES_GUIDE_MAJOR_SECTION,
    ])('hard-fails with %s and moves nothing', async (code) => {
      roleEligibility.assertAssignment.mockRejectedValueOnce(
        new AppForbiddenException(code),
      );

      await expect(
        service.reviewTransfer('transfer-1', 'reviewer-1', 'approved'),
      ).rejects.toMatchObject({ code });

      expect(
        transactionMock.club_role_assignments.updateManyAndReturn,
      ).not.toHaveBeenCalled();
      expect(
        transactionMock.club_transfer_requests.update,
      ).not.toHaveBeenCalled();
      expect(notifications.notifySafe).not.toHaveBeenCalled();
    });

    it('deduplicates exactly the users returned by transfer assignment writes', async () => {
      transactionMock.club_role_assignments.updateManyAndReturn.mockResolvedValue(
        [{ user_id: 'user-1' }, { user_id: 'user-1' }],
      );

      await service.reviewTransfer('transfer-1', 'reviewer-1', 'approved');

      expect(
        authorizationContext.invalidateUserAuthorizationCache,
      ).toHaveBeenCalledTimes(1);
      expect(
        authorizationContext.invalidateUserAuthorizationCache,
      ).toHaveBeenCalledWith('user-1');
    });

    it('does not clean up when transfer writes return no assignments', async () => {
      transactionMock.club_role_assignments.updateManyAndReturn.mockResolvedValue(
        [],
      );

      await service.reviewTransfer('transfer-1', 'reviewer-1', 'approved');

      expect(
        authorizationContext.invalidateUserAuthorizationCache,
      ).not.toHaveBeenCalled();
    });

    it('does not touch authority for a rejected transfer', async () => {
      await service.reviewTransfer('transfer-1', 'reviewer-1', 'rejected');

      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(
        authorizationContext.invalidateUserAuthorizationCache,
      ).not.toHaveBeenCalled();
    });

    it('answers 404 when the destination section is outside the reviewer scope', async () => {
      actorSectionScope.resolve.mockResolvedValueOnce({
        all: false,
        sectionIds: [99],
        clubs: null,
      });

      await expect(
        service.reviewTransfer('transfer-1', 'reviewer-1', 'approved'),
      ).rejects.toMatchObject({
        code: ErrorCode.REQUEST_TRANSFER_NOT_FOUND,
      });

      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(actorSectionScope.resolve).toHaveBeenCalledWith('reviewer-1', {
        club: 'requests:review',
        global: 'requests:review',
      });
    });

    it('checks scope before revealing that a request was already reviewed', async () => {
      prisma.club_transfer_requests.findUnique.mockResolvedValueOnce({
        transfer_request_id: 'transfer-1',
        user_id: 'user-1',
        from_section_id: 10,
        to_section_id: 77,
        status: 'approved',
      });

      await expect(
        service.reviewTransfer('transfer-1', 'reviewer-1', 'approved'),
      ).rejects.toMatchObject({
        code: ErrorCode.REQUEST_TRANSFER_NOT_FOUND,
      });
    });

    it('allows review when the destination section is in the reviewer scope', async () => {
      actorSectionScope.resolve.mockResolvedValueOnce({ all: true });
      actorSectionScope.includesSection.mockResolvedValueOnce(true);

      await service.reviewTransfer('transfer-1', 'reviewer-1', 'approved');

      expect(prisma.$transaction).toHaveBeenCalled();
    });
  });

  describe('createTransferRequest', () => {
    it('includes a deep-link route in transfer-created notifications', async () => {
      prisma.users.findUnique.mockResolvedValue({
        name: 'Ana',
        paternal_last_name: 'López',
      });
      prisma.club_transfer_requests.findFirst.mockResolvedValue(null);
      prisma.club_transfer_requests.create.mockResolvedValue({
        transfer_request_id: 'transfer-1',
      });

      await service.createTransferRequest('user-1', 10, 20);

      expect(notifications.sendToSectionRole).toHaveBeenCalledWith(
        20,
        ['director'],
        expect.any(String),
        expect.any(String),
        expect.objectContaining({
          type: 'transfer_request_created',
          entity_id: 'transfer-1',
          status: 'pending',
          clubSectionId: '20',
        }),
        'requests:transfer_created',
      );
    });

    it('rejects transfer requests to a different club type so the class remains stable', async () => {
      prisma.club_sections.findUnique.mockResolvedValue({
        club_section_id: 30,
        club_type_id: 3,
      });

      await expect(
        service.createTransferRequest('user-1', 10, 30),
      ).rejects.toMatchObject({
        code: ErrorCode.REQUEST_TRANSFER_TYPE_MISMATCH,
      });

      expect(prisma.club_transfer_requests.create).not.toHaveBeenCalled();
    });
  });

  describe('createAssignmentRequest', () => {
    it('rejects requesting a second director in the same section even when role_slot_limits is not seeded', async () => {
      prisma.club_sections.findUnique.mockResolvedValue({
        club_section_id: 20,
      });
      prisma.users.findUnique.mockResolvedValue({ user_id: 'user-2' });
      prisma.roles.findUnique.mockResolvedValue({
        role_id: 'role-director',
        role_name: 'director',
      });
      prisma.role_slot_limits.findUnique.mockResolvedValue(null);
      prisma.ecclesiastical_years.findFirst.mockResolvedValue({
        year_id: 2026,
      });
      prisma.club_role_assignments.count.mockResolvedValue(1);
      prisma.role_assignment_requests.count.mockResolvedValue(0);

      await expect(
        service.createAssignmentRequest(
          20,
          'user-2',
          'role-director',
          'requester-1',
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.REQUEST_ROLE_SLOT_LIMIT_REACHED,
      });

      expect(prisma.role_assignment_requests.create).not.toHaveBeenCalled();
      // Slot count MUST be scoped to the active year and status='active'
      expect(prisma.club_role_assignments.count).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            ecclesiastical_year_id: 2026,
            status: 'active',
          }),
        }),
      );
    });

    it('scopes exclusivity check to ecclesiastical year and status=active', async () => {
      // Secretary request in year 2026; there is a secretary-treasurer in year 2025 only.
      // The conflict check scoped to 2026 returns null → request must be accepted.
      prisma.club_sections.findUnique.mockResolvedValue({
        club_section_id: 20,
      });
      prisma.users.findUnique.mockResolvedValue({ user_id: 'user-3' });
      prisma.roles.findUnique.mockResolvedValue({
        role_id: 'role-secretary',
        role_name: 'secretary',
      });
      prisma.role_slot_limits.findUnique.mockResolvedValue({
        max_per_section: 1,
      });
      prisma.ecclesiastical_years.findFirst.mockResolvedValue({
        year_id: 2026,
      });
      // No existing secretary in year 2026 → slot OK
      prisma.club_role_assignments.count.mockResolvedValue(0);
      prisma.role_assignment_requests.count.mockResolvedValue(0);
      // No conflicting secretary-treasurer in year 2026 → exclusivity OK
      prisma.roles.findMany.mockResolvedValue([{ role_id: 'role-sec-tr' }]);
      prisma.club_role_assignments.findFirst.mockResolvedValue(null);
      prisma.role_assignment_requests.findFirst.mockResolvedValue(null);
      prisma.role_assignment_requests.create.mockResolvedValue({
        request_id: 'req-new',
      });

      await expect(
        service.createAssignmentRequest(
          20,
          'user-3',
          'role-secretary',
          'requester-1',
        ),
      ).resolves.toBeDefined();

      // Exclusivity findFirst MUST scope to year + status='active'
      expect(prisma.club_role_assignments.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            ecclesiastical_year_id: 2026,
            status: 'active',
          }),
        }),
      );
    });
  });

  describe('createAssignmentRequest eligibility', () => {
    beforeEach(() => {
      prisma.club_sections.findUnique.mockResolvedValue({
        club_section_id: 20,
      });
      prisma.users.findUnique.mockResolvedValue({ user_id: 'user-2' });
      prisma.roles.findUnique.mockResolvedValue({
        role_id: 'role-x',
        role_name: 'secretary',
      });
      prisma.role_slot_limits.findUnique.mockResolvedValue(null);
      prisma.ecclesiastical_years.findFirst.mockResolvedValue({
        year_id: 2026,
      });
      prisma.club_role_assignments.count.mockResolvedValue(0);
      prisma.role_assignment_requests.count.mockResolvedValue(0);
      prisma.roles.findMany.mockResolvedValue([]);
      prisma.club_role_assignments.findFirst.mockResolvedValue(null);
      prisma.role_assignment_requests.findFirst.mockResolvedValue(null);
      prisma.role_assignment_requests.create.mockResolvedValue({
        request_id: 'req-new',
      });
    });

    it('creates the request when the assignment is allowed', async () => {
      await service.createAssignmentRequest(20, 'user-2', 'role-x', 'req-1');

      expect(roleEligibility.assertAssignment).toHaveBeenCalledWith({
        userId: 'user-2',
        roleName: 'secretary',
        clubSectionId: 20,
      });
      expect(prisma.role_assignment_requests.create).toHaveBeenCalled();
    });

    it.each([
      ErrorCode.CLUB_ROLE_GUIDE_MAJOR_REQUIRED,
      ErrorCode.CLUB_ROLE_MEMBER_REQUIRES_GUIDE_MAJOR_SECTION,
    ])('rejects before insert with %s', async (code) => {
      roleEligibility.assertAssignment.mockRejectedValueOnce(
        new AppForbiddenException(code),
      );

      await expect(
        service.createAssignmentRequest(20, 'user-2', 'role-x', 'req-1'),
      ).rejects.toMatchObject({ code });
      expect(prisma.role_assignment_requests.create).not.toHaveBeenCalled();
    });
  });

  describe('reviewAssignment', () => {
    beforeEach(() => {
      prisma.role_assignment_requests.findUnique.mockResolvedValue({
        request_id: 'role-request-1',
        user_id: 'user-2',
        requested_by: 'requester-1',
        role_id: 'role-member',
        club_section_id: 20,
        status: 'pending',
        role: { role_id: 'role-member', role_name: 'member' },
      });
      transactionMock.club_role_assignments.create.mockResolvedValue({
        assignment_id: 'assignment-2',
        user_id: 'user-2',
      });
    });

    it('versions the user returned by the approved assignment create', async () => {
      await service.reviewAssignment(
        'role-request-1',
        'approver-1',
        'approved',
      );

      expect(
        authorizationContext.invalidateUserAuthorizationCache,
      ).toHaveBeenCalledWith('user-2');
    });

    it('re-evaluates eligibility in the transaction before creating', async () => {
      await service.reviewAssignment(
        'role-request-1',
        'approver-1',
        'approved',
      );

      expect(roleEligibility.assertAssignment).toHaveBeenCalledWith({
        userId: 'user-2',
        roleName: 'member',
        clubSectionId: 20,
        db: transactionMock,
      });
    });

    it.each([
      ErrorCode.CLUB_ROLE_GUIDE_MAJOR_REQUIRED,
      ErrorCode.CLUB_ROLE_MEMBER_REQUIRES_GUIDE_MAJOR_SECTION,
    ])('rejects approval with %s and creates no assignment', async (code) => {
      roleEligibility.assertAssignment.mockRejectedValueOnce(
        new AppForbiddenException(code),
      );

      await expect(
        service.reviewAssignment('role-request-1', 'approver-1', 'approved'),
      ).rejects.toMatchObject({ code });
      expect(
        transactionMock.club_role_assignments.create,
      ).not.toHaveBeenCalled();
    });

    describe('duplicate membership guard (member role only)', () => {
      it('checks pending or same-club-type active assignments for the member role', async () => {
        await service.reviewAssignment(
          'role-request-1',
          'approver-1',
          'approved',
        );

        expect(
          transactionMock.club_role_assignments.findFirst,
        ).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              user_id: 'user-2',
              active: true,
              OR: [
                { status: 'pending' },
                { status: 'active', club_sections: { club_type_id: 2 } },
              ],
            },
          }),
        );
        expect(
          transactionMock.club_role_assignments.create,
        ).toHaveBeenCalledTimes(1);
      });

      it('rejects with 409 REQUEST_ASSIGNMENT_DUPLICATE_MEMBERSHIP and creates nothing', async () => {
        transactionMock.club_role_assignments.findFirst.mockResolvedValueOnce({
          assignment_id: 'existing-av-membership',
        });

        const attempt = service.reviewAssignment(
          'role-request-1',
          'approver-1',
          'approved',
        );

        await expect(attempt).rejects.toBeInstanceOf(AppConflictException);
        await expect(attempt).rejects.toMatchObject({
          code: ErrorCode.REQUEST_ASSIGNMENT_DUPLICATE_MEMBERSHIP,
        });
        expect(
          transactionMock.club_role_assignments.create,
        ).not.toHaveBeenCalled();
        expect(
          transactionMock.role_assignment_requests.update,
        ).not.toHaveBeenCalled();
      });

      it('does not apply the guard to leadership roles', async () => {
        prisma.role_assignment_requests.findUnique.mockResolvedValue({
          request_id: 'role-request-1',
          user_id: 'user-2',
          requested_by: 'requester-1',
          role_id: 'role-counselor',
          club_section_id: 20,
          status: 'pending',
          role: { role_id: 'role-counselor', role_name: 'counselor' },
        });
        transactionMock.club_role_assignments.findFirst.mockResolvedValue({
          assignment_id: 'existing-av-membership',
        });

        await service.reviewAssignment(
          'role-request-1',
          'approver-1',
          'approved',
        );

        expect(
          transactionMock.club_role_assignments.findFirst,
        ).not.toHaveBeenCalled();
        expect(
          transactionMock.club_role_assignments.create,
        ).toHaveBeenCalledTimes(1);
      });
    });

    it('does not version authority for a rejected assignment request', async () => {
      await service.reviewAssignment(
        'role-request-1',
        'approver-1',
        'rejected',
      );

      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(
        authorizationContext.invalidateUserAuthorizationCache,
      ).not.toHaveBeenCalled();
    });
  });

  /**
   * family-profiles C1/C2: approving a role request or a transfer makes the
   * requester's assignment active in a section, so a dependent needs verified
   * guardian consent (same gate, same transaction, per-dependent lock).
   */
  describe('consent gate on activation (family-profiles)', () => {
    const asDependent = (verified: boolean) => {
      transactionMock.users.findUnique.gateRef.current =
        gateDependentUser('dependent');
      transactionMock.guardianships.findFirst.mockResolvedValue(
        verified ? { guardianship_id: 'g-1' } : null,
      );
    };

    describe('reviewAssignment approved', () => {
      beforeEach(() => {
        prisma.role_assignment_requests.findUnique.mockResolvedValue({
          request_id: 'role-request-1',
          user_id: 'user-2',
          requested_by: 'requester-1',
          role_id: 'role-member',
          club_section_id: 20,
          status: 'pending',
          role: { role_id: 'role-member', role_name: 'member' },
        });
        transactionMock.club_role_assignments.create.mockResolvedValue({
          assignment_id: 'assignment-2',
          user_id: 'user-2',
        });
      });

      it('rejects an unverified dependent with 409 MR_CONSENT_NOT_VERIFIED and creates nothing', async () => {
        asDependent(false);

        await expect(
          service.reviewAssignment('role-request-1', 'approver-1', 'approved'),
        ).rejects.toMatchObject({
          code: ErrorCode.MR_CONSENT_NOT_VERIFIED,
          status: 409,
        });
        expect(
          transactionMock.club_role_assignments.create,
        ).not.toHaveBeenCalled();
        expect(
          transactionMock.role_assignment_requests.update,
        ).not.toHaveBeenCalled();
      });

      it('rejects an unverified self-registered 16-year-old (no dependent profile) with 409 (FP3-01)', async () => {
        transactionMock.users.findUnique.gateRef.current = gateTeenUser(
          'user-2',
          16,
        );
        transactionMock.guardianships.findFirst.mockResolvedValue(null);

        await expect(
          service.reviewAssignment('role-request-1', 'approver-1', 'approved'),
        ).rejects.toMatchObject({
          code: ErrorCode.MR_CONSENT_NOT_VERIFIED,
          status: 409,
        });
        expect(
          transactionMock.club_role_assignments.create,
        ).not.toHaveBeenCalled();
      });

      it('creates for a verified dependent after the per-dependent lock', async () => {
        asDependent(true);

        await service.reviewAssignment(
          'role-request-1',
          'approver-1',
          'approved',
        );

        expect(transactionMock.$executeRaw).toHaveBeenCalledTimes(1);
        expect(
          transactionMock.club_role_assignments.create,
        ).toHaveBeenCalledTimes(1);
      });

      it('creates for an adult without a consent lookup', async () => {
        await service.reviewAssignment(
          'role-request-1',
          'approver-1',
          'approved',
        );

        expect(transactionMock.guardianships.findFirst).not.toHaveBeenCalled();
        expect(
          transactionMock.club_role_assignments.create,
        ).toHaveBeenCalledTimes(1);
      });
    });

    describe('reviewTransfer approved', () => {
      beforeEach(() => {
        // Isolate from once-queued authorization mocks of earlier tests.
        authorizationContext.canManageClub.mockReset().mockResolvedValue(true);
      });

      it('rejects moving an unverified dependent with 409 and moves nothing', async () => {
        asDependent(false);

        await expect(
          service.reviewTransfer('transfer-1', 'reviewer-1', 'approved'),
        ).rejects.toMatchObject({
          code: ErrorCode.MR_CONSENT_NOT_VERIFIED,
          status: 409,
        });
        expect(
          transactionMock.club_role_assignments.updateManyAndReturn,
        ).not.toHaveBeenCalled();
        expect(
          transactionMock.club_transfer_requests.update,
        ).not.toHaveBeenCalled();
      });

      it('moves a verified dependent and an adult', async () => {
        asDependent(true);
        await service.reviewTransfer('transfer-1', 'reviewer-1', 'approved');
        expect(
          transactionMock.club_role_assignments.updateManyAndReturn,
        ).toHaveBeenCalledTimes(1);

        transactionMock = createTransactionMock();
        await service.reviewTransfer('transfer-1', 'reviewer-1', 'approved');
        expect(
          transactionMock.club_role_assignments.updateManyAndReturn,
        ).toHaveBeenCalledTimes(1);
        expect(transactionMock.guardianships.findFirst).not.toHaveBeenCalled();
      });
    });
  });

  describe('getTransferRequests', () => {
    beforeEach(() => {
      prisma.club_transfer_requests.findMany.mockResolvedValue([]);
    });

    function lastWhere() {
      const call = prisma.club_transfer_requests.findMany.mock.calls.at(-1) as
        [{ where: Record<string, unknown> }] | undefined;
      return call?.[0].where;
    }

    it('adds the service roles held in the section being left', async () => {
      actorSectionScope.resolve.mockResolvedValue({ all: true });
      prisma.club_transfer_requests.findMany.mockResolvedValue([
        { user_id: 'u1', from_section_id: 3 },
        { user_id: 'u2', from_section_id: 4 },
      ]);
      prisma.club_role_assignments.findMany.mockResolvedValue([
        {
          user_id: 'u1',
          club_section_id: 3,
          roles: { role_name: 'director' },
        },
      ]);

      const result = await service.getTransferRequests({ userId: 'admin-1' });

      expect(result.map((row) => row.from_roles)).toEqual([['director'], []]);
    });

    it('lists every request for an actor with a global scope', async () => {
      actorSectionScope.resolve.mockResolvedValue({ all: true });

      await service.getTransferRequests({
        userId: 'admin-1',
        status: 'pending',
      });

      expect(lastWhere()).toEqual({ status: 'pending' });
    });

    it('lists own requests plus those of sections in the territory scope', async () => {
      const clubs = { local_field_id: 4 };
      actorSectionScope.resolve.mockResolvedValue({
        all: false,
        sectionIds: [],
        clubs,
      });

      await service.getTransferRequests({ userId: 'lf-1' });

      const sectionWhere = { clubs: { is: clubs } };
      expect(lastWhere()).toEqual({
        OR: [
          { user_id: 'lf-1' },
          { from_section: sectionWhere },
          { to_section: sectionWhere },
        ],
      });
    });

    it('keeps only own requests when the actor has no section scope', async () => {
      actorSectionScope.resolve.mockResolvedValue({
        all: false,
        sectionIds: [],
        clubs: null,
      });

      await service.getTransferRequests({ userId: 'member-1' });

      expect(lastWhere()).toEqual({ user_id: 'member-1' });
    });

    it('keeps the section filter when a sectionId is in scope', async () => {
      await service.getTransferRequests({
        userId: 'director-1',
        sectionId: 20,
      });

      expect(lastWhere()).toEqual({
        OR: [{ from_section_id: 20 }, { to_section_id: 20 }],
      });
    });
  });

  describe('countReviewable', () => {
    beforeEach(() => {
      prisma.club_transfer_requests.count.mockResolvedValue(3);
      prisma.role_assignment_requests.count.mockResolvedValue(2);
    });

    it('counts pending requests of every section for a global scope', async () => {
      actorSectionScope.resolve.mockResolvedValue({ all: true });

      await expect(service.countReviewable('admin-1')).resolves.toEqual({
        transfers: 3,
        role_assignments: 2,
      });

      expect(actorSectionScope.resolve).toHaveBeenCalledWith('admin-1', {
        club: 'requests:review',
        global: 'requests:review',
      });
      expect(prisma.club_transfer_requests.count).toHaveBeenCalledWith({
        where: { status: 'pending' },
      });
      expect(prisma.role_assignment_requests.count).toHaveBeenCalledWith({
        where: { status: 'pending' },
      });
    });

    it('limits transfers to the destination section and assignments to their section inside the territory', async () => {
      const clubs = { union_id: 5 };
      actorSectionScope.resolve.mockResolvedValue({
        all: false,
        sectionIds: [],
        clubs,
      });

      await service.countReviewable('union-1');

      const sectionWhere = { clubs: { is: clubs } };
      expect(prisma.club_transfer_requests.count).toHaveBeenCalledWith({
        where: { status: 'pending', to_section: sectionWhere },
      });
      expect(prisma.role_assignment_requests.count).toHaveBeenCalledWith({
        where: { status: 'pending', club_section: sectionWhere },
      });
    });

    it('returns zero without querying when the actor has no review scope', async () => {
      actorSectionScope.resolve.mockResolvedValue({
        all: false,
        sectionIds: [],
        clubs: null,
      });

      await expect(service.countReviewable('member-1')).resolves.toEqual({
        transfers: 0,
        role_assignments: 0,
      });
      expect(prisma.club_transfer_requests.count).not.toHaveBeenCalled();
      expect(prisma.role_assignment_requests.count).not.toHaveBeenCalled();
    });
  });
});

describe('clubRoleLabel', () => {
  it('never shows the role key to a person', () => {
    expect(clubRoleLabel('member')).toBe('Miembro');
    expect(clubRoleLabel('secretary-treasurer')).toBe('Secretario tesorero');
    expect(clubRoleLabel('counselor')).toBe('Consejero');
  });
});
