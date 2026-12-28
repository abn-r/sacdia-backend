import { Test, TestingModule } from '@nestjs/testing';
import { ActivitiesService, withoutMemberLists } from './activities.service';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ErrorCode } from '../common/errors/error-codes';
import {
  FILE_STORAGE_SERVICE,
  StorageBucketAlias,
} from '../common/services/file-storage.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AchievementsService } from '../achievements/achievements.service';
import { EcclesiasticalYearService } from '../common/services/ecclesiastical-year.service';

describe('ActivitiesService', () => {
  let service: ActivitiesService;

  const mockPrismaService = {
    activities: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      createManyAndReturn: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      count: jest.fn(),
    },
    clubs: {
      findUnique: jest.fn(),
    },
    club_sections: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
    },
    users: {
      findMany: jest.fn(),
    },
    classes: {
      findMany: jest.fn(),
    },
    enrollments: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
    },
    ecclesiastical_years: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
    },
    activity_series: {
      create: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    activity_series_sections: {
      createMany: jest.fn(),
    },
    activity_instances: {
      createMany: jest.fn(),
      findMany: jest.fn(),
    },
    club_role_assignments: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
    },
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn(),
    $executeRawUnsafe: jest.fn(),
    $transaction: jest.fn(),
  };

  const mockFileStorageService = {
    getSignedDownloadUrl: jest.fn(
      async (_bucket: StorageBucketAlias, value: string) => value,
    ),
  };

  const mockNotificationsService = {
    sendToClubMembers: jest.fn().mockResolvedValue(undefined),
    sendSilentToSection: jest.fn().mockResolvedValue(undefined),
  };

  const mockAchievementsService = {
    emitEvent: jest.fn().mockResolvedValue(undefined),
  };

  const mockYears = { findCurrentYear: jest.fn() };

  beforeEach(async () => {
    mockYears.findCurrentYear.mockResolvedValue({ year_id: 9 });
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ActivitiesService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: FILE_STORAGE_SERVICE, useValue: mockFileStorageService },
        { provide: NotificationsService, useValue: mockNotificationsService },
        { provide: AchievementsService, useValue: mockAchievementsService },
        { provide: EcclesiasticalYearService, useValue: mockYears },
      ],
    }).compile();

    service = module.get<ActivitiesService>(ActivitiesService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('findByClub', () => {
    it('should return paginated activities scoped to userSectionId (member path)', async () => {
      const mockClub = {
        club_id: 1,
        club_sections: [
          { club_section_id: 1, club_type_id: 1 },
          { club_section_id: 2, club_type_id: 2 },
        ],
      };
      const mockActivities = [
        { activity_id: 1, name: 'Campamento', active: true },
      ];

      mockPrismaService.clubs.findUnique.mockResolvedValue(mockClub);
      mockPrismaService.activities.findMany.mockResolvedValue(mockActivities);
      mockPrismaService.activities.count.mockResolvedValue(1);

      // Member of section 1 — should only see activities with an instance in section 1.
      const result = await service.findByClub(1, undefined, undefined, 1);

      expect(result.data).toEqual([
        {
          ...mockActivities[0],
          instances: [],
          club_id: null,
          club_name: null,
          series: null,
          audience: 'all',
          audience_classes: [],
        },
      ]);
      expect(result.meta.total).toBe(1);
      expect(mockPrismaService.activities.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            activity_instances: {
              some: { active: true, club_section_id: 1 },
            },
          }),
        }),
      );
    });

    it('should return all club activities when userSectionId is null (admin bypass)', async () => {
      const mockClub = {
        club_id: 1,
        club_sections: [
          { club_section_id: 1, club_type_id: 1 },
          { club_section_id: 2, club_type_id: 2 },
        ],
      };
      const mockActivities = [
        { activity_id: 1, name: 'Campamento', active: true },
      ];

      mockPrismaService.clubs.findUnique.mockResolvedValue(mockClub);
      mockPrismaService.activities.findMany.mockResolvedValue(mockActivities);
      mockPrismaService.activities.count.mockResolvedValue(1);

      // Admin — userSectionId null means broad club-level filter.
      const result = await service.findByClub(1, undefined, undefined, null);

      expect(result.data).toEqual([
        {
          ...mockActivities[0],
          instances: [],
          club_id: null,
          club_name: null,
          series: null,
          audience: 'all',
          audience_classes: [],
        },
      ]);
      expect(mockPrismaService.activities.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            activity_instances: {
              some: { active: true, club_section_id: { in: [1, 2] } },
            },
          }),
        }),
      );
    });

    it('should return empty page when no sections match the clubTypeId filter (admin path)', async () => {
      const mockClub = {
        club_id: 1,
        club_sections: [{ club_section_id: 1, club_type_id: 1 }],
      };

      mockPrismaService.clubs.findUnique.mockResolvedValue(mockClub);

      // Admin with clubTypeId filter that matches nothing.
      const result = await service.findByClub(
        1,
        { clubTypeId: 99 },
        undefined,
        null,
      );

      expect(result.data).toEqual([]);
      expect(result.meta.total).toBe(0);
      expect(mockPrismaService.activities.findMany).not.toHaveBeenCalled();
    });

    it('matches class-audience activities without a json array filter', async () => {
      // `classes` is a json column: Prisma turns array_contains into `@>`,
      // which Postgres only has for jsonb ("operator does not exist").
      mockPrismaService.clubs.findUnique.mockResolvedValue({
        club_id: 1,
        club_sections: [{ club_section_id: 1, club_type_id: 1 }],
      });
      jest
        .spyOn(service as any, 'resolveActivityViewer')
        .mockResolvedValue({ isBoard: false, classId: 13 });
      mockPrismaService.$queryRaw.mockResolvedValue([{ activity_id: 7 }]);
      mockPrismaService.activities.findMany.mockResolvedValue([]);
      mockPrismaService.activities.count.mockResolvedValue(0);

      await service.findByClub(1, { active: true }, undefined, 1, 'user-1');

      const where =
        mockPrismaService.activities.findMany.mock.calls[0][0].where;
      expect(where.AND).toEqual([
        {
          OR: [
            { audience: 'all' },
            { audience: 'classes', activity_id: { in: [7] } },
          ],
        },
      ]);
      expect(JSON.stringify(where)).not.toContain('array_contains');
      // Only the section's own activities are searched, not every club's.
      const [sql, ...values] = mockPrismaService.$queryRaw.mock.calls[0];
      expect(sql.join('?')).toContain('i.club_section_id = ?');
      expect(values).toEqual([1, '[13]']);
    });

    it('resolves the viewer in one round once the year is known', async () => {
      mockPrismaService.club_role_assignments.findFirst.mockResolvedValue(null);
      mockPrismaService.enrollments.findFirst.mockResolvedValue({
        class_id: 13,
      });

      await expect(
        (service as any).resolveActivityViewer('user-1', 4),
      ).resolves.toEqual({ isBoard: false, classId: 13 });

      expect(mockPrismaService.club_sections.findUnique).not.toHaveBeenCalled();
      expect(mockPrismaService.enrollments.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            user_id: 'user-1',
            ecclesiastical_year_id: 9,
            classes: {
              club_types: {
                club_sections: { some: { club_section_id: 4 } },
              },
            },
          }),
        }),
      );
    });

    it('a viewer without a current year is neither board nor in a class', async () => {
      mockYears.findCurrentYear.mockResolvedValue(null);

      await expect(
        (service as any).resolveActivityViewer('user-1', 4),
      ).resolves.toEqual({ isBoard: false, classId: null });
      expect(mockPrismaService.enrollments.findFirst).not.toHaveBeenCalled();
    });

    it('should filter by active flag when provided (member path)', async () => {
      const mockClub = {
        club_id: 1,
        club_sections: [{ club_section_id: 1, club_type_id: 1 }],
      };
      const mockActivities = [{ activity_id: 2, name: 'Retiro', active: true }];

      mockPrismaService.clubs.findUnique.mockResolvedValue(mockClub);
      mockPrismaService.activities.findMany.mockResolvedValue(mockActivities);
      mockPrismaService.activities.count.mockResolvedValue(1);

      const result = await service.findByClub(
        1,
        { active: true },
        undefined,
        1,
      );

      expect(result.data).toHaveLength(1);
      expect(mockPrismaService.activities.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ active: true }),
        }),
      );
    });

    it('should keep listing activities when private asset URL signing fails', async () => {
      const mockClub = {
        club_id: 1,
        club_sections: [{ club_section_id: 1, club_type_id: 1 }],
      };
      const mockActivities = [
        {
          activity_id: 3,
          name: 'Comida recreativa',
          active: true,
          image: 'activities/3/image.jpg',
          users: { user_image: 'profiles/creator.jpg' },
        },
      ];

      mockPrismaService.clubs.findUnique.mockResolvedValue(mockClub);
      mockPrismaService.activities.findMany.mockResolvedValue(mockActivities);
      mockPrismaService.activities.count.mockResolvedValue(1);
      mockFileStorageService.getSignedDownloadUrl
        .mockRejectedValueOnce(new Error('R2 activities bucket missing'))
        .mockRejectedValueOnce(new Error('R2 profiles bucket missing'));

      const result = await service.findByClub(
        1,
        { active: true },
        undefined,
        1,
      );

      expect(result.data[0].image).toBe('activities/3/image.jpg');
      expect(result.data[0].users.user_image).toBe('profiles/creator.jpg');
    });

    it('should filter by activityTypeId when provided (member path)', async () => {
      const mockClub = {
        club_id: 1,
        club_sections: [{ club_section_id: 1, club_type_id: 1 }],
      };

      mockPrismaService.clubs.findUnique.mockResolvedValue(mockClub);
      mockPrismaService.activities.findMany.mockResolvedValue([]);
      mockPrismaService.activities.count.mockResolvedValue(0);

      await service.findByClub(1, { activityTypeId: 2 }, undefined, 1);

      expect(mockPrismaService.activities.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ activity_type_id: 2 }),
        }),
      );
    });

    it('should throw NotFoundException when club not found', async () => {
      mockPrismaService.clubs.findUnique.mockResolvedValue(null);

      await expect(service.findByClub(999)).rejects.toMatchObject({
        code: ErrorCode.ACTIVITY_CLUB_NOT_FOUND,
      });
    });

    it('resolves the member audience in parallel with the club lookup', async () => {
      let releaseClub: (club: unknown) => void = () => undefined;
      mockPrismaService.clubs.findUnique.mockReturnValue(
        new Promise((resolve) => {
          releaseClub = resolve;
        }),
      );
      const viewerSpy = jest
        .spyOn(service as any, 'resolveActivityViewer')
        .mockResolvedValue({ isBoard: true, classId: null });
      mockPrismaService.activities.findMany.mockResolvedValue([]);
      mockPrismaService.activities.count.mockResolvedValue(0);

      const pending = service.findByClub(1, undefined, undefined, 1, 'user-1');
      // The viewer is already being resolved while the club row is pending.
      expect(viewerSpy).toHaveBeenCalledWith('user-1', 1);

      releaseClub({
        club_id: 1,
        club_sections: [{ club_section_id: 1, club_type_id: 1 }],
      });
      await expect(pending).resolves.toMatchObject({ data: [] });
    });

    it('answers 404 for a missing club even when the viewer lookup fails', async () => {
      mockPrismaService.clubs.findUnique.mockResolvedValue(null);
      jest
        .spyOn(service as any, 'resolveActivityViewer')
        .mockRejectedValue(new Error('viewer lookup failed'));

      await expect(
        service.findByClub(999, undefined, undefined, 1, 'user-1'),
      ).rejects.toMatchObject({ code: ErrorCode.ACTIVITY_CLUB_NOT_FOUND });
    });
  });

  describe('findOne', () => {
    it('should return activity by id', async () => {
      const mockActivity = { activity_id: 1, name: 'Campamento' };
      mockPrismaService.activities.findUnique.mockResolvedValue(mockActivity);

      const result = await service.findOne(1);

      const { activity_instances: _ignored, ...rest } = mockActivity as any;
      expect(result).toEqual({
        ...rest,
        instances: [],
        club_id: null,
        club_name: null,
        series: null,
        audience: 'all',
        audience_classes: [],
        attendee_profiles: [],
      });
      expect(mockPrismaService.users.findMany).not.toHaveBeenCalled();
    });

    it('should include attendee profiles in attendee order with signed avatars', async () => {
      mockPrismaService.activities.findUnique.mockResolvedValue({
        activity_id: 1,
        name: 'Campamento',
        attendees: ['user-2', 'user-1', 'user-missing'],
      });
      mockPrismaService.users.findMany.mockResolvedValue([
        {
          user_id: 'user-1',
          name: 'Juan',
          paternal_last_name: 'Pérez',
          maternal_last_name: null,
          user_image: 'profiles/juan.jpg',
        },
        {
          user_id: 'user-2',
          name: 'María',
          paternal_last_name: 'López',
          maternal_last_name: null,
          user_image: null,
        },
      ]);
      mockFileStorageService.getSignedDownloadUrl.mockResolvedValueOnce(
        'https://signed.example/profiles/juan.jpg',
      );

      const result: any = await service.findOne(1);

      expect(result.attendees).toEqual(['user-2', 'user-1', 'user-missing']);
      expect(result.attendee_profiles).toEqual([
        {
          user_id: 'user-2',
          name: 'María',
          paternal_last_name: 'López',
          maternal_last_name: null,
          user_image: null,
        },
        {
          user_id: 'user-1',
          name: 'Juan',
          paternal_last_name: 'Pérez',
          maternal_last_name: null,
          user_image: 'https://signed.example/profiles/juan.jpg',
        },
      ]);
    });

    describe('a linked device (3b): the agenda WITHOUT member lists', () => {
      const withLists = {
        activity_id: 1,
        name: 'Campamento',
        attendees: ['kid-2', 'kid-3'],
        rsvp: { 'kid-2': 'going', 'kid-3': 'not_going' },
      };

      const hasMemberKey = (value: unknown): boolean =>
        /attendee|rsvp/i.test(JSON.stringify(Object.keys(value as object)));

      it('findOne drops attendees, rsvp and attendee_profiles and never loads the profiles', async () => {
        mockPrismaService.activities.findUnique.mockResolvedValue(withLists);

        const result: any = await service.findOne(1, null, {
          withoutMemberLists: true,
        });

        expect(hasMemberKey(result)).toBe(false);
        expect(JSON.stringify(result)).not.toMatch(/kid-2|kid-3/);
        expect(result.name).toBe('Campamento');
        expect(result.instances).toEqual([]);
        expect(mockPrismaService.users.findMany).not.toHaveBeenCalled();
      });

      it('findByClub drops the member lists from every activity of the page', async () => {
        mockPrismaService.clubs.findUnique.mockResolvedValue({
          club_id: 1,
          club_sections: [{ club_section_id: 1, club_type_id: 1 }],
        });
        mockPrismaService.activities.findMany.mockResolvedValue([
          withLists,
          { ...withLists, activity_id: 2 },
        ]);
        mockPrismaService.activities.count.mockResolvedValue(2);

        const result = await service.findByClub(
          1,
          undefined,
          undefined,
          1,
          'kid-1',
          { withoutMemberLists: true },
        );

        expect(result.data).toHaveLength(2);
        for (const activity of result.data) {
          expect(hasMemberKey(activity)).toBe(false);
        }
        expect(JSON.stringify(result)).not.toMatch(/kid-2|kid-3/);
      });

      it('teens, guardians and adults (no option) keep the full payload', async () => {
        mockPrismaService.activities.findUnique.mockResolvedValue(withLists);

        const result: any = await service.findOne(1);

        expect(result.attendees).toEqual(['kid-2', 'kid-3']);
        expect(result.rsvp).toEqual(withLists.rsvp);
        expect(result.attendee_profiles).toBeDefined();
      });

      it('withoutMemberLists does not mutate the source object', () => {
        const source = {
          a: 1,
          attendees: ['x'],
          rsvp: {},
          attendee_profiles: [],
        };
        const stripped = withoutMemberLists(source);
        expect(stripped).toEqual({ a: 1 });
        expect(source.attendees).toEqual(['x']);
      });
    });

    it('should throw NotFoundException when not found', async () => {
      mockPrismaService.activities.findUnique.mockResolvedValue(null);

      await expect(service.findOne(999)).rejects.toMatchObject({
        code: ErrorCode.ACTIVITY_NOT_FOUND,
      });
    });
  });

  describe('create', () => {
    it('should create an activity with a club_section_id', async () => {
      const createDto = {
        name: 'Campamento',
        club_type_id: 1,
        lat: 19.4326,
        long: -99.1332,
        activity_place: 'Parque Nacional',
        image: 'https://example.com/image.jpg',
        activity_type_id: 1,
        club_section_id: 10,
      };

      const mockActivity = {
        activity_id: 1,
        ...createDto,
        activity_instances: [],
      };

      mockPrismaService.clubs.findUnique.mockResolvedValue({ club_id: 1 });
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        club_section_id: 10,
        main_club_id: 1,
        club_type_id: 1,
      });
      mockPrismaService.activities.create.mockResolvedValue(mockActivity);

      const result = await service.create(1, createDto, 'user-123');

      expect(mockPrismaService.activities.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            club_section_id: 10,
            activity_instances: {
              create: [expect.objectContaining({ club_section_id: 10 })],
            },
          }),
        }),
      );
      const { activity_instances: _ignored, ...rest } = mockActivity as any;
      expect(result).toEqual({
        ...rest,
        instances: [],
        club_id: null,
        club_name: null,
        series: null,
        audience: 'all',
        audience_classes: [],
      });
    });

    it('formats the calendar date in the notification without a time zone shift', async () => {
      // activity_date is @db.Date: Prisma returns it at UTC midnight. In a
      // negative-offset zone the local calendar day is the day before.
      const previousTz = process.env.TZ;
      process.env.TZ = 'America/Mexico_City';
      try {
        mockPrismaService.clubs.findUnique.mockResolvedValue({ club_id: 1 });
        mockPrismaService.club_sections.findUnique.mockResolvedValue({
          club_section_id: 10,
          main_club_id: 1,
          club_type_id: 1,
        });
        mockPrismaService.activities.create.mockResolvedValue({
          activity_id: 49,
          name: 'QA Excursión al parque',
          activity_date: new Date('2026-12-06T00:00:00.000Z'),
          club_section_id: 10,
          activity_instances: [],
        });

        await service.create(
          1,
          {
            name: 'QA Excursión al parque',
            activity_date: '2026-12-06',
            club_section_id: 10,
          } as any,
          'user-123',
        );

        expect(mockNotificationsService.sendToClubMembers).toHaveBeenCalledWith(
          10,
          expect.objectContaining({
            title: 'Nueva actividad para tu club',
            body: 'QA Excursión al parque - 6 de diciembre de 2026',
          }),
          'system',
          'activities:created',
        );
      } finally {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
      }
    });

    it('should throw when no club_section_id is provided', async () => {
      const createDto = {
        name: 'Campamento',
        club_type_id: 2,
        lat: 19.4326,
        long: -99.1332,
        activity_place: 'Parque Nacional',
        image: 'https://example.com/image.jpg',
        activity_type_id: 1,
      };

      mockPrismaService.clubs.findUnique.mockResolvedValue({ club_id: 1 });
      mockPrismaService.club_sections.findUnique.mockResolvedValue(null);

      await expect(
        service.create(1, createDto, 'user-123'),
      ).rejects.toMatchObject({ code: ErrorCode.ACTIVITY_SECTION_ID_REQUIRED });
    });

    it('should throw when section does not belong to club', async () => {
      const createDto = {
        name: 'Campamento',
        club_type_id: 2,
        lat: 19.4326,
        long: -99.1332,
        activity_place: 'Parque Nacional',
        image: 'https://example.com/image.jpg',
        activity_type_id: 1,
        club_section_id: 999,
      };

      mockPrismaService.clubs.findUnique.mockResolvedValue({ club_id: 1 });
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        main_club_id: 2,
        club_type_id: 2,
      });

      await expect(
        service.create(1, createDto, 'user-123'),
      ).rejects.toMatchObject({ code: ErrorCode.ACTIVITY_SECTION_WRONG_CLUB });
    });
  });

  describe('update', () => {
    it('should update allowed fields and return the activity', async () => {
      const existing = {
        activity_id: 1,
        name: 'Campamento',
        activity_instances: [],
      };
      const updated = {
        activity_id: 1,
        name: 'Retiro',
        activity_instances: [],
      };

      mockPrismaService.activities.findUnique.mockResolvedValueOnce(existing);
      mockPrismaService.activities.update.mockResolvedValue(updated);

      const result = await service.update(1, { name: 'Retiro' });

      expect(mockPrismaService.activities.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { activity_id: 1 },
          data: expect.objectContaining({ name: 'Retiro' }),
        }),
      );
      const { activity_instances: _ignored, ...rest } = updated as any;
      expect(result).toEqual({
        ...rest,
        instances: [],
        club_id: null,
        club_name: null,
        series: null,
        image: undefined,
        users: undefined,
        audience: 'all',
        audience_classes: [],
      });
    });

    it('should persist a new audience validated against the active sections', async () => {
      mockPrismaService.activities.findUnique.mockResolvedValueOnce({
        activity_id: 1,
        club_section_id: 10,
        is_joint: false,
        club_sections: { main_club_id: 1 },
      });
      mockPrismaService.activity_instances.findMany.mockResolvedValueOnce([
        { club_section_id: 10 },
      ]);
      mockPrismaService.club_sections.findMany.mockResolvedValueOnce([
        { club_type_id: 2 },
      ]);
      mockPrismaService.classes.findMany
        .mockResolvedValueOnce([{ class_id: 5 }, { class_id: 6 }])
        .mockResolvedValue([]);
      mockPrismaService.activities.update.mockResolvedValue({
        activity_id: 1,
        activity_instances: [],
      });

      await service.update(1, { audience: 'classes', classes: [5, 6] });

      expect(mockPrismaService.classes.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            class_id: { in: [5, 6] },
            club_type_id: { in: [2] },
          }),
        }),
      );
      expect(mockPrismaService.activities.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            audience: 'classes',
            classes: [5, 6],
          }),
        }),
      );
    });

    it('should clear classes when the audience goes back to all', async () => {
      mockPrismaService.activities.findUnique.mockResolvedValueOnce({
        activity_id: 1,
        club_section_id: 10,
        is_joint: false,
        club_sections: { main_club_id: 1 },
      });
      mockPrismaService.activity_instances.findMany.mockResolvedValueOnce([]);
      mockPrismaService.activities.update.mockResolvedValue({
        activity_id: 1,
        activity_instances: [],
      });

      await service.update(1, { audience: 'all' });

      expect(mockPrismaService.activities.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            audience: 'all',
            classes: Prisma.JsonNull,
          }),
        }),
      );
    });

    it('should throw NotFoundException when activity does not exist', async () => {
      mockPrismaService.activities.findUnique.mockResolvedValue(null);

      await expect(service.update(999, { name: 'X' })).rejects.toMatchObject({
        code: ErrorCode.ACTIVITY_NOT_FOUND,
      });
    });

    it('should not call update when dto has no fields', async () => {
      const existing = {
        activity_id: 1,
        name: 'Campamento',
        activity_instances: [],
      };
      mockPrismaService.activities.findUnique.mockResolvedValue(existing);
      mockPrismaService.activities.update.mockResolvedValue(existing);

      await service.update(1, {});

      expect(mockPrismaService.activities.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ modified_at: expect.any(Date) }),
        }),
      );
    });
  });

  describe('remove', () => {
    it('should soft-delete the activity by setting active=false', async () => {
      const existing = {
        activity_id: 1,
        name: 'Campamento',
        activity_instances: [],
      };

      mockPrismaService.activities.findUnique.mockResolvedValue(existing);
      mockPrismaService.activities.update.mockResolvedValue({
        ...existing,
        active: false,
      });

      const result = await service.remove(1);

      expect(mockPrismaService.activities.update).toHaveBeenCalledWith({
        where: { activity_id: 1 },
        data: expect.objectContaining({ active: false }),
      });
      expect(result).toEqual(expect.objectContaining({ active: false }));
    });

    it('should throw NotFoundException when activity does not exist', async () => {
      mockPrismaService.activities.findUnique.mockResolvedValue(null);

      await expect(service.remove(999)).rejects.toMatchObject({
        code: ErrorCode.ACTIVITY_NOT_FOUND,
      });
    });
  });

  describe('recordAttendance', () => {
    it('should record attendance for an activity', async () => {
      const mockActivity = { activity_id: 1, name: 'Campamento' };
      const attendees = ['user-1', 'user-2', 'user-3'];

      mockPrismaService.activities.findUnique.mockResolvedValue(mockActivity);
      mockPrismaService.activities.update.mockResolvedValue({
        ...mockActivity,
        attendees,
      });

      const result = await service.recordAttendance(1, { user_ids: attendees });

      expect(result.attendees).toEqual(attendees);
    });

    it('should throw NotFoundException when activity does not exist', async () => {
      mockPrismaService.activities.findUnique.mockResolvedValue(null);

      await expect(
        service.recordAttendance(999, { user_ids: ['user-1'] }),
      ).rejects.toMatchObject({ code: ErrorCode.ACTIVITY_NOT_FOUND });
    });

    it('emits activity.attended only for newly confirmed users', async () => {
      mockPrismaService.activities.findUnique.mockResolvedValue({
        activity_id: 1,
        name: 'Reunión',
        platform: 0,
        attendees: ['user-1'],
        activity_types: { code: 'meeting' },
        club_sections: { main_club_id: 3 },
      });
      mockPrismaService.activities.update.mockResolvedValue({
        activity_id: 1,
        attendees: ['user-1', 'user-2'],
      });

      await service.recordAttendance(1, { user_ids: ['user-1', 'user-2'] });

      expect(mockAchievementsService.emitEvent).toHaveBeenCalledTimes(1);
      expect(mockAchievementsService.emitEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-2',
          eventType: 'activity.attended',
        }),
      );
    });

    it('rejects new marks before the day but lets an earlier one be removed', async () => {
      mockPrismaService.activities.findUnique.mockResolvedValue({
        activity_id: 1,
        name: 'Caminata',
        platform: 0,
        club_section_id: 5,
        activity_date: new Date(Date.now() + 4 * 24 * 60 * 60 * 1000),
        attendees: ['user-1', 'user-2'],
      });
      mockPrismaService.club_sections.findFirst.mockResolvedValue({
        clubs: { local_fields: { timezone: null } },
      });
      mockPrismaService.activities.update.mockResolvedValue({});

      await expect(
        service.recordAttendance(1, { user_ids: ['user-1', 'user-3'] }),
      ).rejects.toMatchObject({ code: ErrorCode.ACTIVITY_ATTENDANCE_NOT_OPEN });
      expect(mockPrismaService.activities.update).not.toHaveBeenCalled();
      expect(mockAchievementsService.emitEvent).not.toHaveBeenCalled();

      await service.recordAttendance(1, { user_ids: ['user-1'] });
      expect(mockPrismaService.activities.update).toHaveBeenCalledTimes(1);
    });

    it('rejects virtual confirmation of someone outside the section', async () => {
      mockPrismaService.activities.findUnique.mockResolvedValue({
        activity_id: 1,
        name: 'Zoom',
        platform: 1,
        club_section_id: 5,
        attendees: [],
        instances: [],
      });
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([]);

      await expect(
        service.recordAttendance(1, {
          user_ids: ['11111111-1111-4111-8111-111111111111'],
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.ACTIVITY_ATTENDANCE_OUTSIDE_SECTION,
      });
      expect(mockPrismaService.activities.update).not.toHaveBeenCalled();
    });
  });

  describe('virtual rsvp', () => {
    const virtualActivity = {
      activity_id: 4,
      platform: 1,
      club_section_id: 5,
      attendees: ['user-going'],
      rsvp: { 'user-going': 'going', 'user-skip': 'not_going' },
      activity_instances: [{ club_section_id: 5 }],
    };

    it('stores intention without confirming attendance', async () => {
      mockPrismaService.activities.findUnique.mockResolvedValue(
        virtualActivity,
      );
      mockPrismaService.club_role_assignments.findFirst.mockResolvedValue({
        assignment_id: 'assignment-1',
      });
      mockPrismaService.$executeRawUnsafe.mockResolvedValue(1);

      const result = await service.setRsvp(4, 'user-going', 'going');

      expect(result).toEqual({ activity_id: 4, status: 'going' });
      expect(mockPrismaService.$executeRawUnsafe).toHaveBeenCalledWith(
        expect.stringContaining('jsonb_build_object($1::text, $2::text)'),
        'user-going',
        'going',
        4,
      );
      expect(mockPrismaService.activities.update).not.toHaveBeenCalled();
      expect(mockAchievementsService.emitEvent).not.toHaveBeenCalled();
    });

    it('rejects rsvp when the caller is not a section member', async () => {
      mockPrismaService.activities.findUnique.mockResolvedValue(
        virtualActivity,
      );
      mockPrismaService.club_role_assignments.findFirst.mockResolvedValue(null);

      await expect(
        service.setRsvp(4, 'outsider', 'not_going'),
      ).rejects.toMatchObject({ code: ErrorCode.ACTIVITY_RSVP_NOT_MEMBER });
    });

    it('rejects rsvp on a presencial activity', async () => {
      mockPrismaService.activities.findUnique.mockResolvedValue({
        ...virtualActivity,
        platform: 0,
      });

      await expect(
        service.setRsvp(4, 'user-going', 'going'),
      ).rejects.toMatchObject({ code: ErrorCode.ACTIVITY_RSVP_NOT_VIRTUAL });
    });

    it('lists every section member, including those who will not attend', async () => {
      mockPrismaService.activities.findUnique.mockResolvedValue(
        virtualActivity,
      );
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        {
          user_id: 'user-skip',
          users: {
            user_id: 'user-skip',
            name: 'Ana',
            paternal_last_name: 'López',
            maternal_last_name: null,
            user_image: null,
          },
        },
        {
          user_id: 'user-going',
          users: {
            user_id: 'user-going',
            name: 'Luis',
            paternal_last_name: 'Paz',
            maternal_last_name: null,
            user_image: null,
          },
        },
        {
          user_id: 'user-open',
          users: {
            user_id: 'user-open',
            name: 'María',
            paternal_last_name: 'Sol',
            maternal_last_name: null,
            user_image: null,
          },
        },
      ]);

      const result = await service.getAttendanceRoster(4);

      expect(result.members.map((member) => member.user_id)).toEqual([
        'user-going',
        'user-open',
        'user-skip',
      ]);
      expect(result.members[0]).toMatchObject({
        rsvp: 'going',
        confirmed: true,
      });
      expect(result.members[2]).toMatchObject({
        rsvp: 'not_going',
        confirmed: false,
      });
    });

    it('lists the roster of an in-person activity with no rsvp', async () => {
      mockPrismaService.activities.findUnique.mockResolvedValue({
        ...virtualActivity,
        platform: 0,
        rsvp: null,
        attendees: ['user-going'],
      });
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        {
          user_id: 'user-going',
          users: {
            user_id: 'user-going',
            name: 'Luis',
            paternal_last_name: 'Paz',
            maternal_last_name: null,
            user_image: null,
          },
        },
      ]);

      const result = await service.getAttendanceRoster(4);

      expect(result.members).toEqual([
        expect.objectContaining({
          user_id: 'user-going',
          rsvp: null,
          confirmed: true,
        }),
      ]);
    });
  });

  describe('getAttendance', () => {
    it('should return attendance list', async () => {
      const mockActivity = {
        activity_id: 1,
        name: 'Campamento',
        attendees: ['user-1', 'user-2'],
      };
      const mockUsers = [
        { user_id: 'user-1', name: 'Juan', user_image: null },
        { user_id: 'user-2', name: 'María', user_image: null },
      ];

      mockPrismaService.activities.findUnique.mockResolvedValue(mockActivity);
      mockPrismaService.users.findMany.mockResolvedValue(mockUsers);

      const result = await service.getAttendance(1);

      expect(result.total_attendees).toBe(2);
      expect(result.attendees).toEqual(mockUsers);
      expect(result.activity_name).toBe('Campamento');
    });

    it('should return empty attendees without querying users when attendees list is empty', async () => {
      const mockActivity = {
        activity_id: 1,
        name: 'Campamento',
        attendees: [],
      };

      mockPrismaService.activities.findUnique.mockResolvedValue(mockActivity);

      const result = await service.getAttendance(1);

      expect(result.activity_id).toBe(1);
      expect(result.attendees).toEqual([]);
      expect(mockPrismaService.users.findMany).not.toHaveBeenCalled();
    });

    it('should return empty attendees when attendees field is null/undefined', async () => {
      const mockActivity = {
        activity_id: 1,
        name: 'Campamento',
        // attendees field absent — service falls back to []
      };

      mockPrismaService.activities.findUnique.mockResolvedValue(mockActivity);

      const result = await service.getAttendance(1);

      expect(result.attendees).toEqual([]);
      expect(mockPrismaService.users.findMany).not.toHaveBeenCalled();
    });

    it('should throw NotFoundException when activity does not exist', async () => {
      mockPrismaService.activities.findUnique.mockResolvedValue(null);

      await expect(service.getAttendance(999)).rejects.toMatchObject({
        code: ErrorCode.ACTIVITY_NOT_FOUND,
      });
    });

    it('should resolve signed URLs for attendee user_image when it is a string', async () => {
      const mockActivity = {
        activity_id: 1,
        name: 'Campamento',
        attendees: ['user-1'],
      };
      const mockUsers = [
        { user_id: 'user-1', name: 'Juan', user_image: 'profiles/juan.jpg' },
      ];

      mockPrismaService.activities.findUnique.mockResolvedValue(mockActivity);
      mockPrismaService.users.findMany.mockResolvedValue(mockUsers);
      mockFileStorageService.getSignedDownloadUrl.mockResolvedValue(
        'https://signed.example/profiles/juan.jpg',
      );

      const result = await service.getAttendance(1);

      expect(mockFileStorageService.getSignedDownloadUrl).toHaveBeenCalledWith(
        StorageBucketAlias.USER_PROFILES,
        'profiles/juan.jpg',
        expect.objectContaining({ expiresInSeconds: expect.any(Number) }),
      );
      expect(result.attendees[0].user_image).toBe(
        'https://signed.example/profiles/juan.jpg',
      );
    });
  });

  // ---------------------------------------------------------------------------
  // T2.5 — realtime invalidation hooks
  // ---------------------------------------------------------------------------
  describe('realtime invalidation (sendSilentToSection hook)', () => {
    const ACTOR = 'actor-uuid-0001';
    const SECTION_ID = 10;

    it('create(): calls sendSilentToSection with CREATED action after successful DB write', async () => {
      const createDto = {
        name: 'Campamento',
        club_type_id: 1,
        lat: 19.4326,
        long: -99.1332,
        activity_place: 'Parque Nacional',
        image: 'img.jpg',
        activity_type_id: 1,
        club_section_id: SECTION_ID,
      };
      const mockActivity = {
        activity_id: 7,
        ...createDto,
        activity_instances: [],
      };

      mockPrismaService.clubs.findUnique.mockResolvedValue({ club_id: 1 });
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        club_section_id: SECTION_ID,
        main_club_id: 1,
        club_type_id: 1,
      });
      mockPrismaService.activities.create.mockResolvedValue(mockActivity);

      await service.create(1, createDto, ACTOR);

      expect(mockNotificationsService.sendSilentToSection).toHaveBeenCalledWith(
        expect.objectContaining({
          sectionId: SECTION_ID,
          resource: 'activities',
          action: 'CREATED',
          entityId: 7,
          actorId: ACTOR,
        }),
      );
    });

    it('create(): does NOT call sendSilentToSection when DB write throws', async () => {
      const createDto = {
        name: 'Campamento',
        club_type_id: 1,
        lat: 0,
        long: 0,
        activity_place: 'X',
        image: '',
        activity_type_id: 1,
        club_section_id: SECTION_ID,
      };

      mockPrismaService.clubs.findUnique.mockResolvedValue({ club_id: 1 });
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        club_section_id: SECTION_ID,
        main_club_id: 1,
        club_type_id: 1,
      });
      mockPrismaService.activities.create.mockRejectedValue(
        new Error('DB constraint violation'),
      );

      await expect(service.create(1, createDto, ACTOR)).rejects.toThrow(
        'DB constraint violation',
      );
      expect(
        mockNotificationsService.sendSilentToSection,
      ).not.toHaveBeenCalled();
    });

    it('update(): calls sendSilentToSection with UPDATED action after successful DB write', async () => {
      const existing = {
        activity_id: 3,
        club_section_id: SECTION_ID,
        is_joint: false,
        club_sections: { main_club_id: 1 },
        activity_instances: [],
      };
      const updated = { ...existing, name: 'Retiro', activity_instances: [] };

      mockPrismaService.activities.findUnique.mockResolvedValueOnce(existing);
      mockPrismaService.activities.update.mockResolvedValue(updated);

      await service.update(3, { name: 'Retiro' }, ACTOR);

      expect(mockNotificationsService.sendSilentToSection).toHaveBeenCalledWith(
        expect.objectContaining({
          sectionId: SECTION_ID,
          resource: 'activities',
          action: 'UPDATED',
          entityId: 3,
          actorId: ACTOR,
        }),
      );
    });

    it('update(): does NOT call sendSilentToSection when activity not found', async () => {
      mockPrismaService.activities.findUnique.mockResolvedValue(null);

      await expect(
        service.update(999, { name: 'X' }, ACTOR),
      ).rejects.toMatchObject({ code: ErrorCode.ACTIVITY_NOT_FOUND });
      expect(
        mockNotificationsService.sendSilentToSection,
      ).not.toHaveBeenCalled();
    });

    it('remove(): calls sendSilentToSection with DELETED action after successful soft-delete', async () => {
      const existing = {
        activity_id: 5,
        club_section_id: SECTION_ID,
        active: true,
      };

      mockPrismaService.activities.findUnique.mockResolvedValue(existing);
      mockPrismaService.activities.update.mockResolvedValue({
        ...existing,
        active: false,
      });

      await service.remove(5, ACTOR);

      expect(mockNotificationsService.sendSilentToSection).toHaveBeenCalledWith(
        expect.objectContaining({
          sectionId: SECTION_ID,
          resource: 'activities',
          action: 'DELETED',
          entityId: 5,
          actorId: ACTOR,
        }),
      );
    });

    it('remove(): does NOT call sendSilentToSection when activity not found', async () => {
      mockPrismaService.activities.findUnique.mockResolvedValue(null);

      await expect(service.remove(999, ACTOR)).rejects.toMatchObject({
        code: ErrorCode.ACTIVITY_NOT_FOUND,
      });
      expect(
        mockNotificationsService.sendSilentToSection,
      ).not.toHaveBeenCalled();
    });

    it('remove(): uses fallback actorId "system" when actorId is not provided', async () => {
      const existing = {
        activity_id: 6,
        club_section_id: SECTION_ID,
        active: true,
      };

      mockPrismaService.activities.findUnique.mockResolvedValue(existing);
      mockPrismaService.activities.update.mockResolvedValue({
        ...existing,
        active: false,
      });

      await service.remove(6); // no actorId

      expect(mockNotificationsService.sendSilentToSection).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: 'system',
        }),
      );
    });
  });

  describe('activity series', () => {
    const now = new Date('2026-03-08T18:00:00.000Z');
    const year = {
      year_id: 9,
      start_date: new Date('2026-01-01T00:00:00.000Z'),
      end_date: new Date('2026-12-12T00:00:00.000Z'),
    };
    const baseDto = {
      name: 'Reunión dominical',
      lat: 19.4,
      long: -99.1,
      activity_place: 'Iglesia',
      activity_type_id: 1,
      activity_date: '2026-03-08',
      club_section_id: 4,
      recurrence: {
        kind: 'weekly' as const,
        weekdays: [7],
        until: '2026-03-29',
      },
    };

    beforeEach(() => {
      mockPrismaService.ecclesiastical_years.findFirst.mockResolvedValue(year);
      mockPrismaService.clubs.findUnique.mockResolvedValue({ club_id: 1 });
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        club_section_id: 4,
        main_club_id: 1,
        club_type_id: 2,
      });
    });

    it('preview expands weekly Sundays inside the ecclesiastical year', async () => {
      const result = await service.previewActivitySeries(1, baseDto, now);

      expect(result.count).toBe(4);
      expect(result.dates).toEqual([
        '2026-03-08',
        '2026-03-15',
        '2026-03-22',
        '2026-03-29',
      ]);
      expect(result.until).toBe('2026-03-29');
    });

    it('rejects a first session in the past', async () => {
      await expect(
        service.previewActivitySeries(
          1,
          { ...baseDto, activity_date: '2026-03-07' },
          now,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.ACTIVITY_SERIES_DATE_IN_PAST,
      });
    });

    it('rejects until outside the active ecclesiastical year', async () => {
      await expect(
        service.previewActivitySeries(
          1,
          {
            ...baseDto,
            recurrence: {
              ...baseDto.recurrence,
              until: '2026-12-13',
            },
          },
          now,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.ACTIVITY_SERIES_OUTSIDE_ECCLESIASTICAL_YEAR,
      });
    });

    it('creates independent activity rows in one transaction', async () => {
      mockPrismaService.$transaction.mockImplementation(async (fn: any) =>
        fn(mockPrismaService),
      );
      mockPrismaService.activity_series.create.mockResolvedValue({
        activity_series_id: 77,
        club_id: 1,
        ecclesiastical_year_id: 9,
        name: baseDto.name,
        description: null,
        club_type_id: 2,
        club_section_id: 4,
        is_joint: false,
        activity_time: '09:00',
        duration_days: 0,
        activity_place: 'Iglesia',
        platform: 0,
        activity_type_id: 1,
        first_date: new Date('2026-03-08T00:00:00.000Z'),
        kind: 'weekly',
        interval_days: null,
        weekdays: [7],
        until_date: new Date('2026-03-29T00:00:00.000Z'),
        active: true,
      });
      mockPrismaService.activity_series_sections.createMany.mockResolvedValue({
        count: 1,
      });
      mockPrismaService.activities.createManyAndReturn.mockResolvedValue([
        { activity_id: 101 },
        { activity_id: 102 },
        { activity_id: 103 },
        { activity_id: 104 },
      ]);
      mockPrismaService.activity_instances.createMany.mockResolvedValue({
        count: 4,
      });

      const result = await service.createActivitySeries(
        1,
        baseDto,
        'user-1',
        now,
      );

      expect(result.created_count).toBe(4);
      expect(result.activity_ids).toEqual([101, 102, 103, 104]);
      expect(
        mockPrismaService.activities.createManyAndReturn,
      ).toHaveBeenCalledTimes(1);
      expect(mockPrismaService.activities.create).not.toHaveBeenCalled();
      expect(
        mockPrismaService.activity_instances.createMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.arrayContaining([
            expect.objectContaining({
              activity_id: 101,
              club_section_id: 4,
            }),
          ]),
        }),
      );
      expect(mockNotificationsService.sendToClubMembers).toHaveBeenCalledTimes(
        1,
      );
    });

    it('cancelFuture only deactivates from today onward', async () => {
      mockPrismaService.activity_series.findUnique.mockResolvedValue({
        activity_series_id: 77,
        club_section_id: 4,
        activity_series_sections: [{ club_section_id: 4 }],
      });
      mockPrismaService.activities.updateMany.mockResolvedValue({ count: 3 });

      const result = await service.cancelFutureActivitySeries(
        77,
        'user-1',
        now,
      );

      expect(result.canceled_count).toBe(3);
      expect(mockPrismaService.activities.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            activity_series_id: 77,
            active: true,
          }),
        }),
      );
    });
  });

  describe('admin panel contract (B1)', () => {
    const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
    const club = {
      club_id: 3,
      club_sections: [
        { club_section_id: 7, club_type_id: 1 },
        { club_section_id: 8, club_type_id: 2 },
      ],
    };
    const ownerSection = {
      club_section_id: 7,
      main_club_id: 3,
      club_types: { name: 'Conquistadores' },
      clubs: { name: 'Club Orión' },
    };
    const instance = (sectionId: number) => ({
      activity_instance_id: sectionId * 10,
      club_section_id: sectionId,
      club_sections: {
        club_section_id: sectionId,
        main_club_id: 3,
        club_types: { name: `T${sectionId}` },
      },
    });
    const activity = (over: Record<string, unknown> = {}) => ({
      activity_id: 1,
      name: 'Gran evento',
      active: true,
      audience: 'all',
      classes: null,
      is_joint: true,
      attendees: ['u7a', 'u7c', 'u8a', 'x1'],
      activity_date: day('2026-05-10'),
      activity_time: '09:00',
      club_section_id: 7,
      club_sections: ownerSection,
      activity_instances: [instance(7), instance(8)],
      ...over,
    });
    /**
     * Section 7: u7a (member), u7b (director), u7c (joins 2026-05-20, after
     * the activity). Section 8: u8a (member), u8x (ended in March).
     */
    const assignmentRows = [
      ['u7a', 7, '2026-01-01', null, 'member'],
      ['u7b', 7, '2026-01-01', null, 'director'],
      ['u7c', 7, '2026-05-20', null, 'member'],
      ['u8a', 8, '2026-01-01', null, 'member'],
      ['u8x', 8, '2026-01-01', '2026-03-31', 'member'],
    ].map(([user, section, start, end, role]) => ({
      user_id: user as string,
      club_section_id: section as number,
      start_date: day(start as string),
      end_date: end ? day(end as string) : null,
      roles: { role_name: role as string },
    }));
    /** Applies the overlap where of findPeriodAssignments to the fixture. */
    const fakeAssignments = async (args: any) => {
      const lt: Date = args.where.start_date.lt;
      const gte: Date = args.where.AND[1].OR[1].end_date.gte;
      return assignmentRows.filter(
        (row) =>
          args.where.club_section_id.in.includes(row.club_section_id) &&
          row.start_date < lt &&
          (row.end_date === null || row.end_date >= gte),
      );
    };
    const classesFixture = () => {
      mockPrismaService.classes.findMany.mockResolvedValue([
        { class_id: 21, name: 'Amigo', asset_code: null, club_type_id: 1 },
      ]);
      mockPrismaService.ecclesiastical_years.findMany.mockResolvedValue([
        {
          year_id: 5,
          start_date: day('2026-01-01'),
          end_date: day('2026-12-31'),
        },
      ]);
      mockPrismaService.club_sections.findMany.mockResolvedValue([
        { club_section_id: 7, club_type_id: 1 },
        { club_section_id: 8, club_type_id: 2 },
      ]);
      // u8a's class 21 is of club type 1, not section 8's type 2.
      mockPrismaService.enrollments.findMany.mockResolvedValue([
        {
          user_id: 'u7a',
          class_id: 21,
          ecclesiastical_year_id: 5,
          classes: { club_type_id: 1 },
        },
        {
          user_id: 'u8a',
          class_id: 21,
          ecclesiastical_year_id: 5,
          classes: { club_type_id: 1 },
        },
      ]);
    };
    const listQuarter = (view: Record<string, boolean>) =>
      service.findByClub(
        3,
        { from: '2026-04-01', to: '2026-06-30' },
        undefined,
        null,
        null,
        view,
      );

    beforeEach(() => {
      mockPrismaService.clubs.findUnique.mockResolvedValue(club);
      mockPrismaService.activities.count.mockResolvedValue(1);
      mockPrismaService.classes.findMany.mockResolvedValue([]);
      mockPrismaService.users.findMany.mockResolvedValue([]);
      mockPrismaService.club_role_assignments.findMany.mockImplementation(
        fakeAssignments,
      );
    });

    it('adds the flat club_id and club_name of the owner section', async () => {
      mockPrismaService.activities.findUnique.mockResolvedValue(activity());

      const result: any = await service.findOne(1);

      expect(result.club_id).toBe(3);
      expect(result.club_name).toBe('Club Orión');
      // Nested objects stay as they were.
      expect(result.club_sections).toEqual(ownerSection);
      expect(result.instances).toEqual([
        { section_id: 7, club_id: 3, club_type_name: 'T7' },
        { section_id: 8, club_id: 3, club_type_name: 'T8' },
      ]);
      expect(result.section_attendance).toBeUndefined();
      expect(
        mockPrismaService.activities.findUnique.mock.calls[0][0].include
          .club_sections.select.clubs,
      ).toEqual({ select: { name: true } });
    });

    it('list without from/to keeps the created_at desc order and no date filter', async () => {
      mockPrismaService.activities.findMany.mockResolvedValue([activity()]);

      const result: any = await service.findByClub(3, {}, undefined, null);

      const args = mockPrismaService.activities.findMany.mock.calls[0][0];
      expect(args.orderBy).toEqual({ created_at: 'desc' });
      expect(args.where.AND).toBeUndefined();
      expect(result.data[0].club_id).toBe(3);
      expect(result.data[0].section_attendance).toBeUndefined();
      expect(
        mockPrismaService.club_role_assignments.findMany,
      ).not.toHaveBeenCalled();
    });

    it('list with from/to/sectionId filters by activity_date and participation, ordered by date', async () => {
      mockPrismaService.activities.findMany.mockResolvedValue([]);

      await service.findByClub(
        3,
        { from: '2026-04-01', to: '2026-06-30', sectionId: 8 },
        undefined,
        null,
      );

      const args = mockPrismaService.activities.findMany.mock.calls[0][0];
      expect(args.where.AND).toEqual([
        {
          activity_date: {
            gte: new Date('2026-04-01T00:00:00Z'),
            lt: new Date('2026-07-01T00:00:00Z'),
          },
        },
        {
          OR: [
            { club_section_id: 8 },
            {
              activity_instances: {
                some: { club_section_id: 8, active: true },
              },
            },
          ],
        },
      ]);
      expect(args.orderBy).toEqual([
        { activity_date: 'asc' },
        { activity_time: 'asc' },
        { activity_id: 'asc' },
      ]);
      expect(mockPrismaService.activities.count.mock.calls[0][0].where).toBe(
        args.where,
      );
    });

    it('a one-sided range bounds one end and still orders by date', async () => {
      mockPrismaService.activities.findMany.mockResolvedValue([]);

      await service.findByClub(3, { to: '2026-06-30' }, undefined, null);

      const args = mockPrismaService.activities.findMany.mock.calls[0][0];
      expect(args.where.AND).toEqual([
        { activity_date: { lt: new Date('2026-07-01T00:00:00Z') } },
      ]);
      expect(args.orderBy[0]).toEqual({ activity_date: 'asc' });
    });

    it('keeps the club-section actor scoped to its own section', async () => {
      mockPrismaService.activities.findMany.mockResolvedValue([]);

      await service.findByClub(
        3,
        { from: '2026-04-01', to: '2026-06-30', sectionId: 8 },
        undefined,
        7,
      );

      const where =
        mockPrismaService.activities.findMany.mock.calls[0][0].where;
      expect(where.activity_instances).toEqual({
        some: { active: true, club_section_id: 7 },
      });
    });

    it('coordinator read (B2): only activities a covered section takes part in, section_attendance of covered sections only', async () => {
      mockPrismaService.activities.findMany.mockResolvedValue([activity()]);

      const result: any = await service.findByClub(
        3,
        { from: '2026-04-01', to: '2026-06-30' },
        undefined,
        null,
        null,
        { sectionAttendance: true, coveredSectionIds: [8] },
      );

      const where =
        mockPrismaService.activities.findMany.mock.calls[0][0].where;
      expect(where.AND).toContainEqual({
        OR: [
          {
            OR: [
              { club_section_id: 8 },
              {
                activity_instances: {
                  some: { club_section_id: 8, active: true },
                },
              },
            ],
          },
        ],
      });
      expect(result.data[0].section_attendance).toEqual([
        { club_section_id: 8, present: 1, expected: 1 },
      ]);
    });

    it('coordinator read (B2) with no covered section answers an empty page without querying activities', async () => {
      const result = await service.findByClub(3, {}, undefined, null, null, {
        coveredSectionIds: [],
      });

      expect(result.data).toEqual([]);
      expect(mockPrismaService.activities.findMany).not.toHaveBeenCalled();
    });

    it('coordinator detail (B2): section_attendance of covered sections only', async () => {
      mockPrismaService.activities.findUnique.mockResolvedValue(activity());

      const result: any = await service.findOne(1, null, {
        sectionAttendance: true,
        coveredSectionIds: [7],
      });

      expect(
        result.section_attendance.map((row: any) => row.club_section_id),
      ).toEqual([7]);
    });

    describe('coordinator attendee narrowing on a joint activity', () => {
      // Profiles for whichever ids the service asks for, so the spec sees the
      // exact list that reached the response.
      beforeEach(() => {
        mockPrismaService.users.findMany.mockImplementation(async (args: any) =>
          args.where.user_id.in.map((id: string) => ({
            user_id: id,
            name: id,
            user_image: null,
          })),
        );
      });
      const ids = (rows: any[]) => rows.map((row) => row.user_id);

      it('getAttendance: a coordinator sees only attendees of the covered sections', async () => {
        mockPrismaService.activities.findUnique.mockResolvedValue(activity());

        const result: any = await service.getAttendance(1, [8]);

        expect(ids(result.attendees)).toEqual(['u8a']);
        expect(result.total_attendees).toBe(1);
        expect(mockPrismaService.users.findMany).toHaveBeenCalledTimes(1);
        const calls =
          mockPrismaService.club_role_assignments.findMany.mock.calls;
        expect(calls).toHaveLength(1);
        expect(calls[0][0].where.club_section_id).toEqual({ in: [8] });
      });

      it('getAttendance: a coordinator covering several sections sees the union, in attendee order', async () => {
        mockPrismaService.activities.findUnique.mockResolvedValue(activity());

        const result: any = await service.getAttendance(1, [8, 7]);

        expect(ids(result.attendees)).toEqual(['u7a', 'u7c', 'u8a']);
        expect(result.total_attendees).toBe(3);
      });

      it('getAttendance: without coveredSectionIds nothing changes and no assignments are read', async () => {
        mockPrismaService.activities.findUnique.mockResolvedValue(activity());

        const result: any = await service.getAttendance(1);

        expect(ids(result.attendees)).toEqual(['u7a', 'u7c', 'u8a', 'x1']);
        expect(result.total_attendees).toBe(4);
        expect(
          mockPrismaService.club_role_assignments.findMany,
        ).not.toHaveBeenCalled();
      });

      it('getAttendance: an empty coveredSectionIds covers nothing', async () => {
        mockPrismaService.activities.findUnique.mockResolvedValue(activity());

        const result: any = await service.getAttendance(1, []);

        // Same shape as an activity nobody attended.
        expect(result).toEqual({ activity_id: 1, attendees: [] });
        expect(mockPrismaService.users.findMany).not.toHaveBeenCalled();
        expect(
          mockPrismaService.club_role_assignments.findMany,
        ).not.toHaveBeenCalled();
      });

      it('getAttendance: a covered section outside the activity sees nobody', async () => {
        mockPrismaService.activities.findUnique.mockResolvedValue(activity());

        const result: any = await service.getAttendance(1, [9]);

        // Same shape as an activity nobody attended.
        expect(result).toEqual({ activity_id: 1, attendees: [] });
      });

      it('getAttendance: a non-joint activity keeps every attendee for its covered owner', async () => {
        mockPrismaService.activities.findUnique.mockResolvedValue(
          activity({ is_joint: false, activity_instances: [instance(7)] }),
        );

        const result: any = await service.getAttendance(1, [7]);

        expect(ids(result.attendees)).toEqual(['u7a', 'u7c', 'u8a', 'x1']);
        expect(
          mockPrismaService.club_role_assignments.findMany,
        ).not.toHaveBeenCalled();
      });

      it('findOne: attendee_profiles of a coordinator hold only the covered sections', async () => {
        mockPrismaService.activities.findUnique.mockResolvedValue(activity());

        const result: any = await service.findOne(1, null, {
          coveredSectionIds: [8],
        });

        expect(ids(result.attendee_profiles)).toEqual(['u8a']);
      });

      it('findOne: no coveredSectionIds keeps every attendee profile', async () => {
        mockPrismaService.activities.findUnique.mockResolvedValue(activity());

        const result: any = await service.findOne(1, null, {
          sectionAttendance: true,
        });

        expect(ids(result.attendee_profiles)).toEqual([
          'u7a',
          'u7c',
          'u8a',
          'x1',
        ]);
      });

      it('findOne: an empty coveredSectionIds gives empty attendee_profiles', async () => {
        mockPrismaService.activities.findUnique.mockResolvedValue(activity());

        const result: any = await service.findOne(1, null, {
          coveredSectionIds: [],
        });

        expect(result.attendee_profiles).toEqual([]);
        expect(mockPrismaService.users.findMany).not.toHaveBeenCalled();
      });

      it('findOne: a linked device still gets no member lists', async () => {
        mockPrismaService.activities.findUnique.mockResolvedValue(activity());

        const result: any = await service.findOne(1, null, {
          withoutMemberLists: true,
          coveredSectionIds: [8],
        });

        expect(result.attendee_profiles).toBeUndefined();
        expect(mockPrismaService.users.findMany).not.toHaveBeenCalled();
      });
    });

    it('list section_attendance: present over [from, to], expected on each date, ONE assignments query for the page', async () => {
      mockPrismaService.activities.findMany.mockResolvedValue([
        activity(),
        activity({
          activity_id: 2,
          is_joint: false,
          attendees: ['u7a', 'x1'],
          activity_instances: [instance(7)],
        }),
        activity({
          activity_id: 3,
          attendees: null,
          activity_date: day('2026-06-01'),
        }),
        activity({
          activity_id: 4,
          is_joint: false,
          attendees: [],
          activity_instances: [instance(7)],
        }),
      ]);
      mockPrismaService.activities.count.mockResolvedValue(4);

      const result: any = await listQuarter({ sectionAttendance: true });

      expect(
        result.data.map((row: any) => [
          row.activity_id,
          row.section_attendance,
        ]),
      ).toEqual([
        // u7c joined after 05-10: member of the period (present) but not
        // expected that day.
        [
          1,
          [
            { club_section_id: 7, present: 2, expected: 2 },
            { club_section_id: 8, present: 1, expected: 1 },
          ],
        ],
        [2, [{ club_section_id: 7, present: 2, expected: 2 }]],
        [
          3,
          [
            { club_section_id: 7, present: null, expected: 3 },
            { club_section_id: 8, present: null, expected: 1 },
          ],
        ],
        [4, [{ club_section_id: 7, present: 0, expected: 2 }]],
      ]);
      const calls = mockPrismaService.club_role_assignments.findMany.mock.calls;
      expect(calls).toHaveLength(1);
      const [args] = calls[0];
      expect(args.where.club_section_id).toEqual({ in: [7, 8] });
      expect(args.where.start_date).toEqual({
        lt: new Date('2026-07-01T00:00:00Z'),
      });
      expect(args.where.AND).toContainEqual({
        OR: [
          { end_date: null },
          { end_date: { gte: new Date('2026-04-01T00:00:00Z') } },
        ],
      });
      // No classes audience on the page: no class lookups.
      expect(mockPrismaService.enrollments.findMany).not.toHaveBeenCalled();
      expect(
        mockPrismaService.ecclesiastical_years.findMany,
      ).not.toHaveBeenCalled();
    });

    it('list with classes audiences still uses a fixed number of queries', async () => {
      classesFixture();
      mockPrismaService.activities.findMany.mockResolvedValue([
        activity({ audience: 'classes', classes: [21] }),
        activity({ activity_id: 2, audience: 'classes', classes: [21] }),
        activity({ activity_id: 3, audience: 'board' }),
      ]);

      await listQuarter({ sectionAttendance: true });

      expect(
        mockPrismaService.club_role_assignments.findMany,
      ).toHaveBeenCalledTimes(1);
      expect(
        mockPrismaService.ecclesiastical_years.findMany,
      ).toHaveBeenCalledTimes(1);
      expect(mockPrismaService.club_sections.findMany).toHaveBeenCalledTimes(1);
      expect(mockPrismaService.enrollments.findMany).toHaveBeenCalledTimes(1);
      expect(
        mockPrismaService.enrollments.findMany.mock.calls[0][0].where,
      ).toEqual({
        user_id: { in: ['u7a', 'u7b', 'u7c', 'u8a'] },
        active: true,
        record_kind: 'OPERATIONAL',
        ecclesiastical_year_id: { in: [5] },
        classes: { club_type_id: { in: [1, 2] } },
      });
    });

    it.each([
      ['all', {}, [2, 1]],
      ['board', { audience: 'board' }, [1, 0]],
      // Section 7: u7a (class 21) + u7b (board). Section 8: u8a's class 21
      // is of another club type.
      ['classes', { audience: 'classes', classes: [21] }, [2, 0]],
      [
        'non-joint',
        { is_joint: false, activity_instances: [instance(7)] },
        [2],
      ],
    ])(
      'list and detail give the same expected (%s)',
      async (_label, over, expected) => {
        classesFixture();
        mockPrismaService.activities.findMany.mockResolvedValue([
          activity(over),
        ]);
        mockPrismaService.activities.findUnique.mockResolvedValue(
          activity(over),
        );

        // A one-month list range against the detail's whole quarter.
        const list: any = await service.findByClub(
          3,
          { from: '2026-05-01', to: '2026-05-31' },
          undefined,
          null,
          null,
          { sectionAttendance: true },
        );
        const detail: any = await service.findOne(1, null, {
          sectionAttendance: true,
        });

        const fromList = list.data[0].section_attendance.map(
          (entry: any) => entry.expected,
        );
        const fromDetail = detail.section_attendance.map(
          (entry: any) => entry.expected,
        );
        expect(fromList).toEqual(expected);
        expect(fromDetail).toEqual(fromList);
      },
    );

    it('detail: present narrows with the quarter (calendar without a year row), one assignments query', async () => {
      mockPrismaService.activities.findUnique.mockResolvedValue(activity());

      const result: any = await service.findOne(1, null, {
        sectionAttendance: true,
      });

      expect(result.section_attendance).toEqual([
        { club_section_id: 7, present: 2, expected: 2 },
        { club_section_id: 8, present: 1, expected: 1 },
      ]);
      const calls = mockPrismaService.club_role_assignments.findMany.mock.calls;
      expect(calls).toHaveLength(1);
      expect(calls[0][0].where.start_date).toEqual({
        lt: new Date('2026-07-01T00:00:00Z'),
      });
      expect(calls[0][0].where.AND).toContainEqual({
        OR: [
          { end_date: null },
          { end_date: { gte: new Date('2026-04-01T00:00:00Z') } },
        ],
      });
      expect(mockPrismaService.enrollments.findMany).not.toHaveBeenCalled();
    });

    it('detail: the quarter counts from the start of the ecclesiastical year (Sep-Aug)', async () => {
      mockPrismaService.activities.findUnique.mockResolvedValue(activity());
      mockPrismaService.ecclesiastical_years.findFirst.mockResolvedValue({
        start_date: day('2025-09-01'),
        end_date: day('2026-08-31'),
      });

      await service.findOne(1, null, { sectionAttendance: true });

      // 2026-05-10 is in Q3 of a Sep-Aug year: March to May.
      const calls = mockPrismaService.club_role_assignments.findMany.mock.calls;
      expect(calls[0][0].where.start_date).toEqual({
        lt: new Date('2026-06-01T00:00:00Z'),
      });
      expect(calls[0][0].where.AND).toContainEqual({
        OR: [
          { end_date: null },
          { end_date: { gte: new Date('2026-03-01T00:00:00Z') } },
        ],
      });
    });

    it('detail without activity_date returns an empty section_attendance', async () => {
      mockPrismaService.activities.findUnique.mockResolvedValue(
        activity({ activity_date: null }),
      );

      const result: any = await service.findOne(1, null, {
        sectionAttendance: true,
      });

      expect(result.section_attendance).toEqual([]);
    });

    it('a linked device never gets section_attendance (list and detail)', async () => {
      mockPrismaService.activities.findMany.mockResolvedValue([activity()]);
      mockPrismaService.activities.findUnique.mockResolvedValue(activity());

      const list: any = await listQuarter({
        sectionAttendance: true,
        withoutMemberLists: true,
      });
      const detail: any = await service.findOne(1, null, {
        sectionAttendance: true,
        withoutMemberLists: true,
      });

      expect(list.data[0].attendees).toBeUndefined();
      expect(list.data[0].section_attendance).toBeUndefined();
      expect(detail.attendees).toBeUndefined();
      expect(detail.section_attendance).toBeUndefined();
      expect(
        mockPrismaService.club_role_assignments.findMany,
      ).not.toHaveBeenCalled();
    });

    it('roster: keeps the five fields, dedupe and order, and adds each member sections', async () => {
      mockPrismaService.activities.findUnique.mockResolvedValue({
        activity_id: 1,
        platform: 0,
        club_section_id: 7,
        attendees: ['u-both'],
        rsvp: null,
        activity_instances: [{ club_section_id: 7 }, { club_section_id: 8 }],
      });
      const person = (id: string, name: string) => ({
        user_id: id,
        name,
        paternal_last_name: 'Paz',
        maternal_last_name: null,
        user_image: null,
      });
      // Newest assignment first (orderBy start_date desc): u-both's section 8
      // assignment wins the dedupe.
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        {
          user_id: 'u-both',
          club_section_id: 8,
          roles: { role_name: 'counselor' },
          club_sections: { club_type_id: 2 },
          users: person('u-both', 'Beto'),
        },
        {
          user_id: 'u-one',
          club_section_id: 7,
          roles: { role_name: 'member' },
          club_sections: { club_type_id: 1 },
          users: person('u-one', 'Ana'),
        },
        {
          user_id: 'u-both',
          club_section_id: 7,
          roles: { role_name: 'member' },
          club_sections: { club_type_id: 1 },
          users: person('u-both', 'Beto'),
        },
      ]);
      mockPrismaService.enrollments.findMany.mockResolvedValue([
        { user_id: 'u-one', classes: { name: 'Amigo', club_type_id: 1 } },
        { user_id: 'u-one', classes: { name: 'Viejo', club_type_id: 1 } },
        { user_id: 'u-both', classes: { name: 'Guía', club_type_id: 1 } },
      ]);

      const result = await service.getAttendanceRoster(1);

      expect(result.members).toEqual([
        {
          user_id: 'u-one',
          name: 'Ana Paz',
          user_image: null,
          rsvp: null,
          confirmed: false,
          club_section_id: 7,
          club_section_ids: [7],
          sections: [
            { club_section_id: 7, role_name: 'member', class_name: 'Amigo' },
          ],
        },
        {
          user_id: 'u-both',
          name: 'Beto Paz',
          user_image: null,
          rsvp: null,
          confirmed: true,
          club_section_id: 8,
          club_section_ids: [7, 8],
          sections: [
            { club_section_id: 7, role_name: 'member', class_name: 'Guía' },
            { club_section_id: 8, role_name: 'counselor', class_name: null },
          ],
        },
      ]);
      // One class query for the whole roster, current year.
      expect(mockPrismaService.enrollments.findMany).toHaveBeenCalledTimes(1);
      expect(
        mockPrismaService.enrollments.findMany.mock.calls[0][0].where,
      ).toEqual({
        user_id: { in: ['u-both', 'u-one'] },
        active: true,
        record_kind: 'OPERATIONAL',
        ecclesiastical_year_id: 9,
        classes: { club_type_id: { in: [2, 1] } },
      });
    });

    it('series lists every session in date order, cancelled ones included', async () => {
      mockPrismaService.activity_series.findUnique.mockResolvedValue({
        activity_series_id: 4,
        club_id: 3,
        ecclesiastical_year_id: 9,
        name: 'Reunión',
        description: null,
        club_type_id: 1,
        club_section_id: 7,
        is_joint: false,
        activity_time: '10:00',
        duration_days: 0,
        activity_place: 'Iglesia',
        platform: 0,
        activity_type_id: 1,
        first_date: new Date('2026-03-01T00:00:00Z'),
        kind: 'weekly',
        interval_days: null,
        weekdays: [7],
        until_date: new Date('2026-03-15T00:00:00Z'),
        active: true,
        activity_series_sections: [{ club_section_id: 7 }],
      });
      mockPrismaService.activities.findMany.mockResolvedValue([
        {
          activity_id: 11,
          active: true,
          activity_date: new Date('2026-03-01T00:00:00Z'),
          activity_time: '10:00',
        },
        {
          activity_id: 12,
          active: false,
          activity_date: new Date('2026-03-08T00:00:00Z'),
          activity_time: '10:30',
        },
      ]);

      const result = await service.findActivitySeries(
        4,
        new Date('2026-03-05T18:00:00Z'),
      );

      expect(result.sessions).toEqual([
        {
          activity_id: 11,
          activity_date: '2026-03-01',
          activity_time: '10:00',
          active: true,
        },
        {
          activity_id: 12,
          activity_date: '2026-03-08',
          activity_time: '10:30',
          active: false,
        },
      ]);
      expect(result.counts).toEqual({
        total: 2,
        active: 1,
        upcoming: 0,
        past: 1,
      });
      expect(
        mockPrismaService.activities.findMany.mock.calls[0][0].orderBy,
      ).toEqual([{ activity_date: 'asc' }, { activity_id: 'asc' }]);
    });

    describe('B3: series and section_members', () => {
      const seriesRow = {
        activity_series_id: 4,
        kind: 'weekly',
        interval_days: null,
        weekdays: [7],
        until_date: day('2026-06-28'),
      };
      const expectedSeries = {
        activity_series_id: 4,
        kind: 'weekly',
        interval_days: null,
        weekdays: [7],
        until_date: '2026-06-28',
      };
      const clubWithStates = {
        club_id: 3,
        club_sections: [
          { club_section_id: 7, club_type_id: 1, active: true },
          { club_section_id: 8, club_type_id: 2, active: true },
          { club_section_id: 9, club_type_id: 3, active: false },
          { club_section_id: 10, club_type_id: 4, active: true },
        ],
      };
      /** The section_members query: the one bounded to a single day. */
      const todayCalls = () =>
        mockPrismaService.club_role_assignments.findMany.mock.calls.filter(
          ([args]: any[]) =>
            args.where.start_date.lt.getTime() -
              args.where.AND[1].OR[1].end_date.gte.getTime() ===
            24 * 60 * 60 * 1000,
        );

      beforeEach(() => {
        mockPrismaService.clubs.findUnique.mockResolvedValue(clubWithStates);
        jest.useFakeTimers({
          now: new Date('2026-05-15T18:00:00Z'),
          doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
        });
      });

      afterEach(() => {
        jest.useRealTimers();
      });

      it('series: the recurrence on list and detail, null for a one-off activity', async () => {
        mockPrismaService.activities.findMany.mockResolvedValue([
          activity({ activity_series_id: 4, activity_series: seriesRow }),
          activity({
            activity_id: 2,
            activity_series_id: null,
            activity_series: null,
          }),
        ]);
        mockPrismaService.activities.findUnique.mockResolvedValue(
          activity({ activity_series_id: 4, activity_series: seriesRow }),
        );

        const list: any = await service.findByClub(3, {}, undefined, null);
        const detail: any = await service.findOne(1);

        expect(list.data.map((row: any) => row.series)).toEqual([
          expectedSeries,
          null,
        ]);
        // The flat id stays; the raw relation is not echoed.
        expect(list.data[0].activity_series_id).toBe(4);
        expect(list.data[0].activity_series).toBeUndefined();
        expect(detail.series).toEqual(expectedSeries);
        expect(
          mockPrismaService.activities.findMany.mock.calls[0][0].include
            .activity_series,
        ).toEqual({
          select: {
            activity_series_id: true,
            kind: true,
            interval_days: true,
            weekdays: true,
            until_date: true,
          },
        });
      });

      it('section_members: every active section, people covering today, zeros listed, one query', async () => {
        mockPrismaService.activities.findMany.mockResolvedValue([activity()]);

        const result: any = await listQuarter({ sectionAttendance: true });

        // 2026-05-15: u7c only joins on 05-20; u8x ended in March; 9 is inactive.
        expect(result.section_members).toEqual([
          { club_section_id: 7, members: 2 },
          { club_section_id: 8, members: 1 },
          { club_section_id: 10, members: 0 },
        ]);
        const calls = todayCalls();
        expect(calls).toHaveLength(1);
        expect(calls[0][0].where.club_section_id).toEqual({ in: [7, 8, 10] });
        expect(calls[0][0].where.start_date).toEqual({
          lt: day('2026-05-16'),
        });
        expect(Object.keys(result)).toEqual([
          'data',
          'meta',
          'section_members',
        ]);
      });

      it('section_members: a coordinator gets only the covered sections', async () => {
        mockPrismaService.activities.findMany.mockResolvedValue([activity()]);

        const result: any = await listQuarter({
          sectionAttendance: true,
          coveredSectionIds: [8, 9],
        } as any);

        expect(result.section_members).toEqual([
          { club_section_id: 8, members: 1 },
        ]);
      });

      it('section_members: a coordinator covering nothing gets an empty list', async () => {
        const result: any = await listQuarter({
          sectionAttendance: true,
          coveredSectionIds: [],
        } as any);

        expect(result.data).toEqual([]);
        expect(result.section_members).toEqual([]);
      });

      it('section_members: a club-section actor gets only its own section', async () => {
        mockPrismaService.activities.findMany.mockResolvedValue([]);
        mockPrismaService.ecclesiastical_years.findFirst.mockResolvedValue(
          null,
        );

        const result: any = await service.findByClub(
          3,
          { from: '2026-04-01', to: '2026-06-30' },
          undefined,
          7,
          'u7a',
          { sectionAttendance: true },
        );

        expect(result.section_members).toEqual([
          { club_section_id: 7, members: 2 },
        ]);
      });

      it('section_members is absent without the include and for a linked device', async () => {
        mockPrismaService.activities.findMany.mockResolvedValue([activity()]);

        const plain: any = await listQuarter({});
        const device: any = await listQuarter({
          sectionAttendance: true,
          withoutMemberLists: true,
        });

        expect(plain).not.toHaveProperty('section_members');
        expect(device).not.toHaveProperty('section_members');
        expect(
          mockPrismaService.club_role_assignments.findMany,
        ).not.toHaveBeenCalled();
      });
    });
  });
});
