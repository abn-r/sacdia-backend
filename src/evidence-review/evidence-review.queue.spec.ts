import { EvidenceReviewService } from './evidence-review.service';
import {
  EVIDENCE_REVIEW_OVERDUE_DAYS,
  evidenceDueAt,
  evidenceOverdueCutoff,
  isEvidenceLate,
} from './evidence-review-sla';

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-17T12:00:00.000Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);

describe('evidence-review SLA helpers (B7)', () => {
  it('is one constant: 7 days', () => {
    expect(EVIDENCE_REVIEW_OVERDUE_DAYS).toBe(7);
  });

  it('due_at is submitted_at + 7 days and null while not submitted', () => {
    expect(evidenceDueAt(new Date('2026-12-01T00:00:00.000Z'))).toEqual(
      new Date('2026-12-08T00:00:00.000Z'),
    );
    expect(evidenceDueAt(null)).toBeNull();
  });

  it('is late from exactly 7 whole days on, never before, never without a date', () => {
    expect(isEvidenceLate(daysAgo(7), NOW)).toBe(true);
    expect(isEvidenceLate(daysAgo(8), NOW)).toBe(true);
    expect(isEvidenceLate(new Date(daysAgo(7).getTime() + 1), NOW)).toBe(false);
    expect(isEvidenceLate(daysAgo(1), NOW)).toBe(false);
    expect(isEvidenceLate(null, NOW)).toBe(false);
    expect(evidenceOverdueCutoff(NOW)).toEqual(daysAgo(7));
  });
});

describe('EvidenceReviewService queue (B1-B3, B5)', () => {
  const mockPrisma = {
    class_section_progress: {
      count: jest.fn(),
      findMany: jest.fn(),
      aggregate: jest.fn(),
    },
    class_sections: { findMany: jest.fn() },
    class_modules: { findMany: jest.fn() },
    users_honors: {
      count: jest.fn(),
      findMany: jest.fn(),
      aggregate: jest.fn(),
      fields: { submitted_at: 'FIELD_REF_SUBMITTED_AT' },
    },
    honor_requirements: { findMany: jest.fn() },
    club_role_assignments: { findMany: jest.fn() },
    club_sections: { findMany: jest.fn() },
    $queryRawUnsafe: jest.fn(),
    $queryRaw: jest.fn(),
  };
  const mockWorkflow = { approve: jest.fn(), reject: jest.fn() };
  const mockCoordination = { resolveCoordinatorLikeSectionScope: jest.fn() };
  const mockFileStorage = { getSignedDownloadUrl: jest.fn() };
  const mockProposals = {
    countPendingOrNull: jest.fn(),
    isReviewer: jest.fn(),
    listResolved: jest.fn(),
  };

  const service = new EvidenceReviewService(
    mockPrisma as never,
    mockWorkflow as never,
    mockCoordination as never,
    mockFileStorage as never,
    mockProposals as never,
  );

  const orion = (
    userId: string,
    clubTypeId = 2,
    typeName = 'Conquistadores',
  ) => ({
    user_id: userId,
    club_section_id: 12,
    club_sections: {
      club_type_id: clubTypeId,
      club_types: { name: typeName },
      clubs: {
        club_id: 9,
        name: 'Club Orión',
        local_field_id: 4,
        local_fields: { name: 'Campo Norte' },
      },
    },
  });

  const honorRow = (overrides: Record<string, unknown> = {}) => ({
    user_honor_id: 9,
    user_id: 'user-9',
    honor_id: 77,
    validation_status: 'PENDING_REVIEW',
    completion_mode: 'IN_APP',
    submitted_at: daysAgo(10),
    validated_at: null,
    rejection_reason: null,
    certificate: null,
    document: 'https://cdn.example/format.pdf',
    images: [],
    instructor_user_id: null,
    instructor_name: null,
    instructor: null,
    users: { user_id: 'user-9', name: 'Alan', paternal_last_name: 'Turing' },
    honors: {
      honor_id: 77,
      name: 'Nudos',
      description: null,
      honor_image: 'https://cdn.example/nudos.png',
      honors_categories: { honor_category_id: 5, name: 'Habilidades' },
    },
    evidence_files: [],
    user_honor_requirement_progress: [],
    ...overrides,
  });

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers({ now: NOW });
    mockCoordination.resolveCoordinatorLikeSectionScope.mockResolvedValue(
      undefined,
    );
    mockPrisma.class_section_progress.count.mockResolvedValue(0);
    mockPrisma.class_section_progress.findMany.mockResolvedValue([]);
    mockPrisma.class_section_progress.aggregate.mockResolvedValue({
      _min: { submitted_at: null },
    });
    mockPrisma.class_sections.findMany.mockResolvedValue([]);
    mockPrisma.class_modules.findMany.mockResolvedValue([]);
    // Accent-insensitive search matches (SQL side): one row set per table.
    mockPrisma.$queryRaw.mockImplementation(async (query: { sql: string }) => {
      const sql = query.sql;
      if (sql.includes('FROM users u')) {
        return [
          {
            id: sql.includes('class_section_progress') ? 'u-class' : 'u-honor',
          },
        ];
      }
      if (sql.includes('FROM honors c')) return [{ id: 77 }];
      if (sql.includes('FROM classes c')) return [{ id: 5 }];
      if (sql.includes('FROM class_modules c')) return [{ id: 40 }];
      return [];
    });
    mockPrisma.users_honors.count.mockResolvedValue(0);
    mockPrisma.users_honors.findMany.mockResolvedValue([]);
    mockPrisma.users_honors.aggregate.mockResolvedValue({
      _min: { submitted_at: null },
    });
    mockPrisma.honor_requirements.findMany.mockResolvedValue([]);
    mockPrisma.club_role_assignments.findMany.mockResolvedValue([]);
    mockPrisma.club_sections.findMany.mockResolvedValue([]);
    mockProposals.countPendingOrNull.mockResolvedValue(null);
    mockProposals.isReviewer.mockResolvedValue(false);
    mockFileStorage.getSignedDownloadUrl.mockResolvedValue('signed://x');
  });

  afterEach(() => jest.useRealTimers());

  describe('GET /pending (B1)', () => {
    it('adds the honor fields and reads requirements and clubs once for the whole page', async () => {
      mockPrisma.users_honors.count
        .mockResolvedValueOnce(2)
        .mockResolvedValueOnce(1);
      mockPrisma.users_honors.findMany.mockResolvedValue([
        honorRow({
          instructor_user_id: 'inst-1',
          instructor: {
            user_id: 'inst-1',
            name: 'Rosa',
            paternal_last_name: 'Vega',
          },
          user_honor_requirement_progress: [
            // leaf 1 and 3 done; 2 is a parent (not counted); 99 is foreign.
            {
              requirement_id: 1,
              completed: true,
              honor_requirements: { honor_id: 77 },
              requirement_evidence: [],
            },
            {
              requirement_id: 2,
              completed: true,
              honor_requirements: { honor_id: 77 },
              requirement_evidence: [],
            },
            {
              requirement_id: 99,
              completed: true,
              honor_requirements: { honor_id: 77 },
              requirement_evidence: [],
            },
          ],
        }),
        honorRow({
          user_honor_id: 10,
          user_id: 'user-10',
          honor_id: 78,
          completion_mode: 'EXTERNAL',
          document: null,
          submitted_at: daysAgo(2),
          instructor_name: 'Juan Externo',
          users: {
            user_id: 'user-10',
            name: 'Ada',
            paternal_last_name: 'Lovelace',
          },
          honors: {
            honor_id: 78,
            name: 'Primeros auxilios',
            description: null,
            honor_image: 'https://cdn.example/pa.png',
            honors_categories: null,
          },
        }),
      ]);
      mockPrisma.honor_requirements.findMany.mockResolvedValue([
        { requirement_id: 1, honor_id: 77, parent_id: null },
        { requirement_id: 2, honor_id: 77, parent_id: null },
        { requirement_id: 3, honor_id: 77, parent_id: 2 },
        { requirement_id: 4, honor_id: 78, parent_id: null },
      ]);
      mockPrisma.club_role_assignments.findMany.mockResolvedValue([
        orion('user-9'),
        orion('user-10', 1, 'Aventureros'),
      ]);

      const result = await service.getPending('admin', 'honor', 1, 20);

      expect(mockPrisma.honor_requirements.findMany).toHaveBeenCalledTimes(1);
      expect(mockPrisma.honor_requirements.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { honor_id: { in: [77, 78] }, active: true },
        }),
      );
      expect(mockPrisma.club_role_assignments.findMany).toHaveBeenCalledTimes(
        1,
      );
      expect(result.data[0]).toMatchObject({
        type: 'honor',
        id: 9,
        honor_id: 77,
        honor_image: 'https://cdn.example/nudos.png',
        honor_category: { id: 5, name: 'Habilidades' },
        // Leaves of honor 77: 1 and 3 (2 is the parent of 3).
        requirements_total: 2,
        requirements_completed: 1,
        completion_mode: 'IN_APP',
        instructor: { kind: 'USER', display_name: 'Rosa Vega' },
        has_completed_format: true,
        is_late: true,
        due_at: new Date(daysAgo(10).getTime() + 7 * DAY),
        club_type: { id: 2, name: 'Conquistadores' },
        local_field: { id: 4, name: 'Campo Norte' },
        club_id: 9,
      });
      expect(result.data[1]).toMatchObject({
        id: 10,
        honor_category: null,
        requirements_total: 1,
        requirements_completed: 0,
        completion_mode: 'EXTERNAL',
        instructor: { kind: 'EXTERNAL', display_name: 'Juan Externo' },
        has_completed_format: false,
        is_late: false,
        club_type: { id: 1, name: 'Aventureros' },
      });
      // No leak of the instructor's user id in the list.
      expect(result.data[0]).not.toHaveProperty('instructor.user_id');
    });

    it('returns instructor null when the honor has none', async () => {
      mockPrisma.users_honors.findMany.mockResolvedValue([honorRow()]);

      const result = await service.getPending('admin', 'honor');

      expect(result.data[0]).toMatchObject({ instructor: null });
    });

    it('adds due_at, is_late and the class insignia keys to class items', async () => {
      mockPrisma.class_section_progress.findMany.mockResolvedValue([
        {
          section_progress_id: 11,
          status: 'SUBMITTED',
          user_id: 'user-1',
          class_id: 5,
          module_id: 12,
          section_id: 99,
          submitted_at: daysAgo(3),
          validated_at: null,
          rejection_reason: null,
          users: {
            user_id: 'user-1',
            name: 'Ana',
            paternal_last_name: 'Pérez',
          },
          classes: {
            name: 'Amigo',
            description: null,
            class_id: 5,
            asset_code: 'CQ-01',
          },
          evidence_files: [],
        },
      ]);
      mockPrisma.club_role_assignments.findMany.mockResolvedValue([
        orion('user-1'),
      ]);

      const result = await service.getPending('admin', 'class');

      expect(result.data[0]).toMatchObject({
        type: 'class',
        class_id: 5,
        class_asset_code: 'CQ-01',
        is_late: false,
        due_at: new Date(daysAgo(3).getTime() + 7 * DAY),
        club_type: { id: 2, name: 'Conquistadores' },
      });
      expect(result.data[0]).not.toHaveProperty('honor_image');
    });

    it('counts late_total over the whole filtered set with the SLA cutoff, not the page', async () => {
      mockPrisma.users_honors.count
        .mockResolvedValueOnce(120) // total
        .mockResolvedValueOnce(37); // late

      const result = await service.getPending('admin', 'honor', 2, 20);

      expect(result).toMatchObject({ total: 120, late_total: 37, page: 2 });
      const lateWhere = mockPrisma.users_honors.count.mock.calls[1][0].where;
      expect(lateWhere.submitted_at).toEqual({
        not: null,
        lte: evidenceOverdueCutoff(NOW),
      });
      expect(
        mockPrisma.users_honors.count.mock.calls[0][0].where.submitted_at,
      ).toEqual({
        not: null,
      });
    });

    it('sums late classes and honors in the combined list', async () => {
      mockPrisma.class_section_progress.count
        .mockResolvedValueOnce(5) // total classes
        .mockResolvedValueOnce(2); // late classes
      mockPrisma.users_honors.count
        .mockResolvedValueOnce(4)
        .mockResolvedValueOnce(1);

      const result = await service.getPending('admin');

      expect(result).toMatchObject({ total: 9, late_total: 3, data: [] });
    });

    it('searches member, class and module names in the database, ignoring accents and case', async () => {
      await service.getPending('admin', 'class', 1, 20, {
        q: '  Lucía  GUIA ',
      });

      // One SQL read per table, never the page in memory.
      const queries = mockPrisma.$queryRaw.mock.calls.map(
        ([query]: [{ sql: string; values: unknown[] }]) => query,
      );
      expect(queries).toHaveLength(3);
      for (const query of queries) {
        // Column folded with translate(), term folded in JS: both directions work.
        expect(query.sql).toContain('translate(');
        expect(query.sql).toContain('ILIKE');
        expect(query.values).toEqual(
          expect.arrayContaining(['%Lucia%', '%GUIA%']),
        );
      }
      expect(
        queries.some((query) => query.sql.includes('FROM class_modules c')),
      ).toBe(true);
      expect(mockPrisma.class_modules.findMany).not.toHaveBeenCalled();

      const classWhere =
        mockPrisma.class_section_progress.count.mock.calls[0][0].where;
      expect(classWhere.AND[0].OR).toEqual([
        { user_id: { in: ['u-class'] } },
        { class_id: { in: [5] } },
        { module_id: { in: [40] } },
      ]);
    });

    it('searches member and honor names for honors, and only the honor tables', async () => {
      await service.getPending('admin', 'honor', 1, 20, { q: 'Nudos' });

      expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(2);
      const honorWhere = mockPrisma.users_honors.count.mock.calls[0][0].where;
      expect(honorWhere.AND[0].OR).toEqual([
        { user_id: { in: ['u-honor'] } },
        { honor_id: { in: [77] } },
      ]);
    });

    it('folds the typed accents so «guía» and «guia» search the same text', async () => {
      await service.getPending('admin', 'honor', 1, 20, { q: 'guía' });
      await service.getPending('admin', 'honor', 1, 20, { q: 'guia' });

      const values = mockPrisma.$queryRaw.mock.calls.map(
        ([query]: [{ values: unknown[] }]) => query.values,
      );
      expect(values[0]).toEqual(values[2]);
      expect(values[0]).toContain('%guia%');
    });

    it('applies the same search to resolved decisions and class lookups by type', async () => {
      await service.getResolved('admin', {
        type: 'class',
        filters: { q: 'Módulo' },
      });
      const sqls = mockPrisma.$queryRaw.mock.calls.map(
        ([query]: [{ sql: string }]) => query.sql,
      );
      expect(sqls.some((sql) => sql.includes('FROM class_modules c'))).toBe(
        true,
      );
      expect(sqls.some((sql) => sql.includes('FROM honors c'))).toBe(false);
      expect(
        mockPrisma.class_section_progress.findMany.mock.calls[0][0].where.AND[0]
          .OR[2],
      ).toEqual({ module_id: { in: [40] } });
    });

    it('ignores a blank q and runs no search query', async () => {
      await service.getPending('admin', 'honor', 1, 20, { q: '   ' });

      expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
      expect(
        mockPrisma.users_honors.count.mock.calls[0][0].where.AND,
      ).toBeUndefined();
    });

    it('matches scope and club filters on the SAME active assignment, and uses them for the item club', async () => {
      mockCoordination.resolveCoordinatorLikeSectionScope.mockResolvedValue([
        12, 13,
      ]);
      mockPrisma.users_honors.findMany.mockResolvedValue([honorRow()]);
      mockPrisma.club_role_assignments.findMany.mockResolvedValue([
        orion('user-9'),
      ]);

      await service.getPending('coordinator', 'honor', 1, 20, {
        local_field_id: 4,
        club_id: 9,
        club_type_id: 2,
      });

      const expectedAssignment = {
        active: true,
        status: 'active',
        club_section_id: { in: [12, 13] },
        club_sections: {
          club_type_id: 2,
          main_club_id: 9,
          clubs: { local_field_id: 4 },
        },
      };
      const where = mockPrisma.users_honors.count.mock.calls[0][0].where;
      expect(where.users).toEqual({
        club_role_assignments: { some: expectedAssignment },
      });
      expect(
        mockPrisma.club_role_assignments.findMany.mock.calls[0][0].where,
      ).toEqual({ user_id: { in: ['user-9'] }, ...expectedAssignment });
    });

    it('filters without scope limit for a super-admin', async () => {
      await service.getPending('super', 'honor', 1, 20, { club_type_id: 3 });

      expect(
        mockPrisma.users_honors.count.mock.calls[0][0].where.users,
      ).toEqual({
        club_role_assignments: {
          some: {
            active: true,
            status: 'active',
            club_sections: { club_type_id: 3 },
          },
        },
      });
    });

    it('keeps the empty-scope fast path with filters (no reads, late_total 0)', async () => {
      mockCoordination.resolveCoordinatorLikeSectionScope.mockResolvedValue([]);

      const result = await service.getPending('coordinator', undefined, 1, 20, {
        q: 'x',
        club_id: 9,
      });

      expect(result).toEqual({
        data: [],
        total: 0,
        page: 1,
        limit: 20,
        late_total: 0,
      });
      expect(mockPrisma.class_modules.findMany).not.toHaveBeenCalled();
      expect(mockPrisma.users_honors.count).not.toHaveBeenCalled();
    });
  });

  describe('GET /summary (B2)', () => {
    it('counts pending, late and oldest per tab with the SLA cutoff and the scope', async () => {
      mockCoordination.resolveCoordinatorLikeSectionScope.mockResolvedValue([
        12,
      ]);
      mockPrisma.users_honors.count
        .mockResolvedValueOnce(6)
        .mockResolvedValueOnce(2);
      mockPrisma.users_honors.aggregate.mockResolvedValue({
        _min: { submitted_at: daysAgo(20) },
      });
      mockPrisma.class_section_progress.count
        .mockResolvedValueOnce(11)
        .mockResolvedValueOnce(4);
      mockPrisma.class_section_progress.aggregate.mockResolvedValue({
        _min: { submitted_at: daysAgo(9) },
      });
      mockProposals.countPendingOrNull.mockResolvedValue(3);

      const summary = await service.getSummary('coordinator');

      expect(summary.honor).toEqual({
        pending: 6,
        late: 2,
        oldest_submitted_at: daysAgo(20),
      });
      expect(summary.class).toEqual({
        pending: 11,
        late: 4,
        oldest_submitted_at: daysAgo(9),
      });
      expect(summary.instructor_proposals).toEqual({ pending: 3 });
      const honorWhere = mockPrisma.users_honors.count.mock.calls[0][0].where;
      expect(honorWhere).toMatchObject({
        validation_status: 'PENDING_REVIEW',
        submitted_at: { not: null },
        users: {
          club_role_assignments: {
            some: expect.objectContaining({ club_section_id: { in: [12] } }),
          },
        },
      });
      expect(
        mockPrisma.users_honors.count.mock.calls[1][0].where.submitted_at,
      ).toEqual({ not: null, lte: evidenceOverdueCutoff(NOW) });
    });

    it('shows instructor_proposals null when the actor is not a proposals reviewer', async () => {
      mockProposals.countPendingOrNull.mockResolvedValue(null);

      const summary = await service.getSummary('coordinator');

      expect(summary.instructor_proposals).toBeNull();
    });

    it('answers zeros without reading queues when the scope is empty (proposals still decided apart)', async () => {
      mockCoordination.resolveCoordinatorLikeSectionScope.mockResolvedValue([]);
      mockProposals.countPendingOrNull.mockResolvedValue(0);

      const summary = await service.getSummary('lf-director');

      expect(summary).toEqual({
        honor: { pending: 0, late: 0, oldest_submitted_at: null },
        class: { pending: 0, late: 0, oldest_submitted_at: null },
        instructor_proposals: { pending: 0 },
        filters: { local_fields: [], clubs: [] },
      });
      expect(mockPrisma.users_honors.count).not.toHaveBeenCalled();
      expect(mockPrisma.club_sections.findMany).not.toHaveBeenCalled();
    });

    it('builds the filter options from the sections with something pending, in one query', async () => {
      mockCoordination.resolveCoordinatorLikeSectionScope.mockResolvedValue([
        12, 13, 14,
      ]);
      const club = (
        id: number,
        name: string,
        fieldId: number,
        field: string,
      ) => ({
        club_id: id,
        name,
        local_field_id: fieldId,
        local_fields: { name: field },
      });
      mockPrisma.club_sections.findMany.mockResolvedValue([
        { club_type_id: 2, clubs: club(9, 'Orión', 4, 'Norte') },
        { club_type_id: 1, clubs: club(9, 'Orión', 4, 'Norte') },
        { club_type_id: 2, clubs: club(3, 'Alfa', 7, 'Sur') },
        { club_type_id: 2, clubs: null },
      ]);

      const { filters } = await service.getSummary('coordinator');

      expect(mockPrisma.club_sections.findMany).toHaveBeenCalledTimes(1);
      const { where } = mockPrisma.club_sections.findMany.mock.calls[0][0];
      expect(where.club_section_id).toEqual({ in: [12, 13, 14] });
      expect(where.club_role_assignments.some.users.OR).toHaveLength(2);
      expect(filters).toEqual({
        local_fields: [
          { id: 4, name: 'Norte' },
          { id: 7, name: 'Sur' },
        ],
        clubs: [
          { id: 3, name: 'Alfa', local_field_id: 7, club_type_ids: [2] },
          { id: 9, name: 'Orión', local_field_id: 4, club_type_ids: [1, 2] },
        ],
      });
    });

    it('does not limit sections for a super-admin', async () => {
      await service.getSummary('super');

      const { where } = mockPrisma.club_sections.findMany.mock.calls[0][0];
      expect(where).not.toHaveProperty('club_section_id');
    });
  });

  describe('GET /resolved (B3)', () => {
    const decidedHonor = (id: number, decidedDaysAgo: number, extra = {}) => ({
      user_honor_id: id,
      user_id: `user-${id}`,
      honor_id: 77,
      validation_status: 'APPROVED',
      validated_at: daysAgo(decidedDaysAgo),
      rejection_reason: null,
      users: {
        user_id: `user-${id}`,
        name: 'Alan',
        paternal_last_name: 'Turing',
      },
      honors: {
        honor_id: 77,
        name: 'Nudos',
        honor_image: 'https://cdn.example/nudos.png',
        honors_categories: { honor_category_id: 5, name: 'Habilidades' },
      },
      validator: { name: 'Rosa', paternal_last_name: 'Vega' },
      ...extra,
    });
    const decidedClass = (id: number, decidedDaysAgo: number, extra = {}) => ({
      section_progress_id: id,
      user_id: `user-c${id}`,
      class_id: 5,
      module_id: 12,
      section_id: 99,
      status: 'VALIDATED',
      validated_at: daysAgo(decidedDaysAgo),
      rejection_reason: null,
      users: {
        user_id: `user-c${id}`,
        name: 'Ana',
        paternal_last_name: 'Pérez',
      },
      classes: { class_id: 5, name: 'Amigo', asset_code: 'CQ-01' },
      validated_by_user: { name: 'Luis', paternal_last_name: 'Soto' },
      ...extra,
    });

    it('merges honors, classes and proposals newest first with who and when', async () => {
      mockProposals.isReviewer.mockResolvedValue(true);
      mockPrisma.users_honors.findMany.mockResolvedValue([
        decidedHonor(1, 5),
        decidedHonor(2, 1, {
          validation_status: 'REJECTED',
          rejection_reason: 'Falta evidencia',
        }),
      ]);
      mockPrisma.users_honors.count.mockResolvedValue(2);
      mockPrisma.class_section_progress.findMany.mockResolvedValue([
        decidedClass(7, 3),
        decidedClass(8, 20, {
          status: 'REJECTED',
          rejection_reason: 'Borrosa',
        }),
      ]);
      mockPrisma.class_section_progress.count.mockResolvedValue(2);
      mockPrisma.class_modules.findMany.mockResolvedValue([
        { module_id: 12, name: 'Crecimiento espiritual' },
      ]);
      mockPrisma.club_role_assignments.findMany.mockResolvedValue([
        orion('user-1'),
        orion('user-2'),
      ]);
      mockProposals.listResolved.mockResolvedValue({
        total: 1,
        items: [
          {
            row: {
              proposal_id: 'prop-1',
              status: 'APPROVED',
              reviewed_at: daysAgo(2),
              rejection_reason: null,
              reviewed_by: { name: 'Pedro', paternal_last_name: 'Ruiz' },
            },
            item: {
              member: {
                user_id: 'user-p',
                display_name: 'Marta Díaz',
                club: { id: 9, name: 'Club Orión' },
                club_type: { id: 2, name: 'Conquistadores' },
                local_field: { id: 4, name: 'Campo Norte' },
              },
              honor: {
                honor_id: 77,
                name: 'Nudos',
                honor_image: 'img.png',
                category: { honor_category_id: 5, name: 'Habilidades' },
              },
              current_instructor: null,
              proposed_instructor: { kind: 'EXTERNAL', display_name: 'Juan' },
            },
          },
        ],
      });

      const result = await service.getResolved('admin', { page: 1, limit: 20 });

      expect(result.total).toBe(5);
      expect(result.data.map((item) => `${item.kind}:${item.id}`)).toEqual([
        'honor:2', // 1 day ago
        'proposal:prop-1', // 2
        'class:7', // 3
        'honor:1', // 5
        'class:8', // 20
      ]);
      expect(result.data[0]).toMatchObject({
        decision: 'REJECTED',
        reason: 'Falta evidencia',
        decided_by_name: 'Rosa Vega',
        decided_at: daysAgo(1),
        what: 'Nudos',
        honor_image: 'https://cdn.example/nudos.png',
        honor_category: { id: 5, name: 'Habilidades' },
        member: { id: 'user-2', name: 'Alan Turing' },
        club: { id: 9, name: 'Club Orión' },
        club_type: { id: 2, name: 'Conquistadores' },
        local_field: { id: 4, name: 'Campo Norte' },
      });
      expect(result.data[1]).toMatchObject({
        kind: 'proposal',
        decision: 'APPROVED',
        decided_by_name: 'Pedro Ruiz',
        proposed_instructor: { kind: 'EXTERNAL', display_name: 'Juan' },
        club: { id: 9, name: 'Club Orión' },
      });
      expect(result.data[2]).toMatchObject({
        kind: 'class',
        decision: 'APPROVED',
        decided_by_name: 'Luis Soto',
        what: 'Amigo · Crecimiento espiritual',
        class_id: 5,
        class_asset_code: 'CQ-01',
        module_name: 'Crecimiento espiritual',
      });
      expect(result.data[4]).toMatchObject({
        decision: 'REJECTED',
        reason: 'Borrosa',
      });
    });

    it('reads only decisions of the last 30 days that a reviewer took (not imports)', async () => {
      await service.getResolved('admin', { type: 'honor' });

      const honorWhere =
        mockPrisma.users_honors.findMany.mock.calls[0][0].where;
      const since = new Date(NOW.getTime() - 30 * DAY);
      expect(honorWhere).toMatchObject({
        validation_status: { in: ['APPROVED', 'REJECTED'] },
        active: true,
        validated_by_id: { not: null },
        validated_at: { gte: since, gt: 'FIELD_REF_SUBMITTED_AT' },
      });
      expect(mockPrisma.users_honors.findMany.mock.calls[0][0].orderBy).toEqual(
        [{ validated_at: 'desc' }, { user_honor_id: 'asc' }],
      );
      // `type=honor` leaves the other sources alone.
      expect(mockPrisma.class_section_progress.findMany).not.toHaveBeenCalled();
      expect(mockProposals.isReviewer).not.toHaveBeenCalled();
      expect(mockProposals.listResolved).not.toHaveBeenCalled();
    });

    it('reads class decisions by validated_by/validated_at with VALIDATED or REJECTED, ignoring the investiture lock', async () => {
      await service.getResolved('admin', { type: 'class' });

      const where =
        mockPrisma.class_section_progress.findMany.mock.calls[0][0].where;
      expect(where).toMatchObject({
        status: { in: ['VALIDATED', 'REJECTED'] },
        validated_by_id: { not: null },
        validated_at: { gte: new Date(NOW.getTime() - 30 * DAY) },
      });
      expect(where).not.toHaveProperty('NOT');
    });

    it('never calls the proposals source for a non reviewer, and answers empty for type=proposal', async () => {
      mockProposals.isReviewer.mockResolvedValue(false);

      const mixed = await service.getResolved('coordinator', {});
      const only = await service.getResolved('coordinator', {
        type: 'proposal',
      });

      expect(mockProposals.listResolved).not.toHaveBeenCalled();
      expect(mixed.data).toEqual([]);
      expect(only).toEqual({ data: [], total: 0, page: 1, limit: 20 });
    });

    it('lists proposals for a reviewer even when the evidence scope is empty', async () => {
      mockCoordination.resolveCoordinatorLikeSectionScope.mockResolvedValue([]);
      mockProposals.isReviewer.mockResolvedValue(true);
      mockProposals.listResolved.mockResolvedValue({ total: 0, items: [] });

      await service.getResolved('lf-director', {});

      expect(mockPrisma.users_honors.findMany).not.toHaveBeenCalled();
      expect(mockPrisma.class_section_progress.findMany).not.toHaveBeenCalled();
      expect(mockProposals.listResolved).toHaveBeenCalledWith(
        'lf-director',
        expect.objectContaining({ skip: 0, take: 20 }),
      );
    });

    it('passes filters to every source and cuts the page from the merge', async () => {
      mockProposals.isReviewer.mockResolvedValue(true);
      mockPrisma.users_honors.findMany.mockResolvedValue([
        decidedHonor(1, 1),
        decidedHonor(2, 4),
      ]);
      mockPrisma.users_honors.count.mockResolvedValue(9);
      mockPrisma.class_section_progress.findMany.mockResolvedValue([
        decidedClass(3, 2),
        decidedClass(4, 3),
      ]);
      mockPrisma.class_section_progress.count.mockResolvedValue(8);
      mockProposals.listResolved.mockResolvedValue({ total: 0, items: [] });

      const result = await service.getResolved('admin', {
        page: 2,
        limit: 2,
        filters: { club_id: 9, q: 'ana' },
      });

      expect(mockPrisma.users_honors.findMany.mock.calls[0][0].take).toBe(4);
      expect(mockProposals.listResolved).toHaveBeenCalledWith(
        'admin',
        expect.objectContaining({
          skip: 0,
          take: 4,
          filters: { q: 'ana', club_id: 9 },
        }),
      );
      expect(
        mockPrisma.users_honors.findMany.mock.calls[0][0].where.users,
      ).toEqual({
        club_role_assignments: {
          some: expect.objectContaining({ club_sections: { main_club_id: 9 } }),
        },
      });
      // merged: honor1(1d), class3(2d) | class4(3d), honor2(4d)
      expect(result.data.map((item) => `${item.kind}:${item.id}`)).toEqual([
        'class:4',
        'honor:2',
      ]);
      expect(result.total).toBe(17);
      expect(result.page).toBe(2);
    });

    it('leaves decided_by_name null when the validator is gone', async () => {
      mockPrisma.users_honors.findMany.mockResolvedValue([
        decidedHonor(1, 1, { validator: null }),
      ]);

      const result = await service.getResolved('admin', { type: 'honor' });

      expect(result.data[0].decided_by_name).toBeNull();
    });
  });

  describe('counts shared with /review-queues/counts (B5)', () => {
    it('counts honors and classes apart with the evidence-review rule and scope', async () => {
      mockCoordination.resolveCoordinatorLikeSectionScope.mockResolvedValue([
        12,
      ]);
      mockPrisma.users_honors.count.mockResolvedValue(4);
      mockPrisma.class_section_progress.count.mockResolvedValue(9);

      await expect(service.countPendingHonors('c')).resolves.toBe(4);
      await expect(service.countPendingClasses('c')).resolves.toBe(9);

      expect(
        mockPrisma.users_honors.count.mock.calls[0][0].where,
      ).toMatchObject({
        validation_status: 'PENDING_REVIEW',
        active: true,
        submitted_at: { not: null },
      });
      expect(
        mockPrisma.class_section_progress.count.mock.calls[0][0].where,
      ).toMatchObject({ status: 'SUBMITTED', submitted_at: { not: null } });
    });

    it('returns zero / null with an empty scope and the oldest from the same where', async () => {
      mockCoordination.resolveCoordinatorLikeSectionScope.mockResolvedValue([]);
      await expect(service.countPendingHonors('c')).resolves.toBe(0);
      await expect(service.countPendingClasses('c')).resolves.toBe(0);
      await expect(service.oldestPendingHonors('c')).resolves.toBeNull();
      await expect(service.oldestPendingClasses('c')).resolves.toBeNull();
      expect(mockPrisma.users_honors.count).not.toHaveBeenCalled();

      mockCoordination.resolveCoordinatorLikeSectionScope.mockResolvedValue(
        undefined,
      );
      mockPrisma.users_honors.aggregate.mockResolvedValue({
        _min: { submitted_at: daysAgo(4) },
      });
      mockPrisma.class_section_progress.aggregate.mockResolvedValue({
        _min: { submitted_at: daysAgo(6) },
      });
      await expect(service.oldestPendingHonors('c')).resolves.toEqual(
        daysAgo(4),
      );
      await expect(service.oldestPendingClasses('c')).resolves.toEqual(
        daysAgo(6),
      );
    });
  });
});
