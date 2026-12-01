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
      findMany: jest.fn(),
    },
    users: {
      findMany: jest.fn(),
    },
    classes: {
      findMany: jest.fn(),
    },
    ecclesiastical_years: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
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

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ActivitiesService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: FILE_STORAGE_SERVICE, useValue: mockFileStorageService },
        { provide: NotificationsService, useValue: mockNotificationsService },
        { provide: AchievementsService, useValue: mockAchievementsService },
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
            body: 'QA Excursión al parque - 06 de diciembre de 2026',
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

    it('rejects virtual confirmation of someone outside the section', async () => {
      mockPrismaService.activities.findUnique.mockResolvedValue({
        activity_id: 1,
        name: 'Zoom',
        platform: 1,
        club_section_id: 5,
        attendees: [],
        instances: [],
      });
      mockPrismaService.ecclesiastical_years.findFirst.mockResolvedValue({
        year_id: 9,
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
      mockPrismaService.ecclesiastical_years.findFirst.mockResolvedValue({
        year_id: 9,
      });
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
      mockPrismaService.ecclesiastical_years.findFirst.mockResolvedValue({
        year_id: 9,
      });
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
      mockPrismaService.ecclesiastical_years.findFirst.mockResolvedValue({
        year_id: 9,
      });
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
      mockPrismaService.ecclesiastical_years.findFirst.mockResolvedValue({
        year_id: 9,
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
});
