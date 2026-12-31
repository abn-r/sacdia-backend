import {
  gateAdultUser,
  gateDependentRows,
  gateDependentUser,
  gateTeenUser,
} from './activation-gate.testing';
import { Test, TestingModule } from '@nestjs/testing';
import { MembershipRequestsService } from './membership-requests.service';
import { ActingForCache } from '../auth/acting-for/acting-for.cache';
import { PrismaService } from '../prisma/prisma.service';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ErrorCode } from '../common/errors/error-codes';
import { ClubRoleEligibilityService } from '../club-role-eligibility/club-role-eligibility.service';
import { AppForbiddenException } from '../common/errors/app.exception';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { ConsentGateService } from './consent-gate.service';
import { LINKED_DEVICE_REVOKER } from '../guardianships/linked-device-revoker.port';
import { OnboardingModeService } from '../post-registration/onboarding/onboarding-mode.service';
import { photoStorageStub } from '../common/testing/member-photo-storage.testing';
import { FILE_STORAGE_SERVICE } from '../common/services/file-storage.service';

describe('MembershipRequestsService', () => {
  let service: MembershipRequestsService;

  const userId = '20a9a762-a4fa-49dd-93a6-3851e27f8b69';
  const actorId = userId;

  const pendingAssignment = {
    assignment_id: '0ef7d3c0-bb8a-47a9-af39-ec30dc3c0b5b',
    user_id: userId,
    club_section_id: 10,
    status: 'pending',
    active: true,
    expires_at: new Date('2026-05-30T00:00:00.000Z'),
    roles: { role_name: 'member' },
  };

  const createTransactionMock = () => ({
    club_role_assignments: {
      findFirst: jest.fn().mockResolvedValue(pendingAssignment),
      findMany: jest.fn(),
      findUnique: jest.fn().mockResolvedValue(pendingAssignment),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      updateManyAndReturn: jest.fn().mockResolvedValue([]),
      // Live (active or pending) assignments left after a rejection or expiry.
      // One by default: club selection only reopens when a test says so.
      count: jest.fn().mockResolvedValue(1),
    },
    users_pr: {
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    // Adults are the default: the consent gate is a no-op for them. Minors
    // (dependent profile or under the age of majority) are fed per test.
    users: {
      findUnique: jest.fn().mockResolvedValue(gateAdultUser()),
      findMany: jest.fn().mockResolvedValue([]),
    },
    guardianships: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
    },
    // Expiry of a custodial minor's request freezes the profile (P3-A18).
    dependent_profiles: {
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    // Custody-only persons that hold an account are teens (paused, not purged).
    account: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    // Per-dependent advisory lock taken by the consent gate.
    $executeRaw: jest.fn().mockResolvedValue(1),
  });

  let transactionMock: ReturnType<typeof createTransactionMock>;

  const mockPrismaService = {
    $transaction: jest.fn(),
    club_role_assignments: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
      findUnique: jest.fn(),
    },
    system_config: {
      findUnique: jest.fn(),
    },
    // Read by the consent block of listPending and by the new-request copy.
    users: {
      findMany: jest.fn(),
    },
    guardianships: {
      findMany: jest.fn(),
    },
  };

  const mockAuthorizationContext = {
    invalidateUserAuthorizationCache: jest.fn().mockResolvedValue(undefined),
  };

  const mockNotificationsService = {
    sendSilentToSection: jest.fn().mockResolvedValue(undefined),
    sendToSectionRole: jest.fn().mockResolvedValue(undefined),
  };

  const mockRoleEligibility = {
    assertAssignment: jest.fn(),
  };

  const mockAuditLogs = {
    recordEvent: jest.fn().mockResolvedValue(undefined),
  };

  const mockActingForCache = {
    bump: jest.fn().mockResolvedValue(undefined),
  };

  const mockOnboardingMode = {
    resolveModeWithoutPending: jest.fn().mockResolvedValue('club'),
  };

  const mockDeviceRevoker = {
    revokeAllForDependent: jest.fn().mockResolvedValue(0),
    revokeByGuardianship: jest.fn().mockResolvedValue(0),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    mockRoleEligibility.assertAssignment.mockReset().mockResolvedValue({
      allowed: true,
    });
    // Adults by default: no dependent anywhere.
    mockPrismaService.users.findMany.mockReset().mockResolvedValue([]);
    mockPrismaService.guardianships.findMany.mockReset().mockResolvedValue([]);
    transactionMock = createTransactionMock();
    mockPrismaService.$transaction.mockImplementation(
      (
        input:
          | ((tx: ReturnType<typeof createTransactionMock>) => Promise<unknown>)
          | Promise<unknown>[],
      ) => (Array.isArray(input) ? Promise.all(input) : input(transactionMock)),
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MembershipRequestsService,
        { provide: FILE_STORAGE_SERVICE, useValue: photoStorageStub() },
        { provide: PrismaService, useValue: mockPrismaService },
        {
          provide: AuthorizationContextService,
          useValue: mockAuthorizationContext,
        },
        { provide: NotificationsService, useValue: mockNotificationsService },
        { provide: ClubRoleEligibilityService, useValue: mockRoleEligibility },
        // Real gate: it only talks to the transaction client, which is mocked.
        ConsentGateService,
        { provide: AuditLogsService, useValue: mockAuditLogs },
        { provide: ActingForCache, useValue: mockActingForCache },
        { provide: LINKED_DEVICE_REVOKER, useValue: mockDeviceRevoker },
        { provide: OnboardingModeService, useValue: mockOnboardingMode },
      ],
    }).compile();

    service = module.get<MembershipRequestsService>(MembershipRequestsService);
  });

  describe('approve/reject', () => {
    beforeEach(() => {
      mockPrismaService.club_role_assignments.findUnique.mockResolvedValue(
        pendingAssignment,
      );
    });

    it('approves only when assignment belongs to the path club section', async () => {
      mockPrismaService.club_role_assignments.updateMany.mockResolvedValue({
        count: 1,
      });

      await service.approve(10, pendingAssignment.assignment_id, actorId);

      expect(
        transactionMock.club_role_assignments.updateMany,
      ).toHaveBeenCalledWith({
        where: {
          assignment_id: pendingAssignment.assignment_id,
          club_section_id: 10,
          status: 'pending',
          active: true,
        },
        data: {
          status: 'active',
          expires_at: null,
          modified_at: expect.any(Date),
        },
      });
    });

    it('asserts member eligibility in the tx before activating', async () => {
      await service.approve(10, pendingAssignment.assignment_id, actorId);

      expect(mockRoleEligibility.assertAssignment).toHaveBeenCalledWith({
        userId,
        roleName: 'member',
        clubSectionId: 10,
        db: transactionMock,
      });
    });

    it.each([
      ErrorCode.CLUB_ROLE_GUIDE_MAJOR_REQUIRED,
      ErrorCode.CLUB_ROLE_MEMBER_REQUIRES_GUIDE_MAJOR_SECTION,
    ])('hard-fails with %s and activates nothing', async (code) => {
      mockRoleEligibility.assertAssignment.mockRejectedValueOnce(
        new AppForbiddenException(code),
      );

      await expect(
        service.approve(10, pendingAssignment.assignment_id, actorId),
      ).rejects.toMatchObject({ code });

      expect(
        transactionMock.club_role_assignments.updateMany,
      ).not.toHaveBeenCalled();
      expect(
        mockAuthorizationContext.invalidateUserAuthorizationCache,
      ).not.toHaveBeenCalled();
    });

    it.each([
      ['frozen', { frozen_at: new Date('2026-10-20'), purged_at: null }],
      [
        'purged',
        {
          frozen_at: new Date('2026-10-20'),
          purged_at: new Date('2026-10-27'),
        },
      ],
    ])(
      'refuses a %s dependent with 404 MR_NOT_FOUND and activates nothing',
      async (_label, profile) => {
        transactionMock.dependent_profiles.findUnique.mockResolvedValue(
          profile,
        );

        await expect(
          service.approve(10, pendingAssignment.assignment_id, actorId),
        ).rejects.toMatchObject({ code: ErrorCode.MR_NOT_FOUND });

        expect(
          transactionMock.club_role_assignments.updateMany,
        ).not.toHaveBeenCalled();
        expect(mockRoleEligibility.assertAssignment).not.toHaveBeenCalled();
        expect(mockAuditLogs.recordEvent).not.toHaveBeenCalled();
      },
    );

    it('rejects path/assignment section mismatches as not found', async () => {
      transactionMock.club_role_assignments.updateMany.mockResolvedValue({
        count: 0,
      });
      transactionMock.club_role_assignments.findUnique.mockResolvedValue({
        ...pendingAssignment,
        club_section_id: 99,
      });

      await expect(
        service.approve(10, pendingAssignment.assignment_id, actorId),
      ).rejects.toMatchObject({ code: ErrorCode.MR_NOT_FOUND });

      expect(
        mockAuthorizationContext.invalidateUserAuthorizationCache,
      ).not.toHaveBeenCalled();
      expect(
        mockNotificationsService.sendSilentToSection,
      ).not.toHaveBeenCalled();
    });

    it('rejects only when assignment belongs to the path club section', async () => {
      mockPrismaService.club_role_assignments.updateMany.mockResolvedValue({
        count: 1,
      });

      await service.reject(10, pendingAssignment.assignment_id, actorId, 'No');

      expect(
        transactionMock.club_role_assignments.updateMany,
      ).toHaveBeenCalledWith({
        where: {
          assignment_id: pendingAssignment.assignment_id,
          club_section_id: 10,
          status: 'pending',
          active: true,
        },
        data: {
          status: 'rejected',
          expires_at: null,
          rejection_reason: 'No',
          modified_at: expect.any(Date),
        },
      });
    });
    describe('consent gate (FP-39)', () => {
      it('blocks a dependent with pending consent with 409 and activates nothing', async () => {
        transactionMock.users.findUnique.mockResolvedValue(
          gateDependentUser(userId),
        );
        transactionMock.guardianships.findFirst.mockResolvedValue(null);

        await expect(
          service.approve(10, pendingAssignment.assignment_id, actorId),
        ).rejects.toMatchObject({
          code: ErrorCode.MR_CONSENT_NOT_VERIFIED,
          status: 409,
        });

        expect(
          transactionMock.club_role_assignments.updateMany,
        ).not.toHaveBeenCalled();
        expect(mockAuditLogs.recordEvent).not.toHaveBeenCalled();
      });

      it('blocks a self-registered 16-year-old (no dependent profile) with 409 and activates nothing (FP3-01)', async () => {
        transactionMock.users.findUnique.mockResolvedValue(
          gateTeenUser(userId, 16),
        );
        transactionMock.guardianships.findFirst.mockResolvedValue(null);

        await expect(
          service.approve(10, pendingAssignment.assignment_id, actorId),
        ).rejects.toMatchObject({
          code: ErrorCode.MR_CONSENT_NOT_VERIFIED,
          status: 409,
        });

        expect(
          transactionMock.club_role_assignments.updateMany,
        ).not.toHaveBeenCalled();
      });

      it('the CREATOR of a director-created minor cannot approve while the custody consent is pending: 409, nothing activated (FP3-62)', async () => {
        const creatorId = '30b0b873-b5fb-4aee-a4b7-4962f38f8c7a';
        transactionMock.users.findUnique.mockResolvedValue(
          gateDependentUser(userId),
        );
        // The custody row exists but is still pending: no verified row.
        transactionMock.guardianships.findFirst.mockResolvedValue(null);

        await expect(
          service.approve(10, pendingAssignment.assignment_id, creatorId),
        ).rejects.toMatchObject({
          code: ErrorCode.MR_CONSENT_NOT_VERIFIED,
          status: 409,
        });

        expect(
          transactionMock.club_role_assignments.updateMany,
        ).not.toHaveBeenCalled();
        expect(mockAuditLogs.recordEvent).not.toHaveBeenCalled();
      });

      it('approves the same teen once a verified row exists', async () => {
        transactionMock.users.findUnique.mockResolvedValue(
          gateTeenUser(userId, 16),
        );
        transactionMock.guardianships.findFirst.mockResolvedValue({
          guardianship_id: 'g-1',
        });

        await service.approve(10, pendingAssignment.assignment_id, actorId);

        expect(
          transactionMock.club_role_assignments.updateMany,
        ).toHaveBeenCalledTimes(1);
      });

      it('blocks a user without a birthday (fail closed) until an adult birthday is set', async () => {
        transactionMock.users.findUnique.mockResolvedValue({
          ...gateAdultUser(),
          birthday: null,
        });
        transactionMock.guardianships.findFirst.mockResolvedValue(null);

        await expect(
          service.approve(10, pendingAssignment.assignment_id, actorId),
        ).rejects.toMatchObject({ code: ErrorCode.USER_BIRTHDAY_REQUIRED });

        transactionMock.users.findUnique.mockResolvedValue(gateAdultUser());
        await service.approve(10, pendingAssignment.assignment_id, actorId);
        expect(
          transactionMock.club_role_assignments.updateMany,
        ).toHaveBeenCalledTimes(1);
      });

      it('only counts a real verified row: revoked and test rows are excluded by the query', async () => {
        transactionMock.users.findUnique.mockResolvedValue(
          gateDependentUser(userId),
        );
        transactionMock.guardianships.findFirst.mockResolvedValue(null);

        await expect(
          service.approve(10, pendingAssignment.assignment_id, actorId),
        ).rejects.toMatchObject({ code: ErrorCode.MR_CONSENT_NOT_VERIFIED });

        expect(transactionMock.guardianships.findFirst).toHaveBeenCalledWith({
          where: {
            dependent_user_id: userId,
            consent_status: 'verified',
            is_test_data: false,
          },
          select: { guardianship_id: true },
        });
      });

      it('approves a dependent once consent is verified', async () => {
        transactionMock.users.findUnique.mockResolvedValue(
          gateDependentUser(userId),
        );
        transactionMock.guardianships.findFirst.mockResolvedValue({
          guardianship_id: 'g-1',
        });

        await service.approve(10, pendingAssignment.assignment_id, actorId);

        expect(
          transactionMock.club_role_assignments.updateMany,
        ).toHaveBeenCalledTimes(1);
      });

      it('does not touch adults: no guardianship lookup at all', async () => {
        await service.approve(10, pendingAssignment.assignment_id, actorId);

        expect(transactionMock.guardianships.findFirst).not.toHaveBeenCalled();
        expect(
          transactionMock.club_role_assignments.updateMany,
        ).toHaveBeenCalledTimes(1);
      });

      it('never writes when the row is no longer pending: a row re-pended after the read is not activated ungated (S-N1)', async () => {
        transactionMock.club_role_assignments.findFirst.mockResolvedValue(null);
        transactionMock.club_role_assignments.findUnique.mockResolvedValue({
          ...pendingAssignment,
          status: 'active',
        });
        // Even if the WHERE would now match, the approve must not reach it.
        transactionMock.club_role_assignments.updateMany.mockResolvedValue({
          count: 1,
        });

        await expect(
          service.approve(10, pendingAssignment.assignment_id, actorId),
        ).rejects.toMatchObject({ code: ErrorCode.MR_ALREADY_PROCESSED });

        expect(
          transactionMock.club_role_assignments.updateMany,
        ).not.toHaveBeenCalled();
        expect(mockAuditLogs.recordEvent).not.toHaveBeenCalled();
      });

      it('answers not found when there is no row at all and still writes nothing', async () => {
        transactionMock.club_role_assignments.findFirst.mockResolvedValue(null);
        transactionMock.club_role_assignments.findUnique.mockResolvedValue(
          null,
        );

        await expect(
          service.approve(10, pendingAssignment.assignment_id, actorId),
        ).rejects.toMatchObject({ code: ErrorCode.MR_NOT_FOUND });

        expect(
          transactionMock.club_role_assignments.updateMany,
        ).not.toHaveBeenCalled();
      });

      it('checks consent inside the approving transaction, before activating', async () => {
        transactionMock.users.findUnique.mockResolvedValue(
          gateDependentUser(userId),
        );
        transactionMock.guardianships.findFirst.mockResolvedValue({
          guardianship_id: 'g-1',
        });

        await service.approve(10, pendingAssignment.assignment_id, actorId);

        expect(
          transactionMock.guardianships.findFirst.mock.invocationCallOrder[0],
        ).toBeLessThan(
          transactionMock.club_role_assignments.updateMany.mock
            .invocationCallOrder[0],
        );
        // S2: the per-dependent lock (verify/revoke take it too) comes first.
        expect(transactionMock.$executeRaw).toHaveBeenCalledTimes(1);
        expect(
          transactionMock.$executeRaw.mock.invocationCallOrder[0],
        ).toBeLessThan(
          transactionMock.guardianships.findFirst.mock.invocationCallOrder[0],
        );
        expect(mockPrismaService.$transaction).toHaveBeenCalledTimes(1);
      });
    });

    describe('declared age confirmation', () => {
      const adultRow = () => ({
        ...gateAdultUser(userId),
        birthday: new Date('1990-01-01T00:00:00.000Z'),
      });

      it('adult with an account and no flag: 409, nothing activated, nothing audited', async () => {
        transactionMock.users.findMany.mockResolvedValue([adultRow()]);

        await expect(
          service.approve(10, pendingAssignment.assignment_id, actorId),
        ).rejects.toMatchObject({
          code: ErrorCode.MR_DECLARED_AGE_CONFIRMATION_REQUIRED,
          status: 409,
        });
        await expect(
          service.approve(10, pendingAssignment.assignment_id, actorId, {
            declaredAgeConfirmed: false,
          }),
        ).rejects.toMatchObject({
          code: ErrorCode.MR_DECLARED_AGE_CONFIRMATION_REQUIRED,
        });
        expect(
          transactionMock.club_role_assignments.updateMany,
        ).not.toHaveBeenCalled();
        expect(mockRoleEligibility.assertAssignment).not.toHaveBeenCalled();
        expect(mockAuditLogs.recordEvent).not.toHaveBeenCalled();
      });

      it('adult with an account and the flag: approved and audited with the declared age', async () => {
        transactionMock.users.findMany.mockResolvedValue([adultRow()]);

        await service.approve(10, pendingAssignment.assignment_id, actorId, {
          declaredAgeConfirmed: true,
        });

        expect(
          transactionMock.club_role_assignments.updateMany,
        ).toHaveBeenCalled();
        expect(mockAuditLogs.recordEvent).toHaveBeenCalledTimes(1);
        expect(mockAuditLogs.recordEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'approved',
            changes: expect.objectContaining({
              to_status: 'active',
              declared_age: expect.any(Number),
              declared_age_confirmed: true,
            }),
          }),
        );
        const changes = mockAuditLogs.recordEvent.mock.calls[0][0].changes;
        expect(changes.declared_age).toBeGreaterThanOrEqual(18);
        expect(JSON.stringify(changes)).not.toContain('1990');
      });

      it('adult without a birthday on file is not asked (the consent gate fails closed on it)', async () => {
        transactionMock.users.findMany.mockResolvedValue([
          { ...adultRow(), birthday: null },
        ]);
        // gate: no birthday = minor needing consent, which is verified here
        transactionMock.users.findUnique.mockResolvedValue({
          ...adultRow(),
          birthday: null,
        });
        transactionMock.guardianships.findFirst.mockResolvedValue({
          guardianship_id: 'g',
        });

        await service.approve(10, pendingAssignment.assignment_id, actorId);
        expect(mockAuditLogs.recordEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            changes: expect.not.objectContaining({
              declared_age_confirmed: true,
            }),
          }),
        );
      });

      it('a dependent adult-aged without an account is not asked', async () => {
        transactionMock.users.findMany.mockResolvedValue([
          {
            ...adultRow(),
            dependent_profile: { user_id: userId },
            account: [],
          },
        ]);
        transactionMock.users.findUnique.mockResolvedValue({
          ...adultRow(),
          dependent_profile: { user_id: userId },
          account: [],
        });
        transactionMock.guardianships.findFirst.mockResolvedValue({
          guardianship_id: 'g',
        });

        await expect(
          service.approve(10, pendingAssignment.assignment_id, actorId),
        ).resolves.toBeDefined();
      });

      it('a teen (consent verified) is not asked', async () => {
        transactionMock.users.findMany.mockResolvedValue([
          gateTeenUser(userId, 16),
        ]);
        transactionMock.users.findUnique.mockResolvedValue(
          gateTeenUser(userId, 16),
        );
        transactionMock.guardianships.findFirst.mockResolvedValue({
          guardianship_id: 'g',
        });

        await expect(
          service.approve(10, pendingAssignment.assignment_id, actorId),
        ).resolves.toBeDefined();
      });

      it('the flag is ignored when not required', async () => {
        await service.approve(10, pendingAssignment.assignment_id, actorId, {
          declaredAgeConfirmed: true,
        });
        expect(mockAuditLogs.recordEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            changes: expect.not.objectContaining({
              declared_age_confirmed: true,
            }),
          }),
        );
      });
    });

    describe('reviewer audit (FP-20)', () => {
      it('records membership_request.approved with the reviewer as actor', async () => {
        await service.approve(10, pendingAssignment.assignment_id, actorId);

        expect(mockAuditLogs.recordEvent).toHaveBeenCalledTimes(1);
        expect(mockAuditLogs.recordEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            entity_type: 'membership_request',
            entity_id: pendingAssignment.assignment_id,
            action: 'approved',
            actor_user_id: actorId,
            actor_kind: 'user',
            target_user_id: userId,
            changes: expect.objectContaining({
              club_section_id: 10,
              to_status: 'active',
            }),
          }),
        );
      });

      it('records membership_request.rejected with the reviewer as actor', async () => {
        const reviewerId = '5b0d6bd6-1f5b-4ca4-a2a0-8f2d2a1d9e11';

        await service.reject(
          10,
          pendingAssignment.assignment_id,
          reviewerId,
          'No',
        );

        expect(mockAuditLogs.recordEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            entity_type: 'membership_request',
            action: 'rejected',
            actor_user_id: reviewerId,
            target_user_id: userId,
          }),
        );
      });

      it('does not audit a review that changed nothing', async () => {
        transactionMock.club_role_assignments.updateMany.mockResolvedValue({
          count: 0,
        });

        await expect(
          service.approve(10, pendingAssignment.assignment_id, actorId),
        ).rejects.toMatchObject({ code: ErrorCode.MR_ALREADY_PROCESSED });
        expect(mockAuditLogs.recordEvent).not.toHaveBeenCalled();
      });

      it('does not let a failing audit insert undo the review', async () => {
        mockAuditLogs.recordEvent.mockRejectedValueOnce(
          new Error('audit down'),
        );

        // recordEvent is fire-and-forget; the review still succeeds.
        await expect(
          service.approve(10, pendingAssignment.assignment_id, actorId),
        ).resolves.toBeDefined();
      });
    });
  });

  describe('cancelPendingForUser', () => {
    it('reopening the post-registration moves the principal epoch after the commit (unknown-age restriction)', async () => {
      await service.cancelPendingForUser(userId, actorId);

      expect(mockActingForCache.bump).toHaveBeenCalledWith(userId);
      expect(
        mockActingForCache.bump.mock.invocationCallOrder[0],
      ).toBeGreaterThan(
        Math.max(...transactionMock.users_pr.update.mock.invocationCallOrder),
      );
    });

    it('should cancel the only pending request and reset post-registration club selection', async () => {
      const result = await service.cancelPendingForUser(userId, actorId);

      expect(
        transactionMock.club_role_assignments.findFirst,
      ).toHaveBeenCalledWith({
        where: {
          user_id: userId,
          status: 'pending',
          active: true,
        },
        orderBy: { created_at: 'desc' },
      });
      expect(
        transactionMock.club_role_assignments.updateMany,
      ).toHaveBeenCalledWith({
        where: {
          assignment_id: pendingAssignment.assignment_id,
          user_id: userId,
          status: 'pending',
          active: true,
        },
        data: {
          status: 'cancelled',
          active: false,
          expires_at: null,
          end_date: expect.any(Date),
          modified_at: expect.any(Date),
        },
      });
      expect(transactionMock.users_pr.update).toHaveBeenCalledWith({
        where: { user_id: userId },
        data: {
          club_selection_complete: false,
          complete: false,
          date_completed: null,
          active_club_assignment_id: null,
        },
      });
      expect(
        mockAuthorizationContext.invalidateUserAuthorizationCache,
      ).toHaveBeenCalledWith(userId);
      expect(mockNotificationsService.sendSilentToSection).toHaveBeenCalledWith(
        expect.objectContaining({
          sectionId: pendingAssignment.club_section_id,
          resource: 'members',
          action: 'DELETED',
          entityId: pendingAssignment.assignment_id,
          actorId,
        }),
      );
      expect(result).toMatchObject({
        assignment_id: pendingAssignment.assignment_id,
        status: 'cancelled',
        active: false,
      });
    });

    it('S2.17 without preserveCompletion (club user) the registration reopens: complete goes back to false', async () => {
      await service.cancelPendingForUser(userId, actorId, {
        preserveCompletion: false,
      });

      expect(transactionMock.users_pr.update).toHaveBeenCalledWith({
        where: { user_id: userId },
        data: {
          club_selection_complete: false,
          complete: false,
          date_completed: null,
          active_club_assignment_id: null,
        },
      });
    });

    it('S2.16 preserveCompletion (club_exempt user) resets only club selection and the active assignment, never complete', async () => {
      await service.cancelPendingForUser(userId, actorId, {
        preserveCompletion: true,
      });

      expect(transactionMock.users_pr.update).toHaveBeenCalledTimes(1);
      expect(transactionMock.users_pr.update).toHaveBeenCalledWith({
        where: { user_id: userId },
        data: {
          club_selection_complete: false,
          active_club_assignment_id: null,
        },
      });
      const [{ data }] = transactionMock.users_pr.update.mock.calls[0] as [
        { data: Record<string, unknown> },
      ];
      expect(data).not.toHaveProperty('complete');
      expect(data).not.toHaveProperty('date_completed');
      expect(mockActingForCache.bump).toHaveBeenCalledWith(userId);
    });

    it('should fail without resetting post-registration when there is no pending request', async () => {
      transactionMock.club_role_assignments.findFirst.mockResolvedValue(null);

      await expect(
        service.cancelPendingForUser(userId, actorId),
      ).rejects.toMatchObject({ code: ErrorCode.MR_NOT_FOUND });

      expect(
        transactionMock.club_role_assignments.updateMany,
      ).not.toHaveBeenCalled();
      expect(transactionMock.users_pr.update).not.toHaveBeenCalled();
    });
  });

  describe('club selection after a rejection or expiry (R5-04)', () => {
    beforeEach(() => {
      mockPrismaService.club_role_assignments.findUnique.mockResolvedValue(
        pendingAssignment,
      );
      mockOnboardingMode.resolveModeWithoutPending.mockResolvedValue('club');
    });

    it('reopens club selection when the rejected request was the only one', async () => {
      transactionMock.club_role_assignments.count.mockResolvedValue(0);

      await service.reject(10, pendingAssignment.assignment_id, actorId, 'x');

      expect(transactionMock.club_role_assignments.count).toHaveBeenCalledWith({
        where: {
          user_id: userId,
          active: true,
          status: { in: ['active', 'pending'] },
        },
      });
      expect(transactionMock.users_pr.updateMany).toHaveBeenCalledWith({
        where: { user_id: userId },
        data: {
          club_selection_complete: false,
          complete: false,
          date_completed: null,
          active_club_assignment_id: null,
        },
      });
      expect(mockActingForCache.bump).toHaveBeenCalledWith(userId);
    });

    it('keeps the registration when the person still has a live assignment', async () => {
      transactionMock.club_role_assignments.count.mockResolvedValue(1);

      await service.reject(10, pendingAssignment.assignment_id, actorId);

      expect(transactionMock.users_pr.updateMany).not.toHaveBeenCalled();
      expect(mockActingForCache.bump).not.toHaveBeenCalled();
    });

    it('keeps `complete` for a club_exempt registration', async () => {
      transactionMock.club_role_assignments.count.mockResolvedValue(0);
      mockOnboardingMode.resolveModeWithoutPending.mockResolvedValue(
        'club_exempt',
      );

      await service.reject(10, pendingAssignment.assignment_id, actorId);

      expect(transactionMock.users_pr.updateMany).toHaveBeenCalledWith({
        where: { user_id: userId },
        data: {
          club_selection_complete: false,
          active_club_assignment_id: null,
        },
      });
    });

    it('never fails the rejection when reopening fails', async () => {
      transactionMock.club_role_assignments.count.mockRejectedValue(
        new Error('db down'),
      );

      await expect(
        service.reject(10, pendingAssignment.assignment_id, actorId),
      ).resolves.toMatchObject({
        assignment_id: pendingAssignment.assignment_id,
      });
    });

    it('reopens club selection for a person whose only request expired', async () => {
      transactionMock.club_role_assignments.findMany.mockResolvedValue([
        {
          assignment_id: 'a1',
          user_id: userId,
          created_at: new Date(Date.now() - 9 * 24 * 60 * 60 * 1000),
        },
      ]);
      transactionMock.club_role_assignments.updateManyAndReturn.mockResolvedValue(
        [{ user_id: userId }],
      );
      transactionMock.club_role_assignments.count.mockResolvedValue(0);

      await expect(service.expireStaleRequests()).resolves.toBe(1);

      expect(transactionMock.users_pr.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { user_id: userId } }),
      );
    });
  });

  describe('expireStaleRequests', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const daysAgo = (days: number) => new Date(Date.now() - days * DAY);
    const dependentId = '0d5f0be9-2b45-47b2-9cdf-4d2407a3fa99';
    const otherAdultId = '7c1b5b44-0f3e-4f4a-9a77-4a9c1b1f0c11';

    /** Wires the candidate rows and the dependents' consent for one cron run. */
    const arrange = (opts: {
      candidates: Array<{
        assignment_id: string;
        user_id: string;
        created_at: Date;
      }>;
      dependents?: string[];
      verified?: Array<{ dependent_user_id: string; verified_at: Date }>;
    }) => {
      transactionMock.club_role_assignments.findMany.mockResolvedValue(
        opts.candidates,
      );
      transactionMock.users.findMany.mockResolvedValue(
        gateDependentRows(opts.dependents ?? []),
      );
      transactionMock.guardianships.findMany.mockResolvedValue(
        opts.verified ?? [],
      );
      transactionMock.club_role_assignments.updateManyAndReturn.mockImplementation(
        ({ where }: { where: { assignment_id: { in: string[] } } }) =>
          Promise.resolve(
            opts.candidates
              .filter((c) => where.assignment_id.in.includes(c.assignment_id))
              .map((c) => ({ user_id: c.user_id })),
          ),
      );
    };

    const expiredIds = (): string[] => {
      const calls =
        transactionMock.club_role_assignments.updateManyAndReturn.mock.calls;
      if (calls.length === 0) return [];
      return (calls[0][0] as { where: { assignment_id: { in: string[] } } })
        .where.assignment_id.in;
    };

    it('versions exactly the unique user IDs returned by the bulk write', async () => {
      arrange({
        candidates: [
          { assignment_id: 'a1', user_id: userId, created_at: daysAgo(9) },
          {
            assignment_id: 'a2',
            user_id: dependentId,
            created_at: daysAgo(40),
          },
          { assignment_id: 'a3', user_id: userId, created_at: daysAgo(12) },
        ],
        dependents: [dependentId],
      });

      await expect(service.expireStaleRequests()).resolves.toBe(3);

      const expectedUserIds = [userId, dependentId];
      expect(
        mockAuthorizationContext.invalidateUserAuthorizationCache,
      ).toHaveBeenCalledTimes(2);
      expect(
        mockAuthorizationContext.invalidateUserAuthorizationCache.mock.calls.map(
          ([affectedUserId]) => affectedUserId,
        ),
      ).toEqual(expectedUserIds);
      expect(
        transactionMock.club_role_assignments.updateManyAndReturn,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            assignment_id: { in: ['a1', 'a2', 'a3'] },
            status: 'pending',
            active: true,
          },
          select: { user_id: true },
        }),
      );
    });

    it('does not bump or clean up when nothing is stale', async () => {
      arrange({ candidates: [] });

      await expect(service.expireStaleRequests()).resolves.toBe(0);

      expect(
        transactionMock.club_role_assignments.updateManyAndReturn,
      ).not.toHaveBeenCalled();
      expect(
        mockAuthorizationContext.invalidateUserAuthorizationCache,
      ).not.toHaveBeenCalled();
    });

    it('queries only pending requests older than the 8-day base cutoff by default', async () => {
      arrange({ candidates: [] });

      await service.expireStaleRequests();

      const where = (
        transactionMock.club_role_assignments.findMany.mock.calls[0][0] as {
          where: { status: string; active: boolean; created_at: { lt: Date } };
        }
      ).where;
      expect(where).toMatchObject({ status: 'pending', active: true });
      const ageDays = (Date.now() - where.created_at.lt.getTime()) / DAY;
      expect(ageDays).toBeGreaterThan(7.99);
      expect(ageDays).toBeLessThan(8.01);
    });

    it('honors system_config for the base timeout', async () => {
      mockPrismaService.system_config.findUnique.mockResolvedValue({
        config_value: '5',
      });
      arrange({
        candidates: [
          { assignment_id: 'a1', user_id: userId, created_at: daysAgo(6) },
        ],
      });

      await service.expireStaleRequests();

      expect(expiredIds()).toEqual(['a1']);
    });

    describe('dependents with pending consent (FP-40, A1/A11)', () => {
      it('keeps a 9-day-old pending-consent request (30-day window)', async () => {
        arrange({
          candidates: [
            {
              assignment_id: 'dep-9d',
              user_id: dependentId,
              created_at: daysAgo(9),
            },
          ],
          dependents: [dependentId],
        });

        await expect(service.expireStaleRequests()).resolves.toBe(0);
        expect(expiredIds()).toEqual([]);
      });

      it('expires a 31-day-old pending-consent request', async () => {
        arrange({
          candidates: [
            {
              assignment_id: 'dep-31d',
              user_id: dependentId,
              created_at: daysAgo(31),
            },
          ],
          dependents: [dependentId],
        });

        await expect(service.expireStaleRequests()).resolves.toBe(1);
        expect(expiredIds()).toEqual(['dep-31d']);
      });

      it('expires a 9-day-old request of a NON-dependent (8-day rule)', async () => {
        arrange({
          candidates: [
            {
              assignment_id: 'adult-9d',
              user_id: otherAdultId,
              created_at: daysAgo(9),
            },
          ],
        });

        await expect(service.expireStaleRequests()).resolves.toBe(1);
        expect(expiredIds()).toEqual(['adult-9d']);
      });

      it('mixed batch: only the adult and the 31-day dependent expire', async () => {
        arrange({
          candidates: [
            {
              assignment_id: 'adult-9d',
              user_id: otherAdultId,
              created_at: daysAgo(9),
            },
            {
              assignment_id: 'dep-9d',
              user_id: dependentId,
              created_at: daysAgo(9),
            },
            {
              assignment_id: 'dep-31d',
              user_id: '3a8f7c42-1d2a-4c55-8f0e-6d6b2a4f9d10',
              created_at: daysAgo(31),
            },
          ],
          dependents: [dependentId, '3a8f7c42-1d2a-4c55-8f0e-6d6b2a4f9d10'],
        });

        await expect(service.expireStaleRequests()).resolves.toBe(2);
        expect(expiredIds()).toEqual(['adult-9d', 'dep-31d']);
      });
    });

    describe('dependents with verified consent (clock restarts, A11)', () => {
      it('keeps an old request verified 3 days ago (8 days counted from verification)', async () => {
        arrange({
          candidates: [
            {
              assignment_id: 'dep-old',
              user_id: dependentId,
              created_at: daysAgo(20),
            },
          ],
          dependents: [dependentId],
          verified: [
            { dependent_user_id: dependentId, verified_at: daysAgo(3) },
          ],
        });

        await expect(service.expireStaleRequests()).resolves.toBe(0);
        expect(expiredIds()).toEqual([]);
      });

      it('expires a verified request once 8 days passed since verification', async () => {
        arrange({
          candidates: [
            {
              assignment_id: 'dep-old',
              user_id: dependentId,
              created_at: daysAgo(40),
            },
          ],
          dependents: [dependentId],
          verified: [
            { dependent_user_id: dependentId, verified_at: daysAgo(9) },
          ],
        });

        await expect(service.expireStaleRequests()).resolves.toBe(1);
        expect(expiredIds()).toEqual(['dep-old']);
      });

      it('uses the latest verification when several guardians verified', async () => {
        arrange({
          candidates: [
            {
              assignment_id: 'dep-old',
              user_id: dependentId,
              created_at: daysAgo(40),
            },
          ],
          dependents: [dependentId],
          verified: [
            { dependent_user_id: dependentId, verified_at: daysAgo(20) },
            { dependent_user_id: dependentId, verified_at: daysAgo(2) },
          ],
        });

        await expect(service.expireStaleRequests()).resolves.toBe(0);
      });

      it('queries only real verified rows (no test data)', async () => {
        arrange({
          candidates: [
            {
              assignment_id: 'd',
              user_id: dependentId,
              created_at: daysAgo(9),
            },
          ],
          dependents: [dependentId],
        });

        await service.expireStaleRequests();

        expect(transactionMock.guardianships.findMany).toHaveBeenCalledWith({
          where: {
            dependent_user_id: { in: [dependentId] },
            consent_status: 'verified',
            is_test_data: false,
          },
          select: { dependent_user_id: true, verified_at: true },
        });
      });
    });
  });

  /**
   * P3-A18 (ruling 6): a director-created minor whose request expired has no
   * membership, no family and no reason to stay: freeze it on the Phase 2
   * schedule (purge_after = frozen_at + 90 days) so the purge cron removes it.
   */
  describe('expireStaleRequests: custodial minors (P3-A18)', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const daysAgo = (days: number) => new Date(Date.now() - days * DAY);
    const MINOR = '0d5f0be9-2b45-47b2-9cdf-4d2407a3fa99';
    const OTHER_MINOR = '1e6a1cf0-3c56-48c3-8de0-5e3518b4ab00';
    const ADULT = '7c1b5b44-0f3e-4f4a-9a77-4a9c1b1f0c11';

    type Holder = { dependent_user_id: string; is_custodian: boolean };

    /**
     * One cron run: `expired` are the pending requests past their window,
     * `profiles` the dependent profiles among them, `holders` the live
     * guardianship rows and `liveAssignments` the users that still have a
     * pending/active membership AFTER the expiry write.
     */
    const arrange = (opts: {
      candidates: Array<{
        assignment_id: string;
        user_id: string;
        created_at: Date;
      }>;
      profiles?: string[];
      holders?: Holder[];
      liveAssignments?: string[];
    }) => {
      transactionMock.club_role_assignments.findMany.mockImplementation(
        ({ where }: any) =>
          where.created_at
            ? Promise.resolve(opts.candidates)
            : Promise.resolve(
                (opts.liveAssignments ?? []).map((user_id) => ({ user_id })),
              ),
      );
      transactionMock.users.findMany.mockResolvedValue(
        gateDependentRows(opts.profiles ?? []),
      );
      transactionMock.dependent_profiles.findMany.mockImplementation(
        ({ where }: any) =>
          Promise.resolve(
            (opts.profiles ?? [])
              .filter((id) => where.user_id.in.includes(id))
              .map((user_id) => ({ user_id })),
          ),
      );
      transactionMock.guardianships.findMany.mockImplementation(
        ({ where }: any) =>
          where.consent_status === 'verified'
            ? Promise.resolve([])
            : Promise.resolve(
                (opts.holders ?? []).filter((row) =>
                  where.dependent_user_id.in.includes(row.dependent_user_id),
                ),
              ),
      );
      transactionMock.club_role_assignments.updateManyAndReturn.mockImplementation(
        ({ where }: any) =>
          Promise.resolve(
            opts.candidates
              .filter((c) => where.assignment_id.in.includes(c.assignment_id))
              .map((c) => ({ user_id: c.user_id })),
          ),
      );
    };

    const custody = (id: string): Holder => ({
      dependent_user_id: id,
      is_custodian: true,
    });
    const guardian = (id: string): Holder => ({
      dependent_user_id: id,
      is_custodian: false,
    });
    const expired31 = (id: string, user: string) => ({
      assignment_id: id,
      user_id: user,
      created_at: daysAgo(31),
    });

    it('freezes the minor on the Phase 2 schedule, revokes devices and bumps the epoch after the commit', async () => {
      arrange({
        candidates: [expired31('a1', MINOR)],
        profiles: [MINOR],
        holders: [custody(MINOR)],
      });
      const before = Date.now();

      await expect(service.expireStaleRequests()).resolves.toBe(1);

      expect(
        transactionMock.dependent_profiles.updateMany,
      ).toHaveBeenCalledTimes(1);
      const call = transactionMock.dependent_profiles.updateMany.mock
        .calls[0][0] as {
        where: Record<string, unknown>;
        data: { frozen_at: Date; purge_after: Date };
      };
      expect(call.where).toEqual({
        user_id: MINOR,
        frozen_at: null,
        purged_at: null,
      });
      expect(call.data.frozen_at.getTime()).toBeGreaterThanOrEqual(before);
      // purge_after = frozen_at + 90 days, exactly (the frozen CHECK ties them).
      expect(
        call.data.purge_after.getTime() - call.data.frozen_at.getTime(),
      ).toBe(90 * DAY);
      expect(mockDeviceRevoker.revokeAllForDependent).toHaveBeenCalledWith(
        transactionMock,
        MINOR,
        'dependent_frozen',
      );
      expect(mockActingForCache.bump).toHaveBeenCalledWith(MINOR);
      // The bump is AFTER the transaction (it cannot be undone).
      expect(
        mockActingForCache.bump.mock.invocationCallOrder[0],
      ).toBeGreaterThan(
        mockDeviceRevoker.revokeAllForDependent.mock.invocationCallOrder[0],
      );
    });

    it('a custody-only person that HOLDS an account (a teen) is paused as pending_guardian with NO purge date', async () => {
      arrange({
        candidates: [expired31('a1', MINOR)],
        profiles: [MINOR],
        holders: [custody(MINOR)],
      });
      transactionMock.account.findMany.mockResolvedValue([{ userId: MINOR }]);
      const before = Date.now();

      await expect(service.expireStaleRequests()).resolves.toBe(1);

      const call = transactionMock.dependent_profiles.updateMany.mock
        .calls[0][0] as {
        data: {
          frozen_at: Date;
          frozen_reason: string;
          purge_after: Date | null;
        };
      };
      expect(call.data.frozen_at.getTime()).toBeGreaterThanOrEqual(before);
      expect(call.data.frozen_reason).toBe('pending_guardian');
      expect(call.data.purge_after).toBeNull();
    });

    it('takes the dependent locks BEFORE the bulk write (approve locks then writes: the opposite order would deadlock)', async () => {
      arrange({
        candidates: [expired31('a1', MINOR), expired31('a2', OTHER_MINOR)],
        profiles: [OTHER_MINOR, MINOR],
        holders: [custody(MINOR), custody(OTHER_MINOR)],
      });

      await service.expireStaleRequests();

      const locks = transactionMock.$executeRaw.mock.invocationCallOrder;
      const write =
        transactionMock.club_role_assignments.updateManyAndReturn.mock
          .invocationCallOrder[0];
      expect(locks).toHaveLength(2);
      expect(Math.max(...locks)).toBeLessThan(write);
      // Ascending id order, whatever the cron read order was.
      const lockedIds = transactionMock.$executeRaw.mock.calls.map(
        (callArgs: unknown[]) => JSON.stringify(callArgs),
      );
      expect(lockedIds[0]).toContain(MINOR);
      expect(lockedIds[1]).toContain(OTHER_MINOR);
    });

    it('leaves a minor with a (non-custodian) guardian untouched', async () => {
      arrange({
        candidates: [expired31('a1', MINOR)],
        profiles: [MINOR],
        holders: [guardian(MINOR)],
      });

      await expect(service.expireStaleRequests()).resolves.toBe(1);

      expect(
        transactionMock.dependent_profiles.updateMany,
      ).not.toHaveBeenCalled();
      expect(mockDeviceRevoker.revokeAllForDependent).not.toHaveBeenCalled();
      expect(mockActingForCache.bump).not.toHaveBeenCalled();
    });

    it('a custody row ALONGSIDE a guardian (claim in flight) is not custodial-only: untouched', async () => {
      arrange({
        candidates: [expired31('a1', MINOR)],
        profiles: [MINOR],
        holders: [custody(MINOR), guardian(MINOR)],
      });

      await service.expireStaleRequests();

      expect(
        transactionMock.dependent_profiles.updateMany,
      ).not.toHaveBeenCalled();
    });

    it('a profile with NO guardianship row at all is not frozen here (nothing proves it is custodial)', async () => {
      arrange({
        candidates: [expired31('a1', MINOR)],
        profiles: [MINOR],
        holders: [],
      });

      await service.expireStaleRequests();

      expect(
        transactionMock.dependent_profiles.updateMany,
      ).not.toHaveBeenCalled();
    });

    it('a minor that still has another live membership request or membership is not frozen', async () => {
      arrange({
        candidates: [expired31('a1', MINOR)],
        profiles: [MINOR],
        holders: [custody(MINOR)],
        liveAssignments: [MINOR],
      });

      await service.expireStaleRequests();

      expect(
        transactionMock.dependent_profiles.updateMany,
      ).not.toHaveBeenCalled();
      expect(mockActingForCache.bump).not.toHaveBeenCalled();
    });

    it('an adult request that expires is unchanged: no freeze, no locks, no extra bump', async () => {
      arrange({
        candidates: [
          { assignment_id: 'adult', user_id: ADULT, created_at: daysAgo(9) },
        ],
      });

      await expect(service.expireStaleRequests()).resolves.toBe(1);

      expect(
        transactionMock.dependent_profiles.updateMany,
      ).not.toHaveBeenCalled();
      expect(transactionMock.$executeRaw).not.toHaveBeenCalled();
      expect(mockDeviceRevoker.revokeAllForDependent).not.toHaveBeenCalled();
      expect(mockActingForCache.bump).not.toHaveBeenCalled();
    });

    it('a still-valid request (pending consent is kept 30 days) freezes nothing', async () => {
      arrange({
        candidates: [
          { assignment_id: 'young', user_id: MINOR, created_at: daysAgo(9) },
        ],
        profiles: [MINOR],
        holders: [custody(MINOR)],
      });

      await expect(service.expireStaleRequests()).resolves.toBe(0);

      expect(
        transactionMock.dependent_profiles.updateMany,
      ).not.toHaveBeenCalled();
    });

    it('only selects profiles that are not already frozen or purged', async () => {
      arrange({
        candidates: [expired31('a1', MINOR)],
        profiles: [MINOR],
        holders: [custody(MINOR)],
      });

      await service.expireStaleRequests();

      expect(transactionMock.dependent_profiles.findMany).toHaveBeenCalledWith({
        where: { user_id: { in: [MINOR] }, frozen_at: null, purged_at: null },
        select: { user_id: true },
      });
    });

    it('a failing freeze rolls the whole run back: no epoch bump, no cache invalidation', async () => {
      arrange({
        candidates: [expired31('a1', MINOR)],
        profiles: [MINOR],
        holders: [custody(MINOR)],
      });
      transactionMock.dependent_profiles.updateMany.mockRejectedValueOnce(
        new Error('freeze failed'),
      );

      await expect(service.expireStaleRequests()).rejects.toThrow(
        'freeze failed',
      );

      expect(mockActingForCache.bump).not.toHaveBeenCalled();
      expect(
        mockAuthorizationContext.invalidateUserAuthorizationCache,
      ).not.toHaveBeenCalled();
    });
  });

  describe('notifyNewRequestCreated', () => {
    it('should notify the section director, deputy director, secretary and secretary-treasurer', async () => {
      await service.notifyNewRequestCreated({
        userId,
        clubSectionId: 10,
        assignmentId: pendingAssignment.assignment_id,
      });

      expect(mockNotificationsService.sendToSectionRole).toHaveBeenCalledWith(
        10,
        ['director', 'deputy-director', 'secretary', 'secretary-treasurer'],
        'Nueva persona esperando aprobación',
        'Hay una solicitud de membresía lista para revisar en tu sección.',
        {
          type: 'membership_request_created',
          userId,
          assignmentId: pendingAssignment.assignment_id,
          clubSectionId: '10',
        },
        'membership_requests:new_request',
      );
    });

    it('uses the "Menor · consentimiento pendiente" copy for a dependent whose consent is pending', async () => {
      mockPrismaService.users.findMany.mockResolvedValue(
        gateDependentRows([userId]),
      );
      mockPrismaService.guardianships.findMany.mockResolvedValue([]);

      await service.notifyNewRequestCreated({
        userId,
        clubSectionId: 10,
        assignmentId: pendingAssignment.assignment_id,
      });

      const call = mockNotificationsService.sendToSectionRole.mock.calls[0];
      expect(call[2]).toBe('Menor · consentimiento pendiente');
      expect(call[3]).toContain('ficha de consentimiento firmada');
      expect(call[5]).toBe('membership_requests:new_request');
    });

    it('keeps the normal copy for a dependent whose consent is already verified', async () => {
      mockPrismaService.users.findMany.mockResolvedValue(
        gateDependentRows([userId]),
      );
      mockPrismaService.guardianships.findMany.mockResolvedValue([
        { dependent_user_id: userId, verified_at: new Date() },
      ]);

      await service.notifyNewRequestCreated({
        userId,
        clubSectionId: 10,
        assignmentId: pendingAssignment.assignment_id,
      });

      expect(mockNotificationsService.sendToSectionRole.mock.calls[0][2]).toBe(
        'Nueva persona esperando aprobación',
      );
    });

    it('still notifies with the normal copy when the consent lookup fails', async () => {
      mockPrismaService.users.findMany.mockRejectedValue(new Error('db down'));

      await service.notifyNewRequestCreated({
        userId,
        clubSectionId: 10,
        assignmentId: pendingAssignment.assignment_id,
      });

      expect(mockNotificationsService.sendToSectionRole).toHaveBeenCalledTimes(
        1,
      );
      expect(mockNotificationsService.sendToSectionRole.mock.calls[0][2]).toBe(
        'Nueva persona esperando aprobación',
      );
    });
  });

  describe('listPending consent block (FP-72)', () => {
    const dependentA = 'aaaaaaaa-0000-4000-8000-00000000000a';
    const dependentB = 'bbbbbbbb-0000-4000-8000-00000000000b';
    const VIEWER = 'dddddddd-0000-4000-8000-00000000000d';
    const request = (user_id: string, email: string | null) => ({
      assignment_id: `as-${user_id}`,
      user_id,
      club_section_id: 10,
      status: 'pending',
      created_at: new Date('2026-10-01T12:00:00.000Z'),
      users: { user_id, name: 'N', email },
      roles: { role_id: 'r', role_name: 'member' },
    });

    it('adds declared_age and age_confirmation_required (never the birthday)', async () => {
      const adult = 'a1111111-0000-4000-8000-0000000000a1';
      const teen = 'a2222222-0000-4000-8000-0000000000a2';
      const noBirthday = 'a3333333-0000-4000-8000-0000000000a3';
      const adultBirthday = new Date('1990-01-01T00:00:00.000Z');
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        request(adult, 'a@x.org'),
        request(dependentA, null),
        request(teen, 't@x.org'),
        request(noBirthday, 'n@x.org'),
      ]);
      mockPrismaService.users.findMany.mockResolvedValue([
        { ...gateAdultUser(adult), birthday: adultBirthday },
        ...gateDependentRows([dependentA]),
        gateTeenUser(teen, 16),
        { ...gateAdultUser(noBirthday), birthday: null },
      ]);

      const result = await service.listPending(10, VIEWER);
      const by = (id: string) => result.find((item) => item.user_id === id)!;

      expect(by(adult).declared_age).toBeGreaterThanOrEqual(35);
      expect(by(adult).age_confirmation_required).toBe(true);
      expect(by(dependentA).declared_age).toBe(9);
      expect(by(dependentA).age_confirmation_required).toBe(false);
      expect(by(teen).declared_age).toBe(16);
      expect(by(teen).age_confirmation_required).toBe(false);
      expect(by(noBirthday).declared_age).toBeNull();
      expect(by(noBirthday).age_confirmation_required).toBe(false);
      expect(JSON.stringify(result)).not.toContain('1990-01-01');
    });

    it('adds null to adults and a block to dependents, with constant consent queries', async () => {
      const adults = ['a1', 'a2', 'a3'];
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        request(adults[0], 'a1@x.org'),
        request(dependentA, null),
        request(adults[1], 'a2@x.org'),
        request(dependentB, null),
        request(adults[2], 'a3@x.org'),
      ]);
      mockPrismaService.users.findMany.mockResolvedValue(
        gateDependentRows([dependentA, dependentB]),
      );
      const pageRows = [
        {
          guardianship_id: 'g-a',
          dependent_user_id: dependentA,
          is_primary: true,
          is_custodian: false,
          consent_status: 'pending',
          external_name: null,
          relationship_type: { name: 'Madre' },
          guardian: { name: 'María', paternal_last_name: 'Pérez' },
          custodian_club: null,
          consent_evidences: [
            { evidence_id: 'e-1', uploaded_by_user_id: 'uploader' },
          ],
          dependent: { dependent_profile: { created_by_user_id: null } },
        },
        {
          guardianship_id: 'g-b',
          dependent_user_id: dependentB,
          is_primary: true,
          is_custodian: false,
          consent_status: 'verified',
          external_name: null,
          relationship_type: { name: 'Padre' },
          guardian: { name: 'Luis', paternal_last_name: 'Gómez' },
          custodian_club: null,
          consent_evidences: [],
          dependent: { dependent_profile: { created_by_user_id: null } },
        },
      ];
      mockPrismaService.guardianships.findMany.mockImplementation(
        async ({ where }: any) =>
          where.is_test_data === false ? pageRows : [],
      );

      const result = await service.listPending(10, VIEWER);

      expect(result.map((item) => item.consent === null)).toEqual([
        true,
        false,
        true,
        false,
        true,
      ]);
      expect(result[1].consent).toMatchObject({
        required: true,
        dependent: true,
        guardianship_id: 'g-a',
        status: 'pending',
        evidence_uploaded: true,
        guardians: [
          {
            display_name: 'María Pérez',
            relationship_type_name: 'Madre',
            is_primary: true,
          },
        ],
        // a form is waiting and the viewer is neither guardian nor custodian
        viewer_can_verify: true,
        viewer_verify_block: null,
      });
      expect(result[3].consent).toMatchObject({
        guardianship_id: 'g-b',
        status: 'verified',
        evidence_uploaded: false,
        viewer_can_verify: false,
        viewer_verify_block: null,
      });
      // Constant: the reads are batched for the whole page (consent blocks +
      // verification dates + declared age), never one per request.
      expect(mockPrismaService.users.findMany).toHaveBeenCalledTimes(3);
      // + the viewer's own guardianships (one read for the whole page).
      expect(mockPrismaService.guardianships.findMany).toHaveBeenCalledTimes(3);
    });

    it('evaluates the consent block for the viewer who asked (the caller id reaches the verdict)', async () => {
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        request(dependentA, null),
      ]);
      mockPrismaService.users.findMany.mockResolvedValue(
        gateDependentRows([dependentA]),
      );
      mockPrismaService.guardianships.findMany.mockImplementation(
        async ({ where }: any) => {
          if (where.is_test_data === false) {
            return [
              {
                guardianship_id: 'g-a',
                dependent_user_id: dependentA,
                is_primary: true,
                is_custodian: false,
                consent_status: 'pending',
                external_name: null,
                relationship_type: null,
                guardian: { name: 'María', paternal_last_name: 'Pérez' },
                custodian_club: null,
                consent_evidences: [
                  { evidence_id: 'e-1', uploaded_by_user_id: 'u' },
                ],
                dependent: { dependent_profile: { created_by_user_id: null } },
              },
            ];
          }
          // the viewer's own guardianship of the child
          return where.guardian_user_id === VIEWER
            ? [{ dependent_user_id: dependentA }]
            : [];
        },
      );

      const [item] = await service.listPending(10, VIEWER);

      expect(item.consent).toMatchObject({
        viewer_can_verify: false,
        viewer_verify_block: 'self_guardian',
      });
    });

    describe('effective_expires_at (same rule as the cron)', () => {
      const created = new Date('2026-10-01T12:00:00.000Z');
      const iso = (date: Date) => date.toISOString();
      const plusDays = (from: Date, days: number) =>
        new Date(from.getTime() + days * 24 * 60 * 60 * 1000);

      const listOne = async (
        userId: string,
        opts: { dependent: boolean; verifiedAt?: Date },
      ) => {
        mockPrismaService.system_config.findUnique.mockResolvedValue({
          config_value: '8',
        });
        mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
          {
            ...request(userId, opts.dependent ? null : 'x@x.org'),
            created_at: created,
          },
        ]);
        mockPrismaService.users.findMany.mockResolvedValue(
          opts.dependent ? gateDependentRows([userId]) : [],
        );
        mockPrismaService.guardianships.findMany.mockImplementation(
          async (args: any) =>
            args?.where?.consent_status === 'verified' && opts.verifiedAt
              ? [{ dependent_user_id: userId, verified_at: opts.verifiedAt }]
              : [],
        );
        const [item] = await service.listPending(10, VIEWER);
        return item;
      };

      it('an adult gets created_at + the base timeout', async () => {
        const item = await listOne('a1', { dependent: false });
        expect(item.effective_expires_at).toBe(iso(plusDays(created, 8)));
      });

      it('a minor with consent pending gets created_at + max(base, 30) days', async () => {
        const item = await listOne(dependentA, { dependent: true });
        expect(item.effective_expires_at).toBe(iso(plusDays(created, 30)));
      });

      it('a minor with consent verified later restarts the base timeout at verification', async () => {
        const verifiedAt = plusDays(created, 20);
        const item = await listOne(dependentA, {
          dependent: true,
          verifiedAt,
        });
        expect(item.effective_expires_at).toBe(iso(plusDays(verifiedAt, 8)));
      });

      it('a minor verified BEFORE the request counts from created_at', async () => {
        const item = await listOne(dependentA, {
          dependent: true,
          verifiedAt: plusDays(created, -5),
        });
        expect(item.effective_expires_at).toBe(iso(plusDays(created, 8)));
      });

      it('keeps the stored expires_at untouched', async () => {
        mockPrismaService.system_config.findUnique.mockResolvedValue(null);
        const stored = plusDays(created, 8);
        mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
          { ...request('a1', 'x@x.org'), expires_at: stored },
        ]);
        const [item] = await service.listPending(10, VIEWER);
        expect(item.expires_at).toBe(stored);
      });
    });

    it('keeps a null email as null in the item (no 500)', async () => {
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        request(dependentA, null),
      ]);

      const [item] = await service.listPending(10, VIEWER);

      expect(item.users.email).toBeNull();
    });

    describe('verify-only viewers (consent:verify without club_members:approve)', () => {
      const adult = 'a-adult';
      const withForm = 'aaaaaaaa-0000-4000-8000-0000000000f1';
      const verified = 'aaaaaaaa-0000-4000-8000-0000000000f2';
      const noForm = 'aaaaaaaa-0000-4000-8000-0000000000f3';
      const barred = 'aaaaaaaa-0000-4000-8000-0000000000f4';
      const teen = 'aaaaaaaa-0000-4000-8000-0000000000f5';
      const guardianLinked = 'aaaaaaaa-0000-4000-8000-0000000000f6';

      const row = (
        dependent_user_id: string,
        over: Record<string, unknown> = {},
      ) => ({
        guardianship_id: `g-${dependent_user_id}`,
        dependent_user_id,
        is_primary: true,
        is_custodian: false,
        consent_status: 'pending',
        external_name: null,
        relationship_type: null,
        guardian: { name: 'María', paternal_last_name: 'Pérez' },
        custodian_club: null,
        consent_evidences: [
          { evidence_id: `e-${dependent_user_id}`, uploaded_by_user_id: 'u' },
        ],
        dependent: { dependent_profile: { created_by_user_id: null } },
        ...over,
      });

      beforeEach(() => {
        // Oldest first, as the query orders them: adult, then each kind of minor.
        mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
          request(adult, 'a@x.org'),
          request(verified, null),
          request(noForm, null),
          request(withForm, null),
          request(teen, 'teen@x.org'),
          request(barred, null),
          request(guardianLinked, null),
        ]);
        mockPrismaService.users.findMany.mockResolvedValue([
          ...gateDependentRows([
            withForm,
            verified,
            noForm,
            barred,
            guardianLinked,
          ]),
          gateTeenUser(teen),
        ]);
        mockPrismaService.guardianships.findMany.mockImplementation(
          async ({ where }: any) => {
            if (where.is_test_data === false) {
              return [
                row(withForm),
                row(verified, {
                  consent_status: 'verified',
                  consent_evidences: [
                    { evidence_id: 'e-v', uploaded_by_user_id: 'u' },
                  ],
                }),
                row(noForm, { consent_evidences: [] }),
                // custody row whose current form the viewer uploaded: barred
                row(barred, {
                  is_custodian: true,
                  consent_evidences: [
                    { evidence_id: 'e-b', uploaded_by_user_id: VIEWER },
                  ],
                }),
                row(guardianLinked),
              ];
            }
            // viewer's own guardianships: a live guardian of guardianLinked
            return where.guardian_user_id === VIEWER
              ? [{ dependent_user_id: guardianLinked }]
              : [];
          },
        );
      });

      it('without the option the director sees every request (unchanged)', async () => {
        const result = await service.listPending(10, VIEWER);
        expect(result.map((item) => item.user_id)).toEqual([
          adult,
          verified,
          noForm,
          withForm,
          teen,
          barred,
          guardianLinked,
        ]);
        const explicit = await service.listPending(10, VIEWER, {
          verifyOnly: false,
        });
        expect(explicit).toHaveLength(7);
      });

      it('verifyOnly keeps only minors with a pending consent and a current form: adults, verified, no-form and unlinked teens are hidden', async () => {
        const result = await service.listPending(10, VIEWER, {
          verifyOnly: true,
        });

        expect(result.map((item) => item.user_id)).toEqual([
          withForm,
          barred,
          guardianLinked,
        ]);
      });

      it('a verify-only viewer who is barred still sees the row, with the block that explains why', async () => {
        const result = await service.listPending(10, VIEWER, {
          verifyOnly: true,
        });

        const byUser = new Map(result.map((item) => [item.user_id, item]));
        expect(byUser.get(withForm)!.consent).toMatchObject({
          viewer_can_verify: true,
          viewer_verify_block: null,
        });
        expect(byUser.get(barred)!.consent).toMatchObject({
          viewer_can_verify: false,
          viewer_verify_block: 'self_custodian',
        });
        expect(byUser.get(guardianLinked)!.consent).toMatchObject({
          viewer_can_verify: false,
          viewer_verify_block: 'self_guardian',
        });
      });

      it('the filtered rows keep their full shape (effective_expires_at, consent block)', async () => {
        const [item] = await service.listPending(10, VIEWER, {
          verifyOnly: true,
        });

        expect(item.consent).toMatchObject({
          required: true,
          dependent: true,
          evidence_uploaded: true,
          status: 'pending',
        });
        expect(typeof item.effective_expires_at).toBe('string');
      });

      it('an all-adult section is an empty list for a verify-only viewer', async () => {
        mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
          request('a1', 'a1@x.org'),
        ]);
        mockPrismaService.users.findMany.mockResolvedValue([]);

        await expect(
          service.listPending(10, VIEWER, { verifyOnly: true }),
        ).resolves.toEqual([]);
      });
    });

    it('hides frozen and purged dependents from the list (and so from the dashboard count)', async () => {
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([]);

      await service.listPending(10, VIEWER);
      await service.listPending(10, VIEWER, { verifyOnly: true });

      // The dashboard pending count is listPending(...).length: one filter
      // covers both. Adults/teens (no profile) stay; a frozen or purged
      // profile is excluded.
      const pendingCalls =
        mockPrismaService.club_role_assignments.findMany.mock.calls.filter(
          ([{ where }]) => where.status === 'pending',
        );
      expect(pendingCalls).toHaveLength(2);
      for (const [{ where }] of pendingCalls) {
        expect(where).toMatchObject({
          club_section_id: 10,
          status: 'pending',
          active: true,
          users: {
            OR: [
              { dependent_profile: { is: null } },
              {
                dependent_profile: {
                  is: {
                    purged_at: null,
                    OR: [
                      { frozen_at: null },
                      { frozen_reason: 'pending_guardian' },
                    ],
                  },
                },
              },
            ],
          },
        });
      }
    });

    it('adds an active member whose form waits, marked consent_only and without expiry', async () => {
      mockPrismaService.club_role_assignments.findMany.mockImplementation(
        ({ where }: any) =>
          Promise.resolve(
            where.status === 'pending'
              ? []
              : [
                  {
                    ...request('a9', 'a9@x.org'),
                    status: 'active',
                    club_section_id: 10,
                  },
                ],
          ),
      );

      const result = await service.listPending(10, VIEWER);

      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        consent_only: true,
        expires_at: null,
        effective_expires_at: null,
      });
    });

    it('does not read guardianships when nobody in the page is a dependent', async () => {
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        request('a1', 'a1@x.org'),
      ]);

      const result = await service.listPending(10, VIEWER);

      expect(result[0].consent).toBeNull();
      expect(mockPrismaService.guardianships.findMany).not.toHaveBeenCalled();
    });
  });

  describe('listVerifyWorkAcrossSections (coordinator queue, opción B across sections)', () => {
    const VIEWER = 'dddddddd-0000-4000-8000-0000000000c0';
    const first = 'aaaaaaaa-0000-4000-8000-0000000000b1';
    const second = 'aaaaaaaa-0000-4000-8000-0000000000b2';
    const third = 'aaaaaaaa-0000-4000-8000-0000000000b3';
    const verified = 'aaaaaaaa-0000-4000-8000-0000000000b4';
    const noForm = 'aaaaaaaa-0000-4000-8000-0000000000b5';
    const adult = 'aaaaaaaa-0000-4000-8000-0000000000b6';
    const at = (day: number) =>
      new Date(`2026-10-${String(day).padStart(2, '0')}T10:00:00.000Z`);

    /** The pending requests of the covered sections (lightweight candidate rows). */
    const candidate = (
      user_id: string,
      club_section_id: number,
      createdDay: number,
    ) => ({
      assignment_id: `as-${user_id}`,
      user_id,
      club_section_id,
      created_at: at(createdDay),
    });
    const candidates = [
      candidate(adult, 10, 1),
      candidate(third, 20, 2),
      candidate(verified, 10, 3),
      candidate(first, 10, 9),
      candidate(noForm, 20, 4),
      candidate(second, 20, 5),
    ];
    /** Upload day of each dependent's current form. */
    const uploadDay: Record<string, number> = {
      [first]: 6,
      [second]: 6,
      [third]: 8,
      [verified]: 2,
    };
    const blockRow = (dependent_user_id: string) => ({
      guardianship_id: `g-${dependent_user_id}`,
      dependent_user_id,
      is_primary: true,
      is_custodian: false,
      consent_status: dependent_user_id === verified ? 'verified' : 'pending',
      external_name: null,
      relationship_type: null,
      guardian: { name: 'María', paternal_last_name: 'Pérez' },
      custodian_club: null,
      consent_evidences:
        uploadDay[dependent_user_id] === undefined
          ? []
          : [
              {
                evidence_id: `e-${dependent_user_id}`,
                uploaded_by_user_id: 'uploader',
                uploaded_at: at(uploadDay[dependent_user_id]),
              },
            ],
      dependent: { dependent_profile: { created_by_user_id: null } },
    });
    const fullRequest = (user_id: string) => {
      const base = candidates.find((row) => row.user_id === user_id)!;
      return {
        ...base,
        role_id: 'role-member',
        status: 'pending',
        active: true,
        users: { user_id, name: 'N', email: null },
        roles: { role_id: 'role-member', role_name: 'member' },
      };
    };

    beforeEach(() => {
      mockPrismaService.club_role_assignments.findMany.mockImplementation(
        async ({ where }: any) =>
          where.assignment_id
            ? (where.assignment_id.in as string[])
                // the page query: unordered on purpose (the service orders it)
                .slice()
                .reverse()
                .map((id) => fullRequest(id.replace('as-', '')))
            : candidates,
      );
      mockPrismaService.users.findMany.mockImplementation(
        async ({ where }: any) =>
          [
            ...gateDependentRows([first, second, third, verified, noForm]),
            gateAdultUser(adult),
          ].filter((row) => where.user_id.in.includes(row.user_id)),
      );
      mockPrismaService.guardianships.findMany.mockImplementation(
        async ({ where }: any) =>
          where.is_test_data === false
            ? [first, second, third, verified, noForm]
                .filter((id) => where.dependent_user_id.in.includes(id))
                .map(blockRow)
            : [],
      );
    });

    it('answers an empty queue without a query when no section is covered', async () => {
      await expect(
        service.listVerifyWorkAcrossSections([], VIEWER, {
          limit: 50,
          offset: 0,
        }),
      ).resolves.toEqual({ items: [], total: 0, by_section: [] });
      expect(
        mockPrismaService.club_role_assignments.findMany,
      ).not.toHaveBeenCalled();
    });

    it('reads the pending requests of EVERY covered section in one query (no query per section)', async () => {
      await service.listVerifyWorkAcrossSections([10, 20, 30], VIEWER, {
        limit: 50,
        offset: 0,
      });

      const [candidateCall] =
        mockPrismaService.club_role_assignments.findMany.mock.calls[0];
      expect(candidateCall.where).toEqual({
        club_section_id: { in: [10, 20, 30] },
        status: 'pending',
        active: true,
        // frozen / purged dependents are dead data (a pending_guardian teen is not)
        users: {
          OR: [
            { dependent_profile: { is: null } },
            {
              dependent_profile: {
                is: {
                  purged_at: null,
                  OR: [
                    { frozen_at: null },
                    { frozen_reason: 'pending_guardian' },
                  ],
                },
              },
            },
          ],
        },
      });
      // pending + consent-only candidates + one page read, whatever the
      // number of sections
      expect(
        mockPrismaService.club_role_assignments.findMany,
      ).toHaveBeenCalledTimes(3);
    });

    it('keeps only minors with a pending consent and a current form, the longest-waiting form first (ties: oldest request first)', async () => {
      const result = await service.listVerifyWorkAcrossSections(
        [10, 20],
        VIEWER,
        {
          limit: 50,
          offset: 0,
        },
      );

      // second (form day 6, request day 5) before first (form day 6, request
      // day 9), then third (form day 8). No adult, no verified, no form-less.
      expect(result.items.map((item) => item.user_id)).toEqual([
        second,
        first,
        third,
      ]);
      expect(result.total).toBe(3);
      expect(result.by_section).toEqual([
        { club_section_id: 10, pending_consent_count: 1 },
        { club_section_id: 20, pending_consent_count: 2 },
      ]);
    });

    it('every item is the per-section list item (same consent block, verify-only) plus when its form was uploaded', async () => {
      const result = await service.listVerifyWorkAcrossSections(
        [10, 20],
        VIEWER,
        {
          limit: 50,
          offset: 0,
        },
      );

      const [item] = result.items;
      expect(item).toMatchObject({
        assignment_id: `as-${second}`,
        club_section_id: 20,
        consent_form_uploaded_at: at(6).toISOString(),
        consent: {
          required: true,
          dependent: true,
          status: 'pending',
          evidence_uploaded: true,
          viewer_can_verify: true,
          viewer_verify_block: null,
        },
      });
      expect(typeof item.effective_expires_at).toBe('string');
    });

    it('pages with limit / offset over the whole queue; total and by_section stay whole', async () => {
      const firstPage = await service.listVerifyWorkAcrossSections(
        [10, 20],
        VIEWER,
        {
          limit: 2,
          offset: 0,
        },
      );
      const secondPage = await service.listVerifyWorkAcrossSections(
        [10, 20],
        VIEWER,
        {
          limit: 2,
          offset: 2,
        },
      );
      const beyond = await service.listVerifyWorkAcrossSections(
        [10, 20],
        VIEWER,
        {
          limit: 2,
          offset: 10,
        },
      );

      expect(firstPage.items.map((item) => item.user_id)).toEqual([
        second,
        first,
      ]);
      expect(secondPage.items.map((item) => item.user_id)).toEqual([third]);
      expect([firstPage.total, secondPage.total, beyond.total]).toEqual([
        3, 3, 3,
      ]);
      expect(beyond.items).toEqual([]);
      expect(beyond.by_section).toEqual(firstPage.by_section);
    });

    it('only the PAGE is read in full (the page query is bounded by the limit)', async () => {
      await service.listVerifyWorkAcrossSections([10, 20], VIEWER, {
        limit: 2,
        offset: 0,
      });

      const pageCall =
        mockPrismaService.club_role_assignments.findMany.mock.calls
          .map(([args]: any[]) => args)
          .find((args: any) => args.where.assignment_id);
      expect(pageCall.where.assignment_id).toEqual({
        in: [`as-${second}`, `as-${first}`],
      });
      expect(pageCall.where.OR).toEqual([
        expect.objectContaining({ status: 'pending', active: true }),
        expect.objectContaining({ status: 'active', active: true }),
      ]);
    });
  });
});
