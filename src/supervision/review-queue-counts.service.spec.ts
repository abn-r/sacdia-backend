import { ForbiddenException, Logger } from '@nestjs/common';
import { AppForbiddenException } from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import {
  ReviewQueueCountsService,
  type ReviewQueueKey,
} from './review-queue-counts.service';

const ALL_KEYS: ReviewQueueKey[] = [
  'transfers',
  'role_assignments',
  'membership',
  'club_enrollments',
  'honors',
  'evidence',
  'instructor_proposals',
  'investitures',
  'certificate_imports',
  'institutional_certificates',
  'certification_requirements',
  'certification_final',
  'service_credentials',
  'evidence_folders',
];

const EVERY_PERMISSION = [
  'requests:read',
  'club_members:approve',
  'club_enrollments:validate',
  'validation:read',
  'validation:review',
  'certifications:review',
  'service_credentials:review',
  'annual_folders:evaluate',
];

const profile = (
  roles: string[],
  permissions: string[],
  localFieldId?: number,
) =>
  ({
    authorization: {
      grants: {
        global_roles: roles.map((role_name) => ({
          role_name,
          permissions: [],
        })),
        club_assignments: [],
        direct_permissions: [],
      },
      effective: {
        permissions,
        scope: {
          global: localFieldId ? { local_field: { id: localFieldId } } : {},
          club: null,
        },
      },
    },
  }) as never;

const day = (n: number) => new Date(Date.UTC(2026, 0, n));

describe('ReviewQueueCountsService', () => {
  const authorizationContext = { resolveUserAuthorization: jest.fn() };
  const ecclesiasticalYear = { getCurrentYear: jest.fn() };
  const actorSectionScope = { resolve: jest.fn() };
  const requests = {
    countPendingVisible: jest.fn(),
    oldestPendingVisible: jest.fn(),
  };
  const membershipRequests = {
    pendingInSectionsStats: jest.fn(),
    verifyWorkAcrossSections: jest.fn(),
    countPendingBySection: jest.fn(),
    countVerifyWorkBySection: jest.fn(),
    sectionNames: jest.fn(),
  };
  const enrollmentReview = {
    countPending: jest.fn(),
    oldestPending: jest.fn(),
  };
  const evidenceReview = {
    countPendingHonors: jest.fn(),
    oldestPendingHonors: jest.fn(),
    countPendingClasses: jest.fn(),
    oldestPendingClasses: jest.fn(),
  };
  const instructorProposals = {
    countPending: jest.fn(),
    oldestPending: jest.fn(),
  };
  const investitures = {
    countPendingPeople: jest.fn(),
    oldestPendingRequest: jest.fn(),
  };
  const certificateImports = {
    countPending: jest.fn(),
    oldestPending: jest.fn(),
  };
  const institutionalCertificates = {
    countPendingReview: jest.fn(),
    oldestPendingReview: jest.fn(),
  };
  const certificationReview = { countTray: jest.fn(), oldestTray: jest.fn() };
  const certificationCloseout = {
    countFinalTray: jest.fn(),
    oldestFinalTray: jest.fn(),
  };
  const serviceCredentials = {
    countPending: jest.fn(),
    oldestPending: jest.fn(),
  };
  const annualFolders = {
    countEvaluationQueue: jest.fn(),
    oldestEvaluationQueue: jest.fn(),
  };

  const service = new ReviewQueueCountsService(
    authorizationContext as never,
    ecclesiasticalYear as never,
    actorSectionScope as never,
    requests as never,
    membershipRequests as never,
    enrollmentReview as never,
    evidenceReview as never,
    instructorProposals as never,
    investitures as never,
    certificateImports as never,
    institutionalCertificates as never,
    certificationReview as never,
    certificationCloseout as never,
    serviceCredentials as never,
    annualFolders as never,
  );

  const superAdmin = () =>
    authorizationContext.resolveUserAuthorization.mockResolvedValue(
      profile(['super-admin'], EVERY_PERMISSION),
    );

  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.resetAllMocks();
    errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    requests.countPendingVisible.mockResolvedValue({
      transfers: 1,
      role_assignments: 2,
    });
    actorSectionScope.resolve.mockResolvedValue({ all: true });
    membershipRequests.pendingInSectionsStats.mockResolvedValue({
      count: 3,
      oldest: day(3),
    });
    membershipRequests.verifyWorkAcrossSections.mockResolvedValue({
      count: 30,
      oldest: day(30),
    });
    enrollmentReview.countPending.mockResolvedValue(4);
    evidenceReview.countPendingHonors.mockResolvedValue(5);
    evidenceReview.countPendingClasses.mockResolvedValue(6);
    instructorProposals.countPending.mockResolvedValue(7);
    ecclesiasticalYear.getCurrentYear.mockResolvedValue({ year_id: 2026 });
    investitures.countPendingPeople.mockResolvedValue(8);
    certificateImports.countPending.mockResolvedValue(9);
    institutionalCertificates.countPendingReview.mockResolvedValue(10);
    certificationReview.countTray.mockResolvedValue(11);
    certificationCloseout.countFinalTray.mockResolvedValue(12);
    serviceCredentials.countPending.mockResolvedValue(13);
    annualFolders.countEvaluationQueue.mockResolvedValue(14);
    requests.oldestPendingVisible.mockResolvedValue({
      transfers: day(1),
      role_assignments: day(2),
    });
    enrollmentReview.oldestPending.mockResolvedValue(day(4));
    evidenceReview.oldestPendingHonors.mockResolvedValue(day(5));
    evidenceReview.oldestPendingClasses.mockResolvedValue(day(6));
    instructorProposals.oldestPending.mockResolvedValue(day(7));
    investitures.oldestPendingRequest.mockResolvedValue(day(8));
    certificateImports.oldestPending.mockResolvedValue(day(9));
    institutionalCertificates.oldestPendingReview.mockResolvedValue(day(10));
    certificationReview.oldestTray.mockResolvedValue(day(11));
    certificationCloseout.oldestFinalTray.mockResolvedValue(day(12));
    serviceCredentials.oldestPending.mockResolvedValue(day(13));
    annualFolders.oldestEvaluationQueue.mockResolvedValue(day(14));
  });

  afterEach(() => errorSpy.mockRestore());

  it('returns null for every key when the actor holds nothing (investitures only through its own 403)', async () => {
    authorizationContext.resolveUserAuthorization.mockResolvedValue(
      profile(['user'], []),
    );
    investitures.countPendingPeople.mockRejectedValue(
      new AppForbiddenException(ErrorCode.INVESTITURE_REQUEST_FORBIDDEN),
    );

    const counts = await service.getCounts('actor-1');

    for (const key of ALL_KEYS) {
      expect(counts[key]).toBeNull();
    }
    expect(requests.countPendingVisible).not.toHaveBeenCalled();
    expect(enrollmentReview.countPending).not.toHaveBeenCalled();
    expect(evidenceReview.countPendingHonors).not.toHaveBeenCalled();
    expect(evidenceReview.countPendingClasses).not.toHaveBeenCalled();
    expect(instructorProposals.countPending).not.toHaveBeenCalled();
    expect(certificateImports.countPending).not.toHaveBeenCalled();
    expect(institutionalCertificates.countPendingReview).not.toHaveBeenCalled();
    expect(certificationReview.countTray).not.toHaveBeenCalled();
    expect(serviceCredentials.countPending).not.toHaveBeenCalled();
    expect(annualFolders.countEvaluationQueue).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('delegates every count to its queue service for a super-admin', async () => {
    superAdmin();

    const counts = await service.getCounts('actor-1');

    expect(counts).toEqual({
      transfers: 1,
      role_assignments: 2,
      membership: 3,
      club_enrollments: 4,
      honors: 5,
      evidence: 6,
      instructor_proposals: 7,
      investitures: 8,
      certificate_imports: 9,
      institutional_certificates: 10,
      certification_requirements: 11,
      certification_final: 12,
      service_credentials: 13,
      evidence_folders: 14,
    });
    expect(requests.countPendingVisible).toHaveBeenCalledTimes(1);
    expect(requests.countPendingVisible).toHaveBeenCalledWith('actor-1');
    expect(membershipRequests.pendingInSectionsStats).toHaveBeenCalledWith(
      null,
    );
    expect(investitures.countPendingPeople).toHaveBeenCalledWith(
      expect.objectContaining({ grants: expect.anything() }),
      'actor-1',
      2026,
    );
    expect(certificationReview.countTray).toHaveBeenCalledWith({
      userId: 'actor-1',
      localFieldId: undefined,
      globalAccess: true,
    });
    expect(certificationCloseout.countFinalTray).toHaveBeenCalledWith({
      userId: 'actor-1',
      localFieldId: undefined,
      globalAccess: true,
    });
  });

  it('keeps a Forbidden queue as null and the others as numbers', async () => {
    superAdmin();
    evidenceReview.countPendingHonors.mockRejectedValue(
      new ForbiddenException('nope'),
    );
    evidenceReview.countPendingClasses.mockRejectedValue(
      new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING),
    );

    const counts = await service.getCounts('actor-1');

    expect(counts.honors).toBeNull();
    expect(counts.evidence).toBeNull();
    expect(counts.transfers).toBe(1);
    expect(counts.evidence_folders).toBe(14);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('logs a non-Forbidden error and nulls only that key', async () => {
    superAdmin();
    certificateImports.countPending.mockRejectedValue(new Error('db down'));

    const counts = await service.getCounts('actor-1');

    expect(counts.certificate_imports).toBeNull();
    expect(counts.institutional_certificates).toBe(10);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0][0]).toContain('certificate_imports');
    expect(errorSpy.mock.calls[0][0]).toContain('db down');
  });

  it('nulls investitures when there is no ecclesiastical year (logged)', async () => {
    superAdmin();
    ecclesiasticalYear.getCurrentYear.mockRejectedValue(new Error('no year'));

    const counts = await service.getCounts('actor-1');

    expect(counts.investitures).toBeNull();
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  it('mirrors the role guards: a coordinator reads evidence but not field trays', async () => {
    authorizationContext.resolveUserAuthorization.mockResolvedValue(
      profile(['coordinator'], ['validation:review', 'validation:read']),
    );

    const counts = await service.getCounts('actor-1');

    expect(counts.evidence).toBe(6);
    expect(counts.honors).toBe(5);
    expect(counts.instructor_proposals).toBeNull();
    expect(counts.certificate_imports).toBeNull();
    expect(counts.institutional_certificates).toBeNull();
  });

  it('counts honors and class requirements apart, with the evidence-review guard (B5)', async () => {
    authorizationContext.resolveUserAuthorization.mockResolvedValue(
      profile(['coordinator'], ['validation:review']),
    );
    evidenceReview.countPendingHonors.mockResolvedValue(2);
    evidenceReview.countPendingClasses.mockResolvedValue(9);

    const counts = await service.getCounts('actor-1');

    expect(counts.honors).toBe(2);
    expect(counts.evidence).toBe(9);
    expect(evidenceReview.countPendingHonors).toHaveBeenCalledWith('actor-1');
    expect(evidenceReview.countPendingClasses).toHaveBeenCalledWith('actor-1');
  });

  it('does not show honors or evidence to who cannot open /evidence-review (validation:read alone, or a role outside the guard)', async () => {
    authorizationContext.resolveUserAuthorization.mockResolvedValue(
      profile(['user'], ['validation:read']),
    );
    let counts = await service.getCounts('actor-1');
    expect(counts.honors).toBeNull();
    expect(counts.evidence).toBeNull();

    authorizationContext.resolveUserAuthorization.mockResolvedValue(
      profile(['pastor'], ['validation:review']),
    );
    counts = await service.getCounts('actor-1');
    expect(counts.honors).toBeNull();
    expect(counts.evidence).toBeNull();
    expect(evidenceReview.countPendingHonors).not.toHaveBeenCalled();
    expect(evidenceReview.countPendingClasses).not.toHaveBeenCalled();
  });

  it('gives an admin anchored to a local field the field-scoped certification actor', async () => {
    authorizationContext.resolveUserAuthorization.mockResolvedValue(
      profile(['admin'], ['certifications:review'], 9),
    );

    const counts = await service.getCounts('actor-1');

    expect(certificationReview.countTray).toHaveBeenCalledWith({
      userId: 'actor-1',
      localFieldId: 9,
      globalAccess: false,
    });
    expect(counts.certification_final).toBe(12);
    expect(counts.instructor_proposals).toBe(7);
    expect(counts.certificate_imports).toBe(9);
    expect(counts.institutional_certificates).toBeNull();
  });

  describe('include oldest', () => {
    const oldestFor = (n: number) => day(n).toISOString();

    it('adds oldest next to counts, one ISO date per queue', async () => {
      superAdmin();

      const result = await service.getCounts('actor-1', {
        includeOldest: true,
      });

      expect(result.oldest).toEqual({
        transfers: oldestFor(1),
        role_assignments: oldestFor(2),
        membership: oldestFor(3),
        club_enrollments: oldestFor(4),
        honors: oldestFor(5),
        evidence: oldestFor(6),
        instructor_proposals: oldestFor(7),
        investitures: oldestFor(8),
        certificate_imports: oldestFor(9),
        institutional_certificates: oldestFor(10),
        certification_requirements: oldestFor(11),
        certification_final: oldestFor(12),
        service_credentials: oldestFor(13),
        evidence_folders: oldestFor(14),
      });
      expect(result.counts.transfers).toBe(1);
      expect(requests.oldestPendingVisible).toHaveBeenCalledTimes(1);
    });

    it('does not change the shape without include: no oldest key, no oldest read', async () => {
      superAdmin();

      const counts = await service.getCounts('actor-1');

      expect(Object.keys(counts).sort()).toEqual([...ALL_KEYS].sort());
      expect(counts).not.toHaveProperty('oldest');
      expect(requests.oldestPendingVisible).not.toHaveBeenCalled();
      expect(enrollmentReview.oldestPending).not.toHaveBeenCalled();
      expect(annualFolders.oldestEvaluationQueue).not.toHaveBeenCalled();
    });

    it('is null, and reads nothing, where the count is 0 or null', async () => {
      authorizationContext.resolveUserAuthorization.mockResolvedValue(
        profile(
          ['coordinator'],
          ['validation:review', 'club_enrollments:validate'],
        ),
      );
      evidenceReview.countPendingHonors.mockResolvedValue(0);
      evidenceReview.countPendingClasses.mockResolvedValue(0);
      enrollmentReview.countPending.mockRejectedValue(
        new ForbiddenException('nope'),
      );
      investitures.countPendingPeople.mockRejectedValue(
        new AppForbiddenException(ErrorCode.INVESTITURE_REQUEST_FORBIDDEN),
      );

      const { counts, oldest } = await service.getCounts('actor-1', {
        includeOldest: true,
      });

      expect(counts.honors).toBe(0);
      expect(counts.club_enrollments).toBeNull();
      expect(counts.transfers).toBeNull();
      for (const key of ALL_KEYS) {
        expect(oldest[key]).toBeNull();
      }
      expect(evidenceReview.oldestPendingHonors).not.toHaveBeenCalled();
      expect(enrollmentReview.oldestPending).not.toHaveBeenCalled();
      expect(requests.oldestPendingVisible).not.toHaveBeenCalled();
    });

    it('a failing oldest only nulls its own key and is logged', async () => {
      superAdmin();
      certificateImports.oldestPending.mockRejectedValue(new Error('db down'));

      const { counts, oldest } = await service.getCounts('actor-1', {
        includeOldest: true,
      });

      expect(counts.certificate_imports).toBe(9);
      expect(oldest.certificate_imports).toBeNull();
      expect(oldest.institutional_certificates).toBe(oldestFor(10));
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy.mock.calls[0][0]).toContain('oldest');
      expect(errorSpy.mock.calls[0][0]).toContain('certificate_imports');
    });

    it('treats a Forbidden oldest like a Forbidden count: null, not logged', async () => {
      superAdmin();
      evidenceReview.oldestPendingHonors.mockRejectedValue(
        new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING),
      );

      const { counts, oldest } = await service.getCounts('actor-1', {
        includeOldest: true,
      });

      expect(counts.honors).toBe(5);
      expect(oldest.honors).toBeNull();
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it('is null for a queue whose service has no pending date', async () => {
      superAdmin();
      annualFolders.oldestEvaluationQueue.mockResolvedValue(null);

      const { oldest } = await service.getCounts('actor-1', {
        includeOldest: true,
      });

      expect(oldest.evidence_folders).toBeNull();
    });

    it('membership: approver reads the approve oldest, verify-only reads the verify oldest, with one reach lookup', async () => {
      authorizationContext.resolveUserAuthorization.mockResolvedValue(
        profile(['user'], ['club_members:approve']),
      );
      actorSectionScope.resolve.mockResolvedValue({
        all: false,
        sectionIds: [5],
        clubs: null,
      });

      const approver = await service.getCounts('actor-1', {
        includeOldest: true,
      });

      // One aggregate feeds the count and the oldest.
      expect(membershipRequests.pendingInSectionsStats).toHaveBeenCalledTimes(
        1,
      );
      expect(membershipRequests.pendingInSectionsStats).toHaveBeenCalledWith({
        club_section_id: { in: [5] },
      });
      expect(approver.counts.membership).toBe(3);
      expect(approver.oldest.membership).toBe(oldestFor(3));
      expect(actorSectionScope.resolve).toHaveBeenCalledTimes(1);

      actorSectionScope.resolve.mockClear();
      authorizationContext.resolveUserAuthorization.mockResolvedValue(
        profile(['coordinator'], ['consent:verify']),
      );
      actorSectionScope.resolve.mockResolvedValue({
        all: false,
        sectionIds: [7, 8],
        clubs: null,
      });

      const verifyOnly = await service.getCounts('actor-1', {
        includeOldest: true,
      });

      // One lookup feeds both the count and the oldest.
      expect(membershipRequests.verifyWorkAcrossSections).toHaveBeenCalledTimes(
        1,
      );
      expect(membershipRequests.verifyWorkAcrossSections).toHaveBeenCalledWith([
        7, 8,
      ]);
      expect(verifyOnly.counts.membership).toBe(30);
      expect(verifyOnly.oldest.membership).toBe(oldestFor(30));
    });
  });

  describe('membership', () => {
    it('counts the sections of the approve scope for an approver', async () => {
      authorizationContext.resolveUserAuthorization.mockResolvedValue(
        profile(['user'], ['club_members:approve']),
      );
      actorSectionScope.resolve.mockResolvedValue({
        all: false,
        sectionIds: [5],
        clubs: null,
      });

      const counts = await service.getCounts('actor-1');

      expect(actorSectionScope.resolve).toHaveBeenCalledWith('actor-1', {
        club: 'club_members:approve',
        global: 'club_members:approve',
      });
      expect(membershipRequests.pendingInSectionsStats).toHaveBeenCalledWith({
        club_section_id: { in: [5] },
      });
      expect(counts.membership).toBe(3);
    });

    it('counts the consent verify work of a verify-only coordinator', async () => {
      authorizationContext.resolveUserAuthorization.mockResolvedValue(
        profile(['coordinator'], ['consent:verify']),
      );
      actorSectionScope.resolve.mockResolvedValue({
        all: false,
        sectionIds: [7, 8],
        clubs: null,
      });

      const counts = await service.getCounts('actor-1');

      expect(membershipRequests.verifyWorkAcrossSections).toHaveBeenCalledWith([
        7, 8,
      ]);
      expect(membershipRequests.pendingInSectionsStats).not.toHaveBeenCalled();
      expect(counts.membership).toBe(30);
    });

    it('is null with neither permission', async () => {
      authorizationContext.resolveUserAuthorization.mockResolvedValue(
        profile(['user'], []),
      );

      const counts = await service.getCounts('actor-1');

      expect(counts.membership).toBeNull();
    });
  });

  describe('membership sections', () => {
    beforeEach(() => {
      membershipRequests.sectionNames.mockImplementation((ids: number[]) =>
        Promise.resolve(
          new Map(
            ids.map((id) => [
              id,
              { club_name: `Club ${id}`, club_type_name: 'Conquistadores' },
            ]),
          ),
        ),
      );
    });

    it('breaks the approver badge down by section, most pending first', async () => {
      authorizationContext.resolveUserAuthorization.mockResolvedValue(
        profile(['user'], ['club_members:approve']),
      );
      actorSectionScope.resolve.mockResolvedValue({
        all: false,
        sectionIds: [5, 6, 7],
        clubs: null,
      });
      membershipRequests.countPendingBySection.mockResolvedValue([
        { club_section_id: 5, pending: 1 },
        { club_section_id: 7, pending: 3 },
        { club_section_id: 6, pending: 0 },
      ]);

      const sections = await service.getMembershipSections('actor-1');

      // Same where as the badge.
      expect(membershipRequests.countPendingBySection).toHaveBeenCalledWith({
        club_section_id: { in: [5, 6, 7] },
      });
      expect(membershipRequests.sectionNames).toHaveBeenCalledWith([5, 7]);
      expect(sections).toEqual([
        {
          club_section_id: 7,
          club_name: 'Club 7',
          club_type_name: 'Conquistadores',
          pending: 3,
          mode: 'approve',
        },
        {
          club_section_id: 5,
          club_name: 'Club 5',
          club_type_name: 'Conquistadores',
          pending: 1,
          mode: 'approve',
        },
      ]);
    });

    it('reads every section for a territory-wide approver', async () => {
      superAdmin();
      membershipRequests.countPendingBySection.mockResolvedValue([]);

      await expect(service.getMembershipSections('actor-1')).resolves.toEqual(
        [],
      );
      expect(membershipRequests.countPendingBySection).toHaveBeenCalledWith(
        null,
      );
    });

    it('breaks down the verify work of a verify-only coordinator', async () => {
      authorizationContext.resolveUserAuthorization.mockResolvedValue(
        profile(['coordinator'], ['consent:verify']),
      );
      actorSectionScope.resolve.mockResolvedValue({
        all: false,
        sectionIds: [7, 8],
        clubs: null,
      });
      membershipRequests.countVerifyWorkBySection.mockResolvedValue([
        { club_section_id: 8, pending: 2 },
      ]);

      const sections = await service.getMembershipSections('actor-1');

      expect(membershipRequests.countVerifyWorkBySection).toHaveBeenCalledWith([
        7, 8,
      ]);
      expect(membershipRequests.countPendingBySection).not.toHaveBeenCalled();
      expect(sections).toEqual([
        expect.objectContaining({
          club_section_id: 8,
          pending: 2,
          mode: 'verify-only',
        }),
      ]);
    });

    it('is empty with neither permission and reads nothing', async () => {
      authorizationContext.resolveUserAuthorization.mockResolvedValue(
        profile(['user'], []),
      );

      await expect(service.getMembershipSections('actor-1')).resolves.toEqual(
        [],
      );
      expect(actorSectionScope.resolve).not.toHaveBeenCalled();
      expect(membershipRequests.sectionNames).not.toHaveBeenCalled();
    });
  });
});
