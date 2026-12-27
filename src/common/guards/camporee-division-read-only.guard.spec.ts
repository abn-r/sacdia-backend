import { GUARDS_METADATA } from '@nestjs/common/constants';

import { CamporeeEventsController } from '../../camporee-events/camporee-events.controller';
import { CamporeeScoringController } from '../../camporee-scoring/camporee-scoring.controller';
import { CamporeesController } from '../../camporees/camporees.controller';
import { ErrorCode } from '../errors/error-codes';
import {
  CamporeeDivisionClubRouteGuard,
  CamporeeDivisionReadOnlyGuard,
} from './camporee-division-read-only.guard';

const run = (method: string, roles: string[], path = '/camporees/:id') =>
  new CamporeeDivisionReadOnlyGuard().canActivate({
    switchToHttp: () => ({
      getRequest: () => ({
        method,
        route: { path },
        authorization: {
          grants: { global_roles: roles.map((role_name) => ({ role_name })) },
        },
      }),
    }),
  } as never);

describe('CamporeeDivisionReadOnlyGuard', () => {
  it.each(['director-dia', 'assistant-dia'])('stops %s writing', (role) => {
    expect(() => run('PATCH', [role], '/camporees/union/:id')).toThrow(
      expect.objectContaining({ code: ErrorCode.CAMPOREE_UNION_ACCESS_DENIED }),
    );
    expect(() => run('POST', [role])).toThrow(
      expect.objectContaining({
        code: ErrorCode.CAMPOREE_LOCAL_FIELD_ACCESS_DENIED,
      }),
    );
  });

  it('keeps division reads', () => {
    expect(run('GET', ['director-dia'])).toBe(true);
  });

  it.each(['director-union', 'director-lf', 'admin', 'super-admin'])(
    'lets %s write',
    (role) => {
      expect(run('POST', [role])).toBe(true);
    },
  );

  it('closes the scoring setup but not the score an assigned judge submits', () => {
    const guards = (target: object) =>
      Reflect.getMetadata(GUARDS_METADATA, target) ?? [];
    const scoring = CamporeeScoringController.prototype;
    for (const handler of [
      'replaceEventRubrics',
      'addLocalJudge',
      'addUnionJudge',
      'updateCamporeeJudge',
      'deactivateCamporeeJudge',
      'assignJudgeToSection',
      'updateJudgeAssignment',
      'deactivateJudgeAssignment',
    ] as const) {
      expect(guards(scoring[handler])).toContain(CamporeeDivisionReadOnlyGuard);
    }
    expect(guards(scoring.submitScore)).not.toContain(
      CamporeeDivisionReadOnlyGuard,
    );
    expect(guards(CamporeeScoringController)).not.toContain(
      CamporeeDivisionReadOnlyGuard,
    );
  });

  it('covers camporee writes and event writes', () => {
    const guards = (target: object) =>
      Reflect.getMetadata(GUARDS_METADATA, target) ?? [];
    for (const handler of [
      'create',
      'update',
      'remove',
      'createUnion',
      'updateUnion',
      'removeUnion',
    ] as const) {
      expect(guards(CamporeesController.prototype[handler])).toContain(
        CamporeeDivisionReadOnlyGuard,
      );
    }
    expect(guards(CamporeeEventsController)).toContain(
      CamporeeDivisionReadOnlyGuard,
    );
  });
});

describe('CamporeeDivisionClubRouteGuard', () => {
  const runShared = (roles: string[], clubAssignments: object[]) =>
    new CamporeeDivisionClubRouteGuard().canActivate({
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'DELETE',
          route: { path: '/camporees/:camporeeId/clubs/:camporeeClubId' },
          authorization: {
            grants: {
              global_roles: roles.map((role_name) => ({ role_name })),
              club_assignments: clubAssignments,
            },
          },
        }),
      }),
    } as never);

  it('stops a division leader without a club role', () => {
    expect(() => runShared(['director-dia'], [])).toThrow(
      expect.objectContaining({
        code: ErrorCode.CAMPOREE_LOCAL_FIELD_ACCESS_DENIED,
      }),
    );
  });

  it('lets club roles and field leadership through', () => {
    expect(runShared([], [{ assignment_id: 'a' }])).toBe(true);
    expect(runShared(['director-dia'], [{ assignment_id: 'a' }])).toBe(true);
    expect(runShared(['director-lf'], [])).toBe(true);
  });

  it('covers registration and payment writes', () => {
    for (const handler of [
      'cancelClubEnrollment',
      'cancelUnionClubEnrollment',
    ] as const) {
      expect(
        Reflect.getMetadata(
          GUARDS_METADATA,
          CamporeesController.prototype[handler],
        ),
      ).toContain(CamporeeDivisionClubRouteGuard);
    }
  });
});
