import { ClassRequirementEligibilityService } from './class-requirement-eligibility.service';
import { PrismaService } from '../prisma/prisma.service';

describe('ClassRequirementEligibilityService', () => {
  let service: ClassRequirementEligibilityService;

  const mockPrisma = {
    enrollments: { findUnique: jest.fn() },
    class_sections: { findMany: jest.fn() },
    class_section_progress: { findMany: jest.fn() },
    users_pr: { findUnique: jest.fn() },
    club_role_assignments: { findMany: jest.fn() },
  } as unknown as jest.Mocked<PrismaService>;

  const enrollment = {
    enrollment_id: 10,
    user_id: 'user-1',
    class_id: 7,
    ecclesiastical_year_id: 2026,
    classes: {
      class_id: 7,
      club_type_id: 2,
      advanced_enabled: false,
    },
    ecclesiastical_year: {
      year_id: 2026,
      start_date: new Date('2026-01-01T00:00:00.000Z'),
    },
  };

  /** Sections of class 7 with no year limits, unless the row says otherwise. */
  const mockSections = (rows: object[]) =>
    (mockPrisma.class_sections.findMany as jest.Mock).mockResolvedValue(
      rows.map((row) => ({
        class_modules: { class_id: 7 },
        available_from_year: null,
        available_until_year: null,
        ...row,
      })),
    );

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ClassRequirementEligibilityService(mockPrisma);

    (mockPrisma.enrollments.findUnique as jest.Mock).mockResolvedValue(
      enrollment,
    );
    (mockPrisma.users_pr.findUnique as jest.Mock).mockResolvedValue(null);
    (mockPrisma.club_role_assignments.findMany as jest.Mock).mockResolvedValue([
      {
        club_sections: {
          clubs: {
            local_field_id: 30,
            local_fields: {
              local_field_id: 30,
              union_id: 20,
              unions: { union_id: 20, division_id: 1 },
            },
          },
        },
      },
    ]);
  });

  it('counts basic plus applicable extra for investiture and ignores disabled advanced', async () => {
    mockSections([
      {
        section_id: 101,
        requirement_track: 'BASIC',
        required_for_investiture: true,
        owner_division_id: null,
        owner_union_id: null,
        owner_local_field_id: null,
      },
      {
        section_id: 102,
        requirement_track: 'ADVANCED',
        required_for_investiture: false,
        owner_division_id: null,
        owner_union_id: null,
        owner_local_field_id: null,
      },
      {
        section_id: 103,
        requirement_track: 'EXTRA',
        required_for_investiture: true,
        owner_division_id: null,
        owner_union_id: null,
        owner_local_field_id: 30,
      },
      {
        section_id: 104,
        requirement_track: 'EXTRA',
        required_for_investiture: true,
        owner_division_id: null,
        owner_union_id: 99,
        owner_local_field_id: null,
      },
    ]);
    (mockPrisma.class_section_progress.findMany as jest.Mock).mockResolvedValue(
      [
        { section_id: 101, status: 'VALIDATED', score: 0 },
        { section_id: 103, status: 'VALIDATED', score: 80 },
        { section_id: 102, status: 'VALIDATED', score: 100 },
      ],
    );

    const result = await service.calculateForEnrollment(10);

    expect(result).toMatchObject({
      applicable_section_ids: [101, 103],
      required_investiture_section_ids: [101, 103],
      overall_progress: 100,
      investiture_eligibility: { eligible: true, missing_required_sections: 0 },
      advanced_eligibility: { enabled: false, eligible: false },
    });
  });

  describe('requirement context from the active club assignment', () => {
    const assignmentIn = (assignmentId: string, localFieldId: number) => ({
      assignment_id: assignmentId,
      club_sections: {
        club_type_id: 2,
        clubs: {
          local_field_id: localFieldId,
          local_fields: {
            local_field_id: localFieldId,
            union_id: 20,
            unions: { union_id: 20, division_id: 1 },
          },
        },
      },
    });
    const extraOwnedBy = (localFieldId: number) => [
      {
        section_id: 201,
        requirement_track: 'EXTRA',
        required_for_investiture: true,
        owner_division_id: null,
        owner_union_id: null,
        owner_local_field_id: localFieldId,
      },
    ];

    beforeEach(() => {
      (
        mockPrisma.class_section_progress.findMany as jest.Mock
      ).mockResolvedValue([]);
      // Newest first: the older assignment B is the explicit active one.
      (
        mockPrisma.club_role_assignments.findMany as jest.Mock
      ).mockResolvedValue([assignmentIn('a', 30), assignmentIn('b', 40)]);
    });

    it('uses only the explicit active assignment, read with the candidates in one query', async () => {
      (mockPrisma.users_pr.findUnique as jest.Mock).mockResolvedValue({
        active_club_assignment_id: 'b',
      });
      mockSections(extraOwnedBy(40));

      const result = await service.calculateForEnrollment(10);

      expect(result?.applicable_section_ids).toEqual([201]);
      expect(mockPrisma.club_role_assignments.findMany).toHaveBeenCalledTimes(
        1,
      );
      expect(
        (mockPrisma.club_role_assignments.findMany as jest.Mock).mock
          .calls[0][0].where,
      ).not.toHaveProperty('assignment_id');
    });

    it('ignores the other assignments when the explicit one matches', async () => {
      (mockPrisma.users_pr.findUnique as jest.Mock).mockResolvedValue({
        active_club_assignment_id: 'b',
      });
      mockSections(extraOwnedBy(30));

      const result = await service.calculateForEnrollment(10);

      expect(result?.applicable_section_ids).toEqual([]);
    });

    it('falls back to every candidate when the explicit assignment is not one of them', async () => {
      (mockPrisma.users_pr.findUnique as jest.Mock).mockResolvedValue({
        active_club_assignment_id: 'stale',
      });
      mockSections([
        ...extraOwnedBy(30),
        { ...extraOwnedBy(40)[0], section_id: 202 },
      ]);

      const result = await service.calculateForEnrollment(10);

      expect(result?.applicable_section_ids).toEqual([201, 202]);
    });
  });

  it('never counts a REJECTED section as completed regardless of score', async () => {
    mockSections([
      {
        section_id: 101,
        requirement_track: 'BASIC',
        required_for_investiture: true,
        owner_division_id: null,
        owner_union_id: null,
        owner_local_field_id: null,
      },
      {
        section_id: 102,
        requirement_track: 'BASIC',
        required_for_investiture: true,
        owner_division_id: null,
        owner_union_id: null,
        owner_local_field_id: null,
      },
    ]);
    (mockPrisma.class_section_progress.findMany as jest.Mock).mockResolvedValue(
      [
        { section_id: 101, status: 'REJECTED', score: 100 },
        { section_id: 102, status: 'VALIDATED', score: 80 },
      ],
    );

    const result = await service.calculateForEnrollment(10);

    expect(result).toMatchObject({
      applicable_section_ids: [101, 102],
      required_investiture_section_ids: [101, 102],
      overall_progress: 50,
      investiture_eligibility: {
        eligible: false,
        missing_required_sections: 1,
      },
    });
  });

  it('returns status_counts over applicable requirements; missing progress counts as pending', async () => {
    const base = {
      required_for_investiture: true,
      owner_division_id: null,
      owner_union_id: null,
      owner_local_field_id: null,
    };
    mockSections([
      { ...base, section_id: 101, requirement_track: 'BASIC' },
      { ...base, section_id: 102, requirement_track: 'BASIC' },
      { ...base, section_id: 103, requirement_track: 'BASIC' },
      { ...base, section_id: 104, requirement_track: 'BASIC' },
      { ...base, section_id: 105, requirement_track: 'BASIC' },
      // not applicable: advanced disabled / extra of another union
      { ...base, section_id: 106, requirement_track: 'ADVANCED' },
      {
        ...base,
        section_id: 107,
        requirement_track: 'EXTRA',
        owner_union_id: 99,
      },
    ]);
    (mockPrisma.class_section_progress.findMany as jest.Mock).mockResolvedValue(
      [
        { section_id: 101, status: 'VALIDATED', score: 0 },
        { section_id: 102, status: 'SUBMITTED', score: 0 },
        { section_id: 103, status: 'REJECTED', score: 0 },
        { section_id: 104, status: 'PENDING', score: 0 },
        { section_id: 106, status: 'VALIDATED', score: 0 },
        { section_id: 107, status: 'VALIDATED', score: 0 },
      ],
    );

    const result = await service.calculateForEnrollment(10);

    expect(result?.status_counts).toEqual({
      validated: 1,
      submitted: 1,
      rejected: 1,
      pending: 2,
    });
  });

  it('blocks investiture eligibility when extra requirements exist but institutional context is missing', async () => {
    (mockPrisma.club_role_assignments.findMany as jest.Mock).mockResolvedValue(
      [],
    );
    mockSections([
      {
        section_id: 101,
        requirement_track: 'BASIC',
        required_for_investiture: true,
        owner_division_id: null,
        owner_union_id: null,
        owner_local_field_id: null,
      },
      {
        section_id: 103,
        requirement_track: 'EXTRA',
        required_for_investiture: true,
        owner_division_id: null,
        owner_union_id: 20,
        owner_local_field_id: null,
      },
    ]);
    (mockPrisma.class_section_progress.findMany as jest.Mock).mockResolvedValue(
      [{ section_id: 101, status: 'VALIDATED', score: 0 }],
    );

    const result = await service.calculateForEnrollment(10);

    expect(result?.investiture_eligibility).toMatchObject({
      eligible: false,
      reason: 'INSTITUTIONAL_CONTEXT_REQUIRED',
      context_resolved: false,
    });
  });

  it('does not complete a requirement from a high self-reported score unless it is VALIDATED', async () => {
    mockSections([
      {
        section_id: 101,
        requirement_track: 'BASIC',
        required_for_investiture: true,
        owner_division_id: null,
        owner_union_id: null,
        owner_local_field_id: null,
      },
    ]);
    (mockPrisma.class_section_progress.findMany as jest.Mock).mockResolvedValue(
      [{ section_id: 101, status: 'PENDING', score: 100 }],
    );

    const pending = await service.calculateForEnrollment(10);
    expect(pending).toMatchObject({
      investiture_progress: { completed: 0, total: 1 },
    });
    expect(pending).not.toHaveProperty('passing_score');
  });

  it('resolves the home field for a cross-type enrollment in detail, eligibility and the collective batch', async () => {
    const basicSection = {
      section_id: 101,
      requirement_track: 'BASIC',
      required_for_investiture: true,
      owner_division_id: null,
      owner_union_id: null,
      owner_local_field_id: null,
    };
    const field = (clubTypeId: number, userId: string) => ({
      assignment_id: `assignment-${userId}`,
      user_id: userId,
      ecclesiastical_year_id: 2026,
      club_sections: {
        club_type_id: clubTypeId,
        clubs: {
          local_field_id: 30,
          local_fields: {
            local_field_id: 30,
            union_id: 20,
            unions: { union_id: 20, division_id: 1 },
          },
        },
      },
    });
    const regular = { ...enrollment, enrollment_id: 10, user_id: 'user-1' };
    const cross = {
      ...enrollment,
      enrollment_id: 11,
      user_id: 'gm-user',
      cross_type_enrollment: true,
    };
    (mockPrisma.enrollments.findUnique as jest.Mock).mockImplementation(
      async ({ where }: { where: { enrollment_id: number } }) =>
        where.enrollment_id === 11 ? cross : regular,
    );
    (mockPrisma.enrollments as { findMany: jest.Mock }).findMany = jest
      .fn()
      .mockResolvedValue([
        regular,
        cross,
        { ...regular, enrollment_id: 12, user_id: 'user-2' },
        { ...regular, enrollment_id: 13, user_id: 'user-3' },
      ]);
    (mockPrisma.users_pr as { findMany: jest.Mock }).findMany = jest
      .fn()
      .mockResolvedValue([]);
    (mockPrisma.club_role_assignments.findMany as jest.Mock).mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) => {
        const section = where.club_sections as
          { club_type_id?: number } | undefined;
        const userFilter = where.user_id as
          string | { in?: string[] } | undefined;
        const users = Array.isArray((userFilter as { in?: string[] })?.in)
          ? (userFilter as { in: string[] }).in
          : [typeof userFilter === 'string' ? userFilter : 'user-1'];
        const rows = [];
        const matches = (userId: string, clubTypeId: number) =>
          users.includes(userId) &&
          (section?.club_type_id == null ||
            section.club_type_id === clubTypeId);
        if (matches('user-1', 2)) rows.push(field(2, 'user-1'));
        if (matches('user-2', 2)) rows.push(field(2, 'user-2'));
        if (matches('user-3', 2)) rows.push(field(2, 'user-3'));
        if (matches('gm-user', 3)) rows.push(field(3, 'gm-user'));
        return rows;
      },
    );
    mockSections([basicSection]);
    (
      mockPrisma.class_section_progress.findMany as jest.Mock
    ).mockImplementation(
      async ({
        where,
      }: {
        where: { enrollment_id: number | { in: number[] } };
      }) => {
        const ids = Array.isArray((where.enrollment_id as { in?: number[] }).in)
          ? (where.enrollment_id as { in: number[] }).in
          : [where.enrollment_id as number];
        return ids.map((enrollmentId) => ({
          enrollment_id: enrollmentId,
          section_id: 101,
          status: 'PENDING',
          score: 85,
        }));
      },
    );
    const regularResult = await service.calculateForEnrollment(10);
    const crossResult = await service.calculateForEnrollment(11);
    expect(regularResult).toMatchObject({
      investiture_eligibility: { eligible: false },
    });
    expect(crossResult).toMatchObject({
      investiture_eligibility: { eligible: false },
    });

    (mockPrisma.class_sections.findMany as jest.Mock).mockClear();
    (mockPrisma.class_section_progress.findMany as jest.Mock).mockClear();
    (mockPrisma.club_role_assignments.findMany as jest.Mock).mockClear();

    const batch = await service.calculateForEnrollments([10, 11, 12, 13]);
    expect(batch.get(11)?.investiture_eligibility.eligible).toBe(false);
    expect(mockPrisma.class_sections.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.class_section_progress.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.club_role_assignments.findMany).toHaveBeenCalledTimes(1);
  });

  it('calculates several classes and years with one query per table', async () => {
    const year = (n: number) => ({
      start_date: new Date(`${n}-01-01T00:00:00.000Z`),
    });
    const row = (
      section_id: number,
      class_id: number,
      limits: object = {},
    ) => ({
      section_id,
      requirement_track: 'BASIC',
      required_for_investiture: true,
      owner_division_id: null,
      owner_union_id: null,
      owner_local_field_id: null,
      class_modules: { class_id },
      ...limits,
    });
    mockSections([
      row(1, 7),
      row(2, 7, { available_from_year: year(2026) }),
      row(3, 7, { available_until_year: year(2025) }),
      row(4, 7, { available_from_year: year(2027) }),
      row(5, 8),
    ]);
    const progress = mockPrisma.class_section_progress.findMany as jest.Mock;
    progress.mockResolvedValue([
      { enrollment_id: 10, section_id: 1, status: 'VALIDATED', score: null },
      { enrollment_id: 12, section_id: 5, status: 'VALIDATED', score: null },
    ]);
    const profiles = jest.fn().mockResolvedValue([]);
    (mockPrisma.users_pr as { findMany: jest.Mock }).findMany = profiles;

    const results = await service.calculateForEnrollmentRecords([
      enrollment,
      {
        ...enrollment,
        enrollment_id: 11,
        ecclesiastical_year_id: 2025,
        ecclesiastical_year: { year_id: 2025, ...year(2025) },
      },
      {
        ...enrollment,
        enrollment_id: 12,
        class_id: 8,
        classes: { ...enrollment.classes, class_id: 8 },
      },
    ]);

    const sectionsOf = (id: number) => results.get(id)?.applicable_section_ids;
    expect(sectionsOf(10)).toEqual([1, 2]);
    expect(sectionsOf(11)).toEqual([1, 3]);
    expect(sectionsOf(12)).toEqual([5]);
    expect([10, 11, 12].map((id) => results.get(id)?.overall_progress)).toEqual(
      [50, 0, 100],
    );
    for (const read of [
      mockPrisma.class_sections.findMany,
      progress,
      profiles,
      mockPrisma.club_role_assignments.findMany,
    ]) {
      expect(read).toHaveBeenCalledTimes(1);
    }
  });

  it('reads nothing when there are no enrollments', async () => {
    expect((await service.calculateForEnrollmentRecords([])).size).toBe(0);
    expect((await service.calculateForEnrollments([])).size).toBe(0);
    expect(mockPrisma.class_sections.findMany).not.toHaveBeenCalled();
  });
});
