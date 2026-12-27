import { ErrorCode } from '../common/errors/error-codes';
import {
  HonorValidationWorkflowService,
  REQUIRE_HONOR_COMPLETED_AT_ON_SUBMIT,
} from './honor-validation-workflow.service';

describe('HonorValidationWorkflowService', () => {
  const now = new Date('2026-06-01T12:00:00.000Z');

  const masterHonorsEvaluator = {
    evaluateUser: jest.fn(),
  };

  const mockPrisma = {
    users_honors: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    honor_requirements: { findMany: jest.fn() },
    user_honor_requirement_progress: { findMany: jest.fn() },
    requirement_evidence: { count: jest.fn() },
    evidence_files: { count: jest.fn() },
    validation_logs: { create: jest.fn() },
    club_role_assignments: { findFirst: jest.fn() },
    users_pr: { findUnique: jest.fn() },
    $transaction: jest.fn(async (callback) => callback(mockPrisma)),
  };

  const notifications = {
    sendToSectionRole: jest.fn(),
    notifySafe: jest.fn(),
  };

  const achievements = {
    emitEvent: jest.fn(),
  };

  let service: HonorValidationWorkflowService;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(now);
    jest.clearAllMocks();
    masterHonorsEvaluator.evaluateUser.mockResolvedValue([]);
    mockPrisma.club_role_assignments.findFirst.mockResolvedValue(null);
    mockPrisma.users_pr.findUnique.mockResolvedValue(null);
    service = new HonorValidationWorkflowService(
      mockPrisma as any,
      notifications as any,
      achievements as any,
      masterHonorsEvaluator as any,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  function honorRecord(overrides = {}) {
    return {
      user_honor_id: 10,
      user_id: 'user-1',
      honor_id: 20,
      active: true,
      validate: false,
      validation_status: 'PENDING_REVIEW',
      completion_mode: 'IN_APP',
      images: ['r2://image.jpg'],
      document: null,
      certificate: '',
      completed_at: new Date('2026-05-30T00:00:00.000Z'),
      submitted_at: null,
      validated_at: null,
      modified_at: new Date('2026-06-01T11:00:00.000Z'),
      honors: {
        honor_id: 20,
        name: 'Arte cristiano',
        honors_category_id: 1,
        club_type_id: 2,
      },
      ...overrides,
    };
  }

  it('blocks submit when completion mode is undecided', async () => {
    mockPrisma.users_honors.findUnique.mockResolvedValue(
      honorRecord({
        validation_status: 'IN_PROGRESS',
        completion_mode: 'UNDECIDED',
      }),
    );

    await expect(service.submitForReview(10, 'user-1')).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_HONOR_COMPLETION_MODE_REQUIRED,
    });
    expect(mockPrisma.honor_requirements.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.evidence_files.count).not.toHaveBeenCalled();
  });

  it('blocks external submit when completed format or general evidence is missing', async () => {
    mockPrisma.users_honors.findUnique.mockResolvedValue(
      honorRecord({
        validation_status: 'IN_PROGRESS',
        completion_mode: 'EXTERNAL',
        images: [],
        document: 'r2://completed-format.pdf',
        certificate: '',
      }),
    );
    mockPrisma.evidence_files.count.mockResolvedValue(0);

    await expect(service.submitForReview(10, 'user-1')).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_HONOR_MISSING_EVIDENCE,
    });
    expect(mockPrisma.honor_requirements.findMany).not.toHaveBeenCalled();
  });

  it('submits external honor with completed format and general evidence without checklist checks', async () => {
    mockPrisma.users_honors.findUnique.mockResolvedValue(
      honorRecord({
        validation_status: 'IN_PROGRESS',
        completion_mode: 'EXTERNAL',
        images: ['r2://general-evidence.jpg'],
        document: 'r2://completed-format.pdf',
      }),
    );
    mockPrisma.users_honors.update.mockResolvedValue(
      honorRecord({
        validation_status: 'PENDING_REVIEW',
        submitted_at: now,
        completion_mode: 'EXTERNAL',
      }),
    );

    await expect(service.submitForReview(10, 'user-1')).resolves.toMatchObject({
      user_honor_id: 10,
      validation_status: 'PENDING_REVIEW',
    });
    expect(mockPrisma.honor_requirements.findMany).not.toHaveBeenCalled();
  });

  it('blocks submit when required requirements are incomplete', async () => {
    mockPrisma.users_honors.findUnique.mockResolvedValue(
      honorRecord({
        validation_status: 'IN_PROGRESS',
        completion_mode: 'IN_APP',
      }),
    );
    mockPrisma.honor_requirements.findMany.mockResolvedValue([
      {
        requirement_id: 1,
        parent_id: null,
        is_choice_group: false,
        choice_min: null,
        requires_evidence: false,
      },
    ]);
    mockPrisma.user_honor_requirement_progress.findMany.mockResolvedValue([]);

    await expect(service.submitForReview(10, 'user-1')).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_HONOR_REQUIREMENTS_INCOMPLETE,
    });
  });

  it('submits eligible honor for review', async () => {
    mockPrisma.club_role_assignments.findFirst.mockResolvedValue({
      club_section_id: 99,
    });
    mockPrisma.users_honors.findUnique.mockResolvedValue(
      honorRecord({
        validation_status: 'IN_PROGRESS',
        completion_mode: 'IN_APP',
      }),
    );
    mockPrisma.honor_requirements.findMany.mockResolvedValue([]);
    mockPrisma.users_honors.update.mockResolvedValue(
      honorRecord({ validation_status: 'PENDING_REVIEW', submitted_at: now }),
    );

    await expect(service.submitForReview(10, 'user-1')).resolves.toMatchObject({
      user_honor_id: 10,
      validation_status: 'PENDING_REVIEW',
    });

    expect(mockPrisma.users_honors.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { user_honor_id: 10 },
        data: expect.objectContaining({
          validation_status: 'PENDING_REVIEW',
          submitted_at: now,
          rejection_reason: null,
        }),
      }),
    );
    expect(masterHonorsEvaluator.evaluateUser).not.toHaveBeenCalled();
    expect(notifications.sendToSectionRole).toHaveBeenCalledWith(
      99,
      ['coordinator', 'director'],
      'Especialidad lista para revisar',
      'Un miembro completó la especialidad «Arte cristiano» y espera revisión',
      {
        type: 'validation',
        entity_type: 'honor',
        entity_id: '10',
      },
      'validation:honor_submitted',
      'user-1',
    );
  });

  it('answers 404 for an honor owned by someone else, same as a missing one', async () => {
    mockPrisma.users_honors.findUnique.mockResolvedValue(
      honorRecord({ user_id: 'user-2' }),
    );

    await expect(service.submitForReview(10, 'user-1')).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_USER_HONOR_NOT_FOUND,
      status: 404,
    });
    expect(mockPrisma.users_honors.update).not.toHaveBeenCalled();
  });

  it('writes the submission log action in upper case', async () => {
    mockPrisma.users_honors.findUnique.mockResolvedValue(
      honorRecord({
        validation_status: 'IN_PROGRESS',
        completion_mode: 'IN_APP',
      }),
    );
    mockPrisma.honor_requirements.findMany.mockResolvedValue([]);
    mockPrisma.users_honors.update.mockResolvedValue(
      honorRecord({ validation_status: 'PENDING_REVIEW', submitted_at: now }),
    );

    await service.submitForReview(10, 'user-1');

    expect(mockPrisma.validation_logs.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'SUBMITTED' }),
    });
  });

  it('notifies the section of the active context before any other assignment', async () => {
    mockPrisma.users_pr.findUnique.mockResolvedValue({
      active_club_assignment_id: 'assignment-7',
    });
    mockPrisma.club_role_assignments.findFirst.mockResolvedValueOnce({
      club_section_id: 55,
    });
    mockPrisma.users_honors.findUnique.mockResolvedValue(
      honorRecord({
        validation_status: 'IN_PROGRESS',
        completion_mode: 'IN_APP',
      }),
    );
    mockPrisma.honor_requirements.findMany.mockResolvedValue([]);
    mockPrisma.users_honors.update.mockResolvedValue(
      honorRecord({ validation_status: 'PENDING_REVIEW', submitted_at: now }),
    );

    await service.submitForReview(10, 'user-1');

    expect(mockPrisma.club_role_assignments.findFirst).toHaveBeenCalledTimes(1);
    expect(mockPrisma.club_role_assignments.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          assignment_id: 'assignment-7',
          status: 'active',
        }),
      }),
    );
    expect(notifications.sendToSectionRole).toHaveBeenCalledWith(
      55,
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      'validation:honor_submitted',
      'user-1',
    );
  });

  it('falls back to the most recent active assignment when there is no active context', async () => {
    mockPrisma.club_role_assignments.findFirst.mockResolvedValue({
      club_section_id: 99,
    });
    mockPrisma.users_honors.findUnique.mockResolvedValue(
      honorRecord({
        validation_status: 'IN_PROGRESS',
        completion_mode: 'IN_APP',
      }),
    );
    mockPrisma.honor_requirements.findMany.mockResolvedValue([]);
    mockPrisma.users_honors.update.mockResolvedValue(
      honorRecord({ validation_status: 'PENDING_REVIEW', submitted_at: now }),
    );

    await service.submitForReview(10, 'user-1');

    expect(mockPrisma.club_role_assignments.findFirst).toHaveBeenCalledWith({
      where: { user_id: 'user-1', active: true, status: 'active' },
      orderBy: [{ start_date: 'desc' }, { assignment_id: 'desc' }],
      select: { club_section_id: true },
    });
  });

  it('respects in-app choice groups when enough child requirements are completed', async () => {
    mockPrisma.users_honors.findUnique.mockResolvedValue(
      honorRecord({
        validation_status: 'IN_PROGRESS',
        completion_mode: 'IN_APP',
      }),
    );
    mockPrisma.honor_requirements.findMany.mockResolvedValue([
      {
        requirement_id: 1,
        parent_id: null,
        is_choice_group: true,
        choice_min: 2,
        requires_evidence: false,
      },
      {
        requirement_id: 2,
        parent_id: 1,
        is_choice_group: false,
        choice_min: null,
        requires_evidence: false,
      },
      {
        requirement_id: 3,
        parent_id: 1,
        is_choice_group: false,
        choice_min: null,
        requires_evidence: false,
      },
      {
        requirement_id: 4,
        parent_id: 1,
        is_choice_group: false,
        choice_min: null,
        requires_evidence: false,
      },
    ]);
    mockPrisma.user_honor_requirement_progress.findMany.mockResolvedValue([
      { requirement_id: 2, requirement_evidence: [] },
      { requirement_id: 3, requirement_evidence: [] },
    ]);
    mockPrisma.users_honors.update.mockResolvedValue(
      honorRecord({ validation_status: 'PENDING_REVIEW', submitted_at: now }),
    );

    await expect(service.submitForReview(10, 'user-1')).resolves.toMatchObject({
      user_honor_id: 10,
      validation_status: 'PENDING_REVIEW',
    });
  });

  describe('a "choose N" group with no sub-items (catalog mistake)', () => {
    beforeEach(() => {
      mockPrisma.users_honors.findUnique.mockResolvedValue(
        honorRecord({
          validation_status: 'IN_PROGRESS',
          completion_mode: 'IN_APP',
        }),
      );
      mockPrisma.honor_requirements.findMany.mockResolvedValue([
        {
          requirement_id: 1,
          parent_id: null,
          is_choice_group: true,
          choice_min: 3,
          requires_evidence: false,
        },
      ]);
    });

    it('is satisfied by its own completed row', async () => {
      mockPrisma.user_honor_requirement_progress.findMany.mockResolvedValue([
        { requirement_id: 1, requirement_evidence: [] },
      ]);
      mockPrisma.users_honors.update.mockResolvedValue(
        honorRecord({ validation_status: 'PENDING_REVIEW', submitted_at: now }),
      );

      await expect(
        service.submitForReview(10, 'user-1'),
      ).resolves.toMatchObject({ validation_status: 'PENDING_REVIEW' });
    });

    it('is still pending without a completed row', async () => {
      mockPrisma.user_honor_requirement_progress.findMany.mockResolvedValue([]);

      await expect(service.submitForReview(10, 'user-1')).rejects.toMatchObject(
        { code: ErrorCode.VALIDATION_HONOR_REQUIREMENTS_INCOMPLETE },
      );
    });
  });

  it('requires active requirement evidence for in-app requirements that require evidence', async () => {
    mockPrisma.users_honors.findUnique.mockResolvedValue(
      honorRecord({
        validation_status: 'IN_PROGRESS',
        completion_mode: 'IN_APP',
      }),
    );
    mockPrisma.honor_requirements.findMany.mockResolvedValue([
      {
        requirement_id: 1,
        parent_id: null,
        is_choice_group: false,
        choice_min: null,
        requires_evidence: true,
      },
    ]);
    mockPrisma.user_honor_requirement_progress.findMany.mockResolvedValue([
      { requirement_id: 1, requirement_evidence: [] },
    ]);

    await expect(service.submitForReview(10, 'user-1')).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_HONOR_MISSING_EVIDENCE,
    });
  });

  it('blocks rejected honor resubmit when there are no changes after rejection', async () => {
    const rejectionTime = new Date('2026-06-01T11:30:00.000Z');
    mockPrisma.users_honors.findUnique.mockResolvedValue(
      honorRecord({
        validation_status: 'REJECTED',
        completion_mode: 'IN_APP',
        validated_at: rejectionTime,
        modified_at: rejectionTime,
      }),
    );
    mockPrisma.honor_requirements.findMany.mockResolvedValue([]);

    await expect(service.submitForReview(10, 'user-1')).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_HONOR_NO_CHANGES_AFTER_REJECTION,
    });
  });

  it('allows rejected honor resubmit after user changes', async () => {
    mockPrisma.users_honors.findUnique.mockResolvedValue(
      honorRecord({
        validation_status: 'REJECTED',
        completion_mode: 'IN_APP',
        validated_at: new Date('2026-06-01T11:00:00.000Z'),
        modified_at: new Date('2026-06-01T11:30:00.000Z'),
      }),
    );
    mockPrisma.honor_requirements.findMany.mockResolvedValue([]);
    mockPrisma.users_honors.update.mockResolvedValue(
      honorRecord({ validation_status: 'PENDING_REVIEW', submitted_at: now }),
    );

    await expect(service.submitForReview(10, 'user-1')).resolves.toMatchObject({
      user_honor_id: 10,
      validation_status: 'PENDING_REVIEW',
    });
    expect(masterHonorsEvaluator.evaluateUser).not.toHaveBeenCalled();
  });

  describe('completed_at on submit (M5)', () => {
    function inProgress(overrides = {}) {
      return honorRecord({
        validation_status: 'IN_PROGRESS',
        completion_mode: 'EXTERNAL',
        images: ['r2://general-evidence.jpg'],
        document: 'r2://completed-format.pdf',
        ...overrides,
      });
    }

    it('keeps completed_at optional on submit until the app captures it', () => {
      expect(REQUIRE_HONOR_COMPLETED_AT_ON_SUBMIT).toBe(false);
    });

    it('does not reject an IN_PROGRESS honor for a missing completed_at', async () => {
      mockPrisma.users_honors.findUnique.mockResolvedValue(
        inProgress({ completed_at: null }),
      );
      mockPrisma.users_honors.update.mockResolvedValue(
        honorRecord({ validation_status: 'PENDING_REVIEW', submitted_at: now }),
      );

      const outcome = await service
        .submitForReview(10, 'user-1')
        .catch((error: unknown) => error);

      expect(outcome).not.toMatchObject({
        code: ErrorCode.VALIDATION_HONOR_COMPLETED_AT_REQUIRED,
      });
    });

    it('reports missing evidence before the missing completion date', async () => {
      mockPrisma.users_honors.findUnique.mockResolvedValue(
        inProgress({ images: [], document: null, completed_at: null }),
      );
      mockPrisma.evidence_files.count.mockResolvedValue(0);

      await expect(service.submitForReview(10, 'user-1')).rejects.toMatchObject(
        {
          code: ErrorCode.VALIDATION_HONOR_MISSING_EVIDENCE,
        },
      );
    });

    it('re-checks the range of the stored date', async () => {
      mockPrisma.users_honors.findUnique.mockResolvedValue(
        inProgress({ completed_at: new Date('1959-12-31T00:00:00.000Z') }),
      );
      await expect(service.submitForReview(10, 'user-1')).rejects.toMatchObject(
        { code: ErrorCode.HONOR_DATE_TOO_OLD },
      );

      mockPrisma.users_honors.findUnique.mockResolvedValue(
        inProgress({ completed_at: new Date('2026-06-02T00:00:00.000Z') }),
      );
      await expect(service.submitForReview(10, 'user-1')).rejects.toMatchObject(
        { code: ErrorCode.HONOR_DATE_IN_FUTURE },
      );
      expect(mockPrisma.users_honors.update).not.toHaveBeenCalled();
    });

    it('accepts the 1960-01-01 boundary and today, with no instructor (D1)', async () => {
      for (const completed_at of [
        new Date('1960-01-01T00:00:00.000Z'),
        new Date('2026-06-01T00:00:00.000Z'),
      ]) {
        mockPrisma.users_honors.findUnique.mockResolvedValue(
          inProgress({ completed_at, instructor_user_id: null }),
        );
        mockPrisma.users_honors.update.mockResolvedValue(
          honorRecord({ validation_status: 'PENDING_REVIEW' }),
        );
        await expect(
          service.submitForReview(10, 'user-1'),
        ).resolves.toMatchObject({ validation_status: 'PENDING_REVIEW' });
      }
    });
  });

  it('approves only pending honors and keeps validate in sync', async () => {
    mockPrisma.users_honors.findUnique.mockResolvedValue(honorRecord());
    mockPrisma.users_honors.update.mockResolvedValue(
      honorRecord({ validation_status: 'APPROVED', validate: true }),
    );

    await expect(service.approve(10, 'reviewer-1', 'ok')).resolves.toEqual({
      id: 10,
      type: 'honor',
      status: 'APPROVED',
    });

    expect(mockPrisma.users_honors.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          validation_status: 'APPROVED',
          validate: true,
          validated_by_id: 'reviewer-1',
          rejection_reason: null,
        }),
      }),
    );
    expect(masterHonorsEvaluator.evaluateUser).toHaveBeenCalledWith('user-1');
    expect(notifications.notifySafe).toHaveBeenCalledWith(
      'user-1',
      '¡Tu especialidad fue aprobada!',
      'La especialidad «Arte cristiano» ya quedó validada. ¡Buen trabajo!',
      {
        type: 'validation',
        entity_type: 'honor',
        entity_id: '10',
        action: 'approved',
      },
      'validation:honor_approved',
    );
  });

  it('rejects only pending honors and clears validate', async () => {
    mockPrisma.users_honors.findUnique.mockResolvedValue(honorRecord());
    mockPrisma.users_honors.update.mockResolvedValue(
      honorRecord({ validation_status: 'REJECTED', validate: false }),
    );

    await expect(
      service.reject(10, 'reviewer-1', 'Falta evidencia'),
    ).resolves.toEqual({
      id: 10,
      type: 'honor',
      status: 'REJECTED',
    });

    expect(mockPrisma.users_honors.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          validation_status: 'REJECTED',
          validate: false,
          rejection_reason: 'Falta evidencia',
        }),
      }),
    );
    expect(masterHonorsEvaluator.evaluateUser).toHaveBeenCalledWith('user-1');
    expect(notifications.notifySafe).toHaveBeenCalledWith(
      'user-1',
      'Tu especialidad necesita ajustes',
      'La especialidad «Arte cristiano» necesita ajustes: Falta evidencia',
      {
        type: 'validation',
        entity_type: 'honor',
        entity_id: '10',
        action: 'rejected',
      },
      'validation:honor_rejected',
    );
  });

  it('does not fail validation workflow when master honors evaluation fails on approve', async () => {
    mockPrisma.users_honors.findUnique.mockResolvedValue(honorRecord());
    mockPrisma.users_honors.update.mockResolvedValue(
      honorRecord({ validation_status: 'APPROVED', validate: true }),
    );
    masterHonorsEvaluator.evaluateUser.mockRejectedValue(
      new Error('evaluator unavailable'),
    );
    const warnSpy = jest.spyOn((service as any).logger, 'warn');

    await expect(service.approve(10, 'reviewer-1', 'ok')).resolves.toEqual({
      id: 10,
      type: 'honor',
      status: 'APPROVED',
    });

    expect(masterHonorsEvaluator.evaluateUser).toHaveBeenCalledWith('user-1');
    expect(warnSpy).toHaveBeenCalled();
  });

  it('does not fail validation workflow when master honors evaluation fails on reject', async () => {
    mockPrisma.users_honors.findUnique.mockResolvedValue(honorRecord());
    mockPrisma.users_honors.update.mockResolvedValue(
      honorRecord({ validation_status: 'REJECTED', validate: false }),
    );
    masterHonorsEvaluator.evaluateUser.mockRejectedValue(
      new Error('evaluator unavailable'),
    );
    const warnSpy = jest.spyOn((service as any).logger, 'warn');

    await expect(
      service.reject(10, 'reviewer-1', 'Falta evidencia'),
    ).resolves.toEqual({
      id: 10,
      type: 'honor',
      status: 'REJECTED',
    });

    expect(masterHonorsEvaluator.evaluateUser).toHaveBeenCalledWith('user-1');
    expect(warnSpy).toHaveBeenCalled();
  });
});
