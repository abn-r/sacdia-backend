import { AUTHORIZATION_RESOURCE_KEY } from '../common/decorators/authorization-resource.decorator';
import { PERMISSIONS_KEY } from '../common/decorators/permissions.decorator';
import { SKIP_PERMISSIONS_KEY } from '../common/decorators/skip-permissions.decorator';
import { CamporeeScoringController } from './camporee-scoring.controller';

describe('CamporeeScoringController', () => {
  let service: any;
  let controller: CamporeeScoringController;
  const req = { user: { sub: '11111111-1111-4111-8111-111111111111' } };

  beforeEach(() => {
    service = {
      getEventRubrics: jest.fn().mockResolvedValue({
        rubrics: [{ camporee_event_rubric_id: 1 }],
        min_points: 20,
        scoring_opens_at: null,
      }),
      replaceEventRubrics: jest
        .fn()
        .mockResolvedValue([{ camporee_event_rubric_id: 1 }]),
      listCamporeeJudges: jest.fn().mockResolvedValue([]),
      listCamporeeJudgeCandidates: jest
        .fn()
        .mockResolvedValue([{ user_id: 'u1' }]),
      addJudgeToCamporee: jest
        .fn()
        .mockResolvedValue({ camporee_judge_id: 'j1' }),
      updateCamporeeJudge: jest
        .fn()
        .mockResolvedValue({ camporee_judge_id: 'j1', notes: 'Actualizadas' }),
      deactivateCamporeeJudge: jest.fn().mockResolvedValue({
        camporee_judge_id: 'j1',
        status: 'inactive',
        active: false,
      }),
      listEventJudgeAssignments: jest.fn().mockResolvedValue([]),
      assignJudgeToSection: jest
        .fn()
        .mockResolvedValue({ camporee_event_judge_assignment_id: 'a1' }),
      updateJudgeAssignment: jest
        .fn()
        .mockResolvedValue({ camporee_event_judge_assignment_id: 'a1' }),
      deactivateJudgeAssignment: jest.fn().mockResolvedValue({
        camporee_event_judge_assignment_id: 'a1',
        active: false,
      }),
      getScoringTargets: jest.fn().mockResolvedValue([]),
      submitScore: jest
        .fn()
        .mockResolvedValue({ camporee_event_section_result_id: 'r1' }),
      getOfficialScore: jest.fn().mockResolvedValue(null),
      getCamporeeLeaderboard: jest.fn().mockResolvedValue({ rows: [] }),
      getMyJudgeAssignments: jest.fn().mockResolvedValue([]),
    };
    controller = new CamporeeScoringController(service);
  });

  it('returns event rubrics through service authorization', async () => {
    await expect(controller.getEventRubrics(1, req)).resolves.toEqual({
      status: 'success',
      data: [{ camporee_event_rubric_id: 1 }],
      min_points: 20,
      scoring_opens_at: null,
    });
    expect(service.getEventRubrics).toHaveBeenCalledWith(1, req.user.sub);
  });

  it('returns the official score or null through service authorization', async () => {
    service.getOfficialScore.mockResolvedValue({
      evaluator_name: 'Ana López',
      total_awarded_points: 40,
    });

    await expect(controller.getOfficialScore(3, 164, req)).resolves.toEqual({
      status: 'success',
      data: { evaluator_name: 'Ana López', total_awarded_points: 40 },
    });
    expect(service.getOfficialScore).toHaveBeenCalledWith(3, 164, req.user.sub);
  });

  it('lets assigned judges reach rubric, target and score handlers without catalog perms', () => {
    for (const handler of [
      CamporeeScoringController.prototype.getEventRubrics,
      CamporeeScoringController.prototype.getScoringTargets,
      CamporeeScoringController.prototype.getOfficialScore,
      CamporeeScoringController.prototype.submitScore,
    ]) {
      expect(Reflect.getMetadata(SKIP_PERMISSIONS_KEY, handler)).toBe(true);
      expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toBeUndefined();
    }
  });

  it('replaces rubrics for an event', async () => {
    const dto = {
      scoring_enabled: true,
      items: [{ title: 'A', max_points: 100 }],
    };
    await controller.replaceEventRubrics(1, dto, req);
    expect(service.replaceEventRubrics).toHaveBeenCalledWith(
      1,
      dto,
      req.user.sub,
    );
  });

  it('forwards the optional Idempotency-Key header when submitting a score', async () => {
    const dto = {
      items: [{ camporee_event_rubric_id: 1, awarded_points: 100 }],
    };
    const idempotencyKey = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    await controller.submitScore(1, 7, dto, req, idempotencyKey);
    expect(service.submitScore).toHaveBeenCalledWith(
      1,
      7,
      dto,
      req.user.sub,
      idempotencyKey,
    );
  });

  it('rejects an invalid Idempotency-Key header before calling the service', async () => {
    const dto = {
      items: [{ camporee_event_rubric_id: 1, awarded_points: 100 }],
    };

    await expect(
      controller.submitScore(1, 7, dto, req, 'not-a-uuid'),
    ).rejects.toMatchObject({ status: 400 });
    expect(service.submitScore).not.toHaveBeenCalled();
  });

  it('lists eligible local camporee judge candidates', async () => {
    await expect(controller.listLocalJudgeCandidates(10)).resolves.toEqual({
      status: 'success',
      data: [{ user_id: 'u1' }],
    });
    expect(service.listCamporeeJudgeCandidates).toHaveBeenCalledWith({
      type: 'local',
      camporeeId: 10,
    });
  });

  it('lists eligible union camporee judge candidates', async () => {
    await controller.listUnionJudgeCandidates(20);
    expect(service.listCamporeeJudgeCandidates).toHaveBeenCalledWith({
      type: 'union',
      camporeeId: 20,
    });
  });

  it('lists current judge assignments', async () => {
    await controller.getMyJudgeAssignments(req);
    expect(service.getMyJudgeAssignments).toHaveBeenCalledWith(req.user.sub);
  });

  it('protects camporee judge mutations with update permission and service-resolved scope', () => {
    for (const handler of [
      CamporeeScoringController.prototype.updateCamporeeJudge,
      CamporeeScoringController.prototype.deactivateCamporeeJudge,
    ]) {
      expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toEqual({
        permissions: ['camporee_events:update'],
        mode: 'all',
      });
      expect(Reflect.getMetadata(AUTHORIZATION_RESOURCE_KEY, handler)).toEqual({
        type: 'active_assignment',
      });
    }
  });

  it('updates a camporee judge', async () => {
    const dto = { notes: 'Actualizadas' };

    await expect(
      controller.updateCamporeeJudge(
        '77777777-7777-4777-8777-777777777777',
        dto,
        req,
      ),
    ).resolves.toEqual({
      status: 'success',
      data: { camporee_judge_id: 'j1', notes: 'Actualizadas' },
    });
    expect(service.updateCamporeeJudge).toHaveBeenCalledWith(
      '77777777-7777-4777-8777-777777777777',
      dto,
      req.user.sub,
    );
  });

  it('soft-deactivates a camporee judge', async () => {
    await expect(
      controller.deactivateCamporeeJudge(
        '77777777-7777-4777-8777-777777777777',
        req,
      ),
    ).resolves.toEqual({
      status: 'success',
      data: {
        camporee_judge_id: 'j1',
        status: 'inactive',
        active: false,
      },
    });
    expect(service.deactivateCamporeeJudge).toHaveBeenCalledWith(
      '77777777-7777-4777-8777-777777777777',
      req.user.sub,
    );
  });
});
