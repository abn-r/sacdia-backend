import { Test, TestingModule } from '@nestjs/testing';
import { AnnualRankingsController } from './annual-rankings.controller';
import { AnnualRankingsService } from './annual-rankings.service';
import { AnnualRankingTerritorySummaryService } from './annual-ranking-territory-summary.service';
import { JwtAuthGuard, PermissionsGuard } from '../../common/guards';
import type { ResolvedAuthorizationProfile } from '../../common/services/authorization-context.service';
import { AUTHORIZATION_RESOURCE_KEY } from '../../common/decorators/authorization-resource.decorator';

const authorizationProfile = {
  profile: { user_id: 'admin-1', local_field_id: 4 },
  authorization: {
    grants: { global_roles: [], club_assignments: [] },
    active_assignment: { assignment_id: null },
    effective: {
      permissions: ['rankings:read'],
      scope: { global: { local_field: { id: 4, name: 'Centro' } } },
    },
  },
} as ResolvedAuthorizationProfile;

describe('AnnualRankingsController', () => {
  let controller: AnnualRankingsController;
  let service: jest.Mocked<Pick<AnnualRankingsService, 'getLeaderboard'>>;

  const parent = { level: 'union', id: 3, name: 'Golfo', close_to_next: [] };
  const summary = {
    getSummary: jest.fn().mockResolvedValue({ data: [], parent }),
  };

  beforeEach(async () => {
    service = {
      getLeaderboard: jest.fn().mockResolvedValue({
        data: [],
        total: 0,
        without_evaluated_folder: [],
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AnnualRankingsController],
      providers: [
        { provide: AnnualRankingsService, useValue: service },
        {
          provide: AnnualRankingTerritorySummaryService,
          useValue: { getSummary: summary.getSummary },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: jest.fn().mockReturnValue(true) })
      .overrideGuard(PermissionsGuard)
      .useValue({ canActivate: jest.fn().mockReturnValue(true) })
      .compile();

    controller = module.get(AnnualRankingsController);
  });

  it('delegates annual leaderboard query to the service', async () => {
    const result = await controller.list(4, 1, 1, {
      authorizationProfile,
    });

    expect(result).toEqual({
      status: 'success',
      data: [],
      total: 0,
      without_evaluated_folder: [],
    });
    expect(service.getLeaderboard).toHaveBeenCalledWith(
      {
        localFieldId: 4,
        yearId: 1,
        clubTypeId: 1,
      },
      authorizationProfile,
    );
  });

  it('delegates territory summary and wraps the envelope', async () => {
    const result = await controller.territorySummaryList(3, 2, {
      authorizationProfile,
    });

    expect(result).toEqual({ status: 'success', data: [], parent });
    expect(summary.getSummary).toHaveBeenCalledWith(
      { unionId: 3, yearId: 2 },
      authorizationProfile,
    );
  });

  it('forwards local_field_id, club_type_id and scope to the summary', async () => {
    await controller.territorySummaryList(
      undefined,
      undefined,
      { authorizationProfile },
      31,
      2,
      'all',
    );

    expect(summary.getSummary).toHaveBeenCalledWith(
      {
        unionId: undefined,
        yearId: undefined,
        localFieldId: 31,
        clubTypeId: 2,
        scope: 'all',
      },
      authorizationProfile,
    );
  });

  it('binds union_id and local_field_id of territory-summary to the caller scope', () => {
    expect(
      Reflect.getMetadata(
        AUTHORIZATION_RESOURCE_KEY,
        AnnualRankingsController.prototype.territorySummaryList,
      ),
    ).toEqual({
      type: 'active_assignment',
      bind: [
        { kind: 'union', source: 'query', field: 'union_id', optional: true },
        {
          kind: 'local_field',
          source: 'query',
          field: 'local_field_id',
          optional: true,
        },
      ],
    });
  });
});
