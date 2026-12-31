import { Test } from '@nestjs/testing';
import { CamporeesService } from './camporees.service';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AchievementsService } from '../achievements/achievements.service';
import { FILE_STORAGE_SERVICE } from '../common/services/file-storage.service';
import { FieldPaymentOrdersFlagService } from '../field-payment-orders/field-payment-orders-flag.service';
import { CAMPOREE_LIFECYCLE_NOW, CamporeeLifecyclePolicy } from './policies';

/** Fixed clock: 2026-07-05 12:00 UTC (07:00 in America/Mexico_City). */
const NOW = new Date('2026-07-05T12:00:00.000Z');

const base = {
  timezone: 'America/Mexico_City',
  timezone_verified_at: new Date('2026-06-01T00:00:00Z'),
  club_registration_opens_at: null,
  club_registration_deadline: null,
  club_registration_closed_at: null,
};

const rows: Array<[string, Record<string, unknown>]> = [
  [
    'preparation',
    {
      ...base,
      start_date: new Date('2026-07-20'),
      end_date: new Date('2026-07-22'),
      club_registration_opens_at: new Date('2026-07-10T00:00:00Z'),
    },
  ],
  [
    'registration_open',
    {
      ...base,
      start_date: new Date('2026-07-20'),
      end_date: new Date('2026-07-22'),
      club_registration_opens_at: new Date('2026-07-01T00:00:00Z'),
      club_registration_deadline: new Date('2026-07-15T00:00:00Z'),
    },
  ],
  [
    'registration_closed',
    {
      ...base,
      start_date: new Date('2026-07-20'),
      end_date: new Date('2026-07-22'),
      club_registration_closed_at: new Date('2026-07-02T00:00:00Z'),
    },
  ],
  [
    'in_progress',
    {
      ...base,
      start_date: new Date('2026-07-04'),
      end_date: new Date('2026-07-06'),
    },
  ],
  [
    'finished',
    {
      ...base,
      start_date: new Date('2026-06-01'),
      end_date: new Date('2026-06-03'),
    },
  ],
];

describe('CamporeesService phase exposure', () => {
  let service: CamporeesService;
  const prisma: any = {
    local_camporees: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      count: jest.fn(),
    },
    camporee_clubs: { groupBy: jest.fn().mockResolvedValue([]) },
    camporee_members: { groupBy: jest.fn().mockResolvedValue([]) },
    camporee_payments: { findMany: jest.fn().mockResolvedValue([]) },
    union_camporees: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      count: jest.fn(),
    },
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({
      providers: [
        CamporeesService,
        CamporeeLifecyclePolicy,
        { provide: CAMPOREE_LIFECYCLE_NOW, useValue: () => NOW },
        { provide: PrismaService, useValue: prisma },
        { provide: FILE_STORAGE_SERVICE, useValue: {} },
        { provide: NotificationsService, useValue: {} },
        { provide: AchievementsService, useValue: {} },
        { provide: FieldPaymentOrdersFlagService, useValue: {} },
      ],
    }).compile();
    service = module.get(CamporeesService);
  });

  it.each(rows)('local findOne reports %s', async (phase, row) => {
    prisma.local_camporees.findUnique.mockResolvedValue({
      local_camporee_id: 1,
      ...row,
    });
    expect((await service.findOne(1)).phase).toBe(phase);
  });

  it('local findAll reports the phase of every row', async () => {
    prisma.local_camporees.findMany.mockResolvedValue(
      rows.map(([, row], i) => ({ local_camporee_id: i, ...row })),
    );
    prisma.local_camporees.count.mockResolvedValue(rows.length);
    const result = await service.findAll({});
    expect(result.data.map((r: any) => r.phase)).toEqual(
      rows.map(([phase]) => phase),
    );
  });

  it.each(rows)('union findOneUnion reports %s', async (phase, row) => {
    prisma.union_camporees.findUnique.mockResolvedValue({
      union_camporee_id: 1,
      ...row,
    });
    expect((await service.findOneUnion(1)).phase).toBe(phase);
  });

  it('union findAllUnion reports the phase of every row', async () => {
    prisma.union_camporees.findMany.mockResolvedValue(
      rows.map(([, row], i) => ({ union_camporee_id: i, ...row })),
    );
    prisma.union_camporees.count.mockResolvedValue(rows.length);
    const result = await service.findAllUnion({});
    expect(result.data.map((r: any) => r.phase)).toEqual(
      rows.map(([phase]) => phase),
    );
  });

  it('exposes club_registration_opens_at in list and detail rows', async () => {
    const row = { ...rows[1][1], local_camporee_id: 1 };
    prisma.local_camporees.findUnique.mockResolvedValue(row);
    prisma.local_camporees.findMany.mockResolvedValue([row]);
    prisma.local_camporees.count.mockResolvedValue(1);
    expect((await service.findOne(1)).club_registration_opens_at).toEqual(
      row.club_registration_opens_at,
    );
    expect(
      (await service.findAll({})).data[0].club_registration_opens_at,
    ).toEqual(row.club_registration_opens_at);
  });

  describe('list counters', () => {
    it('maps enrolled counts and sums pending clubs, members and payments per row', async () => {
      prisma.local_camporees.findMany.mockResolvedValue([
        {
          local_camporee_id: 1,
          ...rows[0][1],
          _count: {
            attending_clubs_camporees: 3,
            attending_members_camporees: 40,
          },
        },
        { local_camporee_id: 2, ...rows[1][1], _count: {} },
      ]);
      prisma.local_camporees.count.mockResolvedValue(2);
      prisma.camporee_clubs.groupBy.mockResolvedValue([
        { camporee_id: 1, _count: { _all: 2 } },
      ]);
      prisma.camporee_members.groupBy.mockResolvedValue([
        { camporee_id: 1, _count: { _all: 5 } },
        { camporee_id: 2, _count: { _all: 1 } },
      ]);
      prisma.camporee_payments.findMany.mockResolvedValue([
        { camporee_member: { camporee_id: 1 } },
        { camporee_member: { camporee_id: 1 } },
      ]);

      const { data } = await service.findAll({});

      expect(data[0]).toMatchObject({
        enrolled_clubs_count: 3,
        enrolled_people_count: 40,
        pending_count: 9,
      });
      expect(data[0]._count).toBeUndefined();
      expect(data[1]).toMatchObject({
        enrolled_clubs_count: 0,
        enrolled_people_count: 0,
        pending_count: 1,
      });
      // One grouped query per kind, not one per row.
      expect(prisma.camporee_clubs.groupBy).toHaveBeenCalledTimes(1);
      expect(prisma.camporee_payments.findMany).toHaveBeenCalledTimes(1);
    });

    it('adds local_fields_count to union rows', async () => {
      prisma.union_camporees.findMany.mockResolvedValue([
        {
          union_camporee_id: 7,
          ...rows[3][1],
          _count: {
            attending_clubs_camporees: 1,
            attending_members_camporees: 2,
            union_camporee_local_fields: 4,
          },
        },
      ]);
      prisma.union_camporees.count.mockResolvedValue(1);
      prisma.camporee_payments.findMany.mockResolvedValue([
        { camporee_member: { union_camporee_id: 7 } },
      ]);

      const { data } = await service.findAllUnion({});

      expect(data[0]).toMatchObject({
        enrolled_clubs_count: 1,
        enrolled_people_count: 2,
        pending_count: 1,
        local_fields_count: 4,
      });
    });
  });
});
