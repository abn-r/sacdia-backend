import { Test, TestingModule } from '@nestjs/testing';
import { CamporeeEventsService } from './camporee-events.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import {
  FILE_STORAGE_SERVICE,
  StorageBucketAlias,
} from '../common/services/file-storage.service';
import { CamporeeStaffService } from '../camporee-staff/camporee-staff.service';
import {
  AppNotFoundException,
  AppBadRequestException,
  AppConflictException,
  AppUnprocessableEntityException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { CamporeeEventStatusDto } from './dto';

// ─── Mock factories ────────────────────────────────────────────────────────

const makePrismaMock = () => {
  const mock = {
    local_camporees: {
      findUnique: jest.fn(),
    },
    union_camporees: {
      findUnique: jest.fn(),
    },
    camporee_event_types: {
      findUnique: jest.fn(),
    },
    camporee_event_templates: {
      findUnique: jest.fn(),
    },
    camporee_event_rubrics: {
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
    },
    camporee_events: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
    },
    camporee_event_schedule_blocks: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
      create: jest.fn(),
    },
    camporee_event_staff_assignments: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      updateMany: jest.fn(),
      create: jest.fn(),
    },
    camporee_event_honors: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
    camporee_event_attachments: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
      aggregate: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    honors: {
      findMany: jest.fn(),
    },
    camporee_clubs: {
      findFirst: jest.fn(),
    },
    $transaction: jest.fn((input: any) =>
      typeof input === 'function' ? input(mock) : Promise.all(input),
    ),
  };
  return mock;
};

// ─── Fixtures ─────────────────────────────────────────────────────────────

const ACTOR_ID = 'actor-uuid';

const baseLocalCamporee = {
  local_camporee_id: 1,
  name: 'Camporee Metropolitano 2026',
  active: true,
  start_date: new Date('2026-07-01T00:00:00.000Z'),
  agenda_visible_from: new Date('2026-07-01T00:00:00.000Z'),
  includes_adventurers: true,
  includes_pathfinders: true,
  includes_master_guides: false,
};

const baseEventType = {
  event_type_id: 1,
  code: 'technical',
  name: 'Técnico',
  active: true,
};

const baseTemplate = {
  event_template_id: 1,
  scope: 'union',
  union_id: 10,
  local_field_id: null,
  event_type_id: 1,
  title: 'Orden Cerrado',
  description: null,
  requirements: null,
  development: null,
  prerequisites: null,
  materials: null,
  auxiliaries: null,
  max_points: 100,
  scoring_enabled: false,
  rubrics: [],
  min_points: 0,
  penalties: [],
  participants_mode: 'count',
  participants_count: 8,
  participants_by_class: null,
  duration_seconds: null,
  active: true,
  created_by: ACTOR_ID,
  modified_by: ACTOR_ID,
};

const baseEvent = {
  camporee_event_id: 1,
  local_camporee_id: 1,
  union_camporee_id: null,
  event_template_id: null,
  event_type_id: 1,
  title: 'Orden Cerrado',
  description: null,
  requirements: null,
  development: null,
  prerequisites: null,
  materials: null,
  auxiliaries: null,
  max_points: 100,
  scoring_enabled: false,
  min_points: 0,
  penalties: [],
  participants_mode: 'count',
  participants_count: 8,
  participants_by_class: null,
  duration_seconds: null,
  display_order: 0,
  active: true,
  // Agenda fields
  day_number: 1,
  starts_at: null,
  ends_at: null,
  venue_id: null,
  leader_user_id: null,
  leader_name_override: null,
  leader_role: null,
  sections: [],
  display_category: 'logistico',
  status: 'programado' as CamporeeEventStatusDto,
  capacity: null,
  registered_count: 0,
  created_at: new Date(),
  modified_at: new Date(),
  created_by: ACTOR_ID,
  modified_by: ACTOR_ID,
};

// ─── Tests ────────────────────────────────────────────────────────────────

describe('CamporeeEventsService', () => {
  let service: CamporeeEventsService;
  let prisma: ReturnType<typeof makePrismaMock>;
  let fileStorage: any;

  beforeEach(async () => {
    prisma = makePrismaMock();
    prisma.camporee_event_schedule_blocks.findMany.mockResolvedValue([]);
    prisma.camporee_event_staff_assignments.findMany.mockResolvedValue([]);
    prisma.camporee_event_honors.findMany.mockResolvedValue([]);
    prisma.honors.findMany.mockResolvedValue([]);
    prisma.camporee_event_attachments.findMany.mockResolvedValue([]);
    fileStorage = {
      upload: jest
        .fn()
        .mockResolvedValue({ key: 'camporee-events/1/k.pdf', url: 'u' }),
      deleteMany: jest.fn().mockResolvedValue(undefined),
      getSignedDownloadUrl: jest
        .fn()
        .mockImplementation(async (_a: string, key: string) => `signed:${key}`),
    };
    prisma.camporee_event_staff_assignments.findFirst.mockResolvedValue({
      camporee_event_staff_assignment_id: 'staff-assignment-id',
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CamporeeEventsService,
        { provide: PrismaService, useValue: prisma },
        { provide: FILE_STORAGE_SERVICE, useValue: fileStorage },
        {
          provide: CamporeeStaffService,
          useValue: { assertStaffBelongsToEventCamporee: jest.fn() },
        },
        {
          provide: AuthorizationContextService,
          useValue: {
            resolveUserAuthorization: jest.fn().mockResolvedValue({
              authorization: {
                effective: { permissions: [] },
              },
            }),
          },
        },
      ],
    }).compile();

    service = module.get<CamporeeEventsService>(CamporeeEventsService);
  });

  // ── listEvents ───────────────────────────────────────────────────────────

  describe('listEvents', () => {
    it('throws not found for non-existent local camporee', async () => {
      prisma.local_camporees.findUnique.mockResolvedValue(null);
      await expect(service.listEvents(999, 'local')).rejects.toBeInstanceOf(
        AppNotFoundException,
      );
    });

    it('returns events for a local camporee', async () => {
      prisma.local_camporees.findUnique.mockResolvedValue(baseLocalCamporee);
      prisma.camporee_events.findMany.mockResolvedValue([baseEvent]);
      prisma.camporee_events.count.mockResolvedValue(1);
      const result = await service.listEvents(1, 'local');
      expect(result.data).toEqual([
        {
          ...baseEvent,
          agenda_visible: true,
          schedule_blocks: [],
          staff_assignments: [],
          honors: [],
          attachments: [],
        },
      ]);
      expect(result.total).toBe(1);
    });
  });

  describe('listEvents q search', () => {
    it('escapes LIKE wildcards in q for title and description', async () => {
      prisma.local_camporees.findUnique.mockResolvedValue(baseLocalCamporee);
      prisma.camporee_events.findMany.mockResolvedValue([]);
      prisma.camporee_events.count.mockResolvedValue(0);

      await service.listEvents(1, 'local', { q: '50%_off' });

      const { where } = prisma.camporee_events.findMany.mock.calls[0][0];
      const escaped = '50\\%\\_off';
      expect(where.AND).toEqual([
        {
          OR: [
            { title: { contains: escaped, mode: 'insensitive' } },
            { description: { contains: escaped, mode: 'insensitive' } },
          ],
        },
      ]);
    });

    it('keeps the section filter when q is also present', async () => {
      prisma.local_camporees.findUnique.mockResolvedValue(baseLocalCamporee);
      prisma.camporee_events.findMany.mockResolvedValue([]);
      prisma.camporee_events.count.mockResolvedValue(0);

      await service.listEvents(1, 'local', {
        section: 'adventurers',
        q: 'fogata',
      });

      const { where } = prisma.camporee_events.findMany.mock.calls[0][0];
      expect(where.OR).toBeUndefined();
      expect(where.AND).toEqual([
        {
          OR: [
            { sections: { has: 'adventurers' } },
            { sections: { equals: [] } },
          ],
        },
        {
          OR: [
            { title: { contains: 'fogata', mode: 'insensitive' } },
            { description: { contains: 'fogata', mode: 'insensitive' } },
          ],
        },
      ]);
      // count must use the very same where
      expect(prisma.camporee_events.count).toHaveBeenCalledWith({ where });
    });

    it('applies only the section filter when q is absent', async () => {
      prisma.local_camporees.findUnique.mockResolvedValue(baseLocalCamporee);
      prisma.camporee_events.findMany.mockResolvedValue([]);
      prisma.camporee_events.count.mockResolvedValue(0);

      await service.listEvents(1, 'local', { section: 'pathfinders' });

      const { where } = prisma.camporee_events.findMany.mock.calls[0][0];
      expect(where.AND).toEqual([
        {
          OR: [
            { sections: { has: 'pathfinders' } },
            { sections: { equals: [] } },
          ],
        },
      ]);
    });
  });

  // ── getEvent ─────────────────────────────────────────────────────────────

  describe('getEvent', () => {
    it('throws not found for non-existent or inactive event', async () => {
      prisma.camporee_events.findFirst.mockResolvedValue(null);

      await expect(service.getEvent(999)).rejects.toBeInstanceOf(
        AppNotFoundException,
      );

      expect(prisma.camporee_events.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { camporee_event_id: 999, active: true },
        }),
      );
    });

    it('returns an active event with timeline relations', async () => {
      const event = {
        ...baseEvent,
        event_type: baseEventType,
        leader: null,
        venue: null,
      };
      prisma.camporee_events.findFirst.mockResolvedValue(event);

      const result = await service.getEvent(1);

      expect(result).toEqual({
        ...event,
        agenda_visible: true,
        schedule_blocks: [],
        staff_assignments: [],
        honors: [],
        attachments: [],
      });
      expect(prisma.camporee_events.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { camporee_event_id: 1, active: true },
          include: expect.objectContaining({
            event_type: true,
            leader: expect.any(Object),
            venue: expect.any(Object),
          }),
        }),
      );
    });
  });

  // ── createEvent ──────────────────────────────────────────────────────────

  describe('createEvent', () => {
    it('throws not found when camporee does not exist', async () => {
      prisma.local_camporees.findUnique.mockResolvedValue(null);
      await expect(
        service.createEvent(
          999,
          'local',
          {
            event_type_id: 1,
            title: 'Test',
            max_points: 100,
            participants_mode: 'count',
            participants_count: 5,
          },
          ACTOR_ID,
        ),
      ).rejects.toBeInstanceOf(AppNotFoundException);
    });

    it('throws bad request when max_points < min_points', async () => {
      prisma.local_camporees.findUnique.mockResolvedValue(baseLocalCamporee);
      await expect(
        service.createEvent(
          1,
          'local',
          {
            event_type_id: 1,
            title: 'Test',
            max_points: 5,
            min_points: 10,
            participants_mode: 'count',
            participants_count: 5,
          },
          ACTOR_ID,
        ),
      ).rejects.toBeInstanceOf(AppBadRequestException);
    });

    it('creates event with auto display_order', async () => {
      prisma.local_camporees.findUnique.mockResolvedValue(baseLocalCamporee);
      prisma.camporee_event_types.findUnique.mockResolvedValue(baseEventType);
      prisma.camporee_events.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          ...baseEvent,
          event_type: baseEventType,
          leader: null,
          venue: null,
        });
      prisma.camporee_events.create.mockResolvedValue({
        ...baseEvent,
        event_type: baseEventType,
        leader: null,
        venue: null,
      });

      const result = await service.createEvent(
        1,
        'local',
        {
          event_type_id: 1,
          title: 'Orden Cerrado',
          max_points: 100,
          participants_mode: 'count',
          participants_count: 8,
        },
        ACTOR_ID,
      );

      expect(result.camporee_event_id).toBe(1);
      const createCall = prisma.camporee_events.create.mock.calls[0][0];
      expect(createCall.data.display_order).toBe(0);
      expect(createCall.data.day_number).toBe(1);
      expect(createCall.data.status).toBe('programado');
    });
  });

  // ── createFromTemplate ───────────────────────────────────────────────────

  describe('createFromTemplate', () => {
    it('throws not found for non-existent template', async () => {
      prisma.local_camporees.findUnique.mockResolvedValue(baseLocalCamporee);
      prisma.camporee_event_templates.findUnique.mockResolvedValue(null);
      await expect(
        service.createFromTemplate(1, 'local', 999, {}, ACTOR_ID),
      ).rejects.toBeInstanceOf(AppNotFoundException);
    });

    it('clones competition fields, sets agenda defaults (not cloned)', async () => {
      const clonedEvent = {
        ...baseEvent,
        event_template_id: 1,
        title: 'Orden Cerrado',
        day_number: 1,
        status: 'programado',
        sections: [],
      };
      prisma.local_camporees.findUnique.mockResolvedValue(baseLocalCamporee);
      prisma.camporee_event_templates.findUnique.mockResolvedValue(
        baseTemplate,
      );
      prisma.camporee_events.findFirst.mockResolvedValue(null);
      prisma.camporee_events.create.mockResolvedValue(clonedEvent);

      const result = await service.createFromTemplate(
        1,
        'local',
        1,
        {},
        ACTOR_ID,
      );

      expect(result.event_template_id).toBe(1);
      // Verify clone data: agenda fields at defaults
      const createCall = prisma.camporee_events.create.mock.calls[0][0];
      expect(createCall.data.day_number).toBe(1);
      expect(createCall.data.status).toBe('programado');
      expect(createCall.data.sections).toEqual([]);
    });

    it('copies reusable template rubrics into the event when scoring is enabled', async () => {
      const scoringTemplate = {
        ...baseTemplate,
        scoring_enabled: true,
        rubrics: [
          {
            camporee_event_template_rubric_id: 1,
            event_template_id: 1,
            title: 'Alineación',
            description: null,
            max_points: 40,
            display_order: 0,
            active: true,
          },
          {
            camporee_event_template_rubric_id: 2,
            event_template_id: 1,
            title: 'Técnica',
            description: 'Ejecución',
            max_points: 60,
            display_order: 1,
            active: true,
          },
        ],
      };
      prisma.local_camporees.findUnique.mockResolvedValue(baseLocalCamporee);
      prisma.camporee_event_templates.findUnique.mockResolvedValue(
        scoringTemplate,
      );
      prisma.camporee_events.findFirst.mockResolvedValue(null);
      prisma.camporee_events.create.mockResolvedValue({
        ...baseEvent,
        event_template_id: 1,
        scoring_enabled: true,
      });

      await service.createFromTemplate(1, 'local', 1, {}, ACTOR_ID);

      const createCall = prisma.camporee_events.create.mock.calls[0][0];
      expect(createCall.data.scoring_enabled).toBe(true);
      expect(prisma.camporee_event_rubrics.create).toHaveBeenCalledTimes(2);
      expect(prisma.camporee_event_rubrics.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            camporee_event_id: 1,
            title: 'Alineación',
            max_points: 40,
          }),
        }),
      );
    });

    it('rejects max_points override when it breaks template rubric total', async () => {
      prisma.local_camporees.findUnique.mockResolvedValue(baseLocalCamporee);
      prisma.camporee_event_templates.findUnique.mockResolvedValue({
        ...baseTemplate,
        scoring_enabled: true,
        rubrics: [{ title: 'Alineación', max_points: 100, display_order: 0 }],
      });
      prisma.camporee_events.findFirst.mockResolvedValue(null);

      await expect(
        service.createFromTemplate(1, 'local', 1, { max_points: 90 }, ACTOR_ID),
      ).rejects.toBeInstanceOf(AppBadRequestException);
    });
  });

  // ── updateEvent ──────────────────────────────────────────────────────────

  describe('updateEvent', () => {
    it('throws not found for non-existent event', async () => {
      prisma.camporee_events.findUnique.mockResolvedValue(null);
      await expect(
        service.updateEvent(999, { title: 'X' }, ACTOR_ID),
      ).rejects.toBeInstanceOf(AppNotFoundException);
    });

    it('updates event fields including agenda', async () => {
      const updated = {
        ...baseEvent,
        title: 'Updated',
        day_number: 2,
        event_type: baseEventType,
        leader: null,
        venue: null,
      };
      prisma.camporee_events.findUnique.mockResolvedValue(baseEvent);
      prisma.camporee_events.update.mockResolvedValue(updated);

      const result = await service.updateEvent(
        1,
        { title: 'Updated', day_number: 2 },
        ACTOR_ID,
      );
      expect(result.title).toBe('Updated');
      expect(result).toMatchObject({
        schedule_blocks: [],
        staff_assignments: [],
        honors: [],
      });
    });

    it('rejects max_points that does not match active rubric sum', async () => {
      prisma.camporee_events.findUnique.mockResolvedValue({
        ...baseEvent,
        scoring_enabled: true,
        max_points: 100,
      });
      prisma.camporee_event_rubrics.findMany.mockResolvedValue([
        { max_points: 40 },
        { max_points: 60 },
      ]);

      await expect(
        service.updateEvent(1, { max_points: 1000 }, ACTOR_ID),
      ).rejects.toMatchObject({
        code: ErrorCode.CAMPOREE_SCORING_RUBRIC_SUM_MISMATCH,
      });
    });

    it('skips rubric sum check when scoring is enabled but no active rubrics exist', async () => {
      const updated = {
        ...baseEvent,
        scoring_enabled: true,
        max_points: 1000,
        event_type: baseEventType,
        leader: null,
        venue: null,
      };
      prisma.camporee_events.findUnique.mockResolvedValue({
        ...baseEvent,
        scoring_enabled: true,
        max_points: 100,
      });
      prisma.camporee_event_rubrics.findMany.mockResolvedValue([]);
      prisma.camporee_events.update.mockResolvedValue(updated);

      const result = await service.updateEvent(
        1,
        { max_points: 1000 },
        ACTOR_ID,
      );
      expect(result.max_points).toBe(1000);
    });
  });

  // ── deleteEvent ──────────────────────────────────────────────────────────

  describe('deleteEvent', () => {
    it('throws not found for non-existent event', async () => {
      prisma.camporee_events.findUnique.mockResolvedValue(null);
      await expect(service.deleteEvent(999, ACTOR_ID)).rejects.toBeInstanceOf(
        AppNotFoundException,
      );
    });

    it('soft deletes the event', async () => {
      const deleted = { ...baseEvent, active: false };
      prisma.camporee_events.findUnique.mockResolvedValue(baseEvent);
      prisma.camporee_events.update.mockResolvedValue(deleted);

      const result = await service.deleteEvent(1, ACTOR_ID);
      expect(result.active).toBe(false);
    });
  });

  // ── reorderEvent ─────────────────────────────────────────────────────────

  describe('reorderEvent', () => {
    it('updates display_order', async () => {
      const reordered = { ...baseEvent, display_order: 5 };
      prisma.camporee_events.findUnique.mockResolvedValue(baseEvent);
      prisma.camporee_events.update.mockResolvedValue(reordered);

      const result = await service.reorderEvent(
        1,
        { display_order: 5 },
        ACTOR_ID,
      );
      expect(result.display_order).toBe(5);
    });
  });

  // ── validateSectionsAgainstCamporee ──────────────────────────────────────

  describe('validateSectionsAgainstCamporee', () => {
    it('passes for empty sections (Spec 4.3)', async () => {
      // No DB call expected for empty array
      await expect(
        service.validateSectionsAgainstCamporee([], { local_camporee_id: 1 }),
      ).resolves.toBeUndefined();
      expect(prisma.local_camporees.findUnique).not.toHaveBeenCalled();
    });

    it('passes for valid subset (Spec 4.1)', async () => {
      prisma.local_camporees.findUnique.mockResolvedValue(baseLocalCamporee);
      await expect(
        service.validateSectionsAgainstCamporee(
          ['adventurers', 'pathfinders'],
          { local_camporee_id: 1 },
        ),
      ).resolves.toBeUndefined();
    });

    it('throws bad request for invalid section (Spec 4.2)', async () => {
      prisma.local_camporees.findUnique.mockResolvedValue(baseLocalCamporee);
      await expect(
        service.validateSectionsAgainstCamporee(
          ['master_guides'], // not enabled
          { local_camporee_id: 1 },
        ),
      ).rejects.toBeInstanceOf(AppBadRequestException);
    });
  });

  // ── validateLeader ───────────────────────────────────────────────────────

  describe('validateLeader', () => {
    it('passes when only leader_user_id is set (Spec 3.1)', () => {
      expect(() =>
        service.validateLeader({
          leader_user_id: 'abc',
          leader_name_override: undefined,
        }),
      ).not.toThrow();
    });

    it('passes when only leader_name_override is set (Spec 3.2)', () => {
      expect(() =>
        service.validateLeader({
          leader_user_id: undefined,
          leader_name_override: 'Dr. X',
        }),
      ).not.toThrow();
    });

    it('passes when both are null (Spec 3.4)', () => {
      expect(() =>
        service.validateLeader({
          leader_user_id: null,
          leader_name_override: null,
        }),
      ).not.toThrow();
    });

    it('accepts both fields together — FK precedence (Spec C3)', () => {
      expect(() =>
        service.validateLeader({
          leader_user_id: 'abc',
          leader_name_override: 'Dr. X',
        }),
      ).not.toThrow();
    });
  });

  // ── enforceStatusTransition ──────────────────────────────────────────────

  describe('enforceStatusTransition', () => {
    it('no-op when current === next', () => {
      expect(() =>
        service.enforceStatusTransition(
          CamporeeEventStatusDto.programado,
          CamporeeEventStatusDto.programado,
        ),
      ).not.toThrow();
    });

    it('valid forward transition: programado → publicado (Spec 5.1)', () => {
      expect(() =>
        service.enforceStatusTransition(
          CamporeeEventStatusDto.programado,
          CamporeeEventStatusDto.publicado,
        ),
      ).not.toThrow();
    });

    it('valid cancel from any non-terminal state (Spec 5.3)', () => {
      expect(() =>
        service.enforceStatusTransition(
          CamporeeEventStatusDto.en_curso,
          CamporeeEventStatusDto.cancelado,
        ),
      ).not.toThrow();
    });

    it('throws 422 on reverse transition: realizado → curso (Spec 5.2)', () => {
      expect(() =>
        service.enforceStatusTransition(
          CamporeeEventStatusDto.realizado,
          CamporeeEventStatusDto.en_curso,
        ),
      ).toThrow(AppUnprocessableEntityException);
    });

    it('throws 422 on terminal cancelado → programado (Spec 5.6)', () => {
      expect(() =>
        service.enforceStatusTransition(
          CamporeeEventStatusDto.cancelado,
          CamporeeEventStatusDto.programado,
        ),
      ).toThrow(AppUnprocessableEntityException);
    });

    it('throws 422 on terminal cancelado → publicado (Spec 5.6 — cancelado is fully terminal)', () => {
      expect(() =>
        service.enforceStatusTransition(
          CamporeeEventStatusDto.cancelado,
          CamporeeEventStatusDto.publicado,
        ),
      ).toThrow(AppUnprocessableEntityException);
    });

    it('throws 422 on reverse publicado → programado (Spec C5 — forward-only)', () => {
      expect(() =>
        service.enforceStatusTransition(
          CamporeeEventStatusDto.publicado,
          CamporeeEventStatusDto.programado,
        ),
      ).toThrow(AppUnprocessableEntityException);
    });

    it('throws 422 on realizado being terminal (Spec 5.2)', () => {
      expect(() =>
        service.enforceStatusTransition(
          CamporeeEventStatusDto.realizado,
          CamporeeEventStatusDto.publicado,
        ),
      ).toThrow(AppUnprocessableEntityException);
    });
  });

  // ── resolveCamporeeForEvent ───────────────────────────────────────────────

  describe('resolveCamporeeForEvent', () => {
    it('throws not found for missing event', async () => {
      prisma.camporee_events.findUnique.mockResolvedValue(null);
      await expect(service.resolveCamporeeForEvent(999)).rejects.toBeInstanceOf(
        AppNotFoundException,
      );
    });

    it('returns camporee type for local event', async () => {
      prisma.camporee_events.findUnique.mockResolvedValue({
        local_camporee_id: 7,
        union_camporee_id: null,
      });
      const result = await service.resolveCamporeeForEvent(1);
      expect(result).toEqual({ type: 'camporee', id: 7 });
    });

    it('returns union_camporee type for union event', async () => {
      prisma.camporee_events.findUnique.mockResolvedValue({
        local_camporee_id: null,
        union_camporee_id: 3,
      });
      const result = await service.resolveCamporeeForEvent(1);
      expect(result).toEqual({ type: 'union_camporee', id: 3 });
    });
  });
  describe('event staff assignments', () => {
    it('answers the staff photo as a signed URL', async () => {
      prisma.camporee_events.findUnique.mockResolvedValue(baseEvent);
      prisma.camporee_event_staff_assignments.findMany.mockResolvedValue([
        {
          camporee_event_staff_assignment_id: 'a-1',
          camporee_event_id: 1,
          camporee_staff_member: {
            camporee_staff_member_id: 's-1',
            user: { user_id: 'u-1', user_image: 'u-1.jpg' },
          },
        },
      ]);

      const [assignment] = await service.listEventStaffAssignments(1);

      expect(assignment.staff_member.user.user_image).toBe('signed:u-1.jpg');
    });

    it('replaces event staff assignments from camporee roster', async () => {
      prisma.camporee_events.findUnique.mockResolvedValue(baseEvent);
      prisma.camporee_event_staff_assignments.findMany.mockResolvedValue([]);

      await service.replaceEventStaffAssignments(
        1,
        {
          assignments: [
            {
              camporee_staff_member_id: '33333333-3333-4333-8333-333333333333',
              assignment_role: 'responsible',
              display_order: 0,
            },
          ],
        },
        ACTOR_ID,
      );

      expect(
        prisma.camporee_event_staff_assignments.updateMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { camporee_event_id: 1, active: true },
        }),
      );
      expect(
        prisma.camporee_event_staff_assignments.create,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            camporee_event_id: 1,
            camporee_staff_member_id: '33333333-3333-4333-8333-333333333333',
            assignment_role: 'responsible',
          }),
        }),
      );
    });

    it('rejects creating an event as publicado even with a leader name override', async () => {
      prisma.local_camporees.findUnique.mockResolvedValue(baseLocalCamporee);

      await expect(
        service.createEvent(
          1,
          'local',
          {
            event_type_id: 1,
            title: 'Rally',
            max_points: 700,
            participants_mode: 'count',
            participants_count: 1,
            status: CamporeeEventStatusDto.publicado,
            leader_name_override: 'Persona 1',
            honor_ids: [16],
          },
          ACTOR_ID,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CAMPOREE_EVENT_RESPONSIBLE_REQUIRED,
      });
      expect(prisma.camporee_events.create).not.toHaveBeenCalled();
      expect(prisma.honors.findMany).not.toHaveBeenCalled();
    });

    it('rejects publishing an event without a responsible staff assignment', async () => {
      prisma.camporee_events.findUnique.mockResolvedValue(baseEvent);
      prisma.camporee_event_staff_assignments.findFirst.mockResolvedValueOnce(
        null,
      );

      await expect(
        service.updateEvent(
          1,
          { status: CamporeeEventStatusDto.publicado },
          ACTOR_ID,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CAMPOREE_EVENT_RESPONSIBLE_REQUIRED,
      });
      expect(
        prisma.camporee_event_staff_assignments.findFirst,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            active: true,
            assignment_role: 'responsible',
            camporee_staff_member: {
              is: { active: true, status: 'active' },
            },
          }),
        }),
      );
    });
  });

  describe('event honors', () => {
    const nudosHonor = {
      honor_id: 42,
      name: 'Nudos',
      honor_image: 'https://cdn.example/nudos.png',
      material_url: 'https://cdn.example/nudos.pdf',
      honors_category_id: 3,
      skill_level: 1,
      active: true,
      honors_categories: { name: 'Actividades recreativas' },
    };

    it('creates an event with honor_ids and returns honors[]', async () => {
      prisma.local_camporees.findUnique.mockResolvedValue(baseLocalCamporee);
      prisma.camporee_event_types.findUnique.mockResolvedValue(baseEventType);
      prisma.honors.findMany.mockResolvedValue([{ honor_id: 42 }]);
      prisma.camporee_events.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          ...baseEvent,
          event_type: baseEventType,
          leader: null,
          venue: null,
        });
      prisma.camporee_events.create.mockResolvedValue({
        ...baseEvent,
        event_type: baseEventType,
      });
      prisma.camporee_event_honors.findMany.mockResolvedValue([
        {
          camporee_event_id: 1,
          display_order: 0,
          honor: nudosHonor,
        },
      ]);

      const result = await service.createEvent(
        1,
        'local',
        {
          event_type_id: 1,
          title: 'Amarres',
          max_points: 100,
          participants_mode: 'count',
          participants_count: 8,
          honor_ids: [42],
        },
        ACTOR_ID,
      );

      expect(prisma.camporee_event_honors.deleteMany).toHaveBeenCalledWith({
        where: { camporee_event_id: 1 },
      });
      expect(prisma.camporee_event_honors.createMany).toHaveBeenCalledWith({
        data: [{ camporee_event_id: 1, honor_id: 42, display_order: 0 }],
      });
      expect(result.honors).toEqual([
        {
          honor_id: 42,
          name: 'Nudos',
          honor_image: 'https://cdn.example/nudos.png',
          material_url: 'https://cdn.example/nudos.pdf',
          honors_category_id: 3,
          category_name: 'Actividades recreativas',
          skill_level: 1,
          active: true,
          display_order: 0,
        },
      ]);
    });

    it('does not touch honors when PATCH omits honor_ids', async () => {
      prisma.camporee_events.findUnique.mockResolvedValue(baseEvent);
      prisma.camporee_events.update.mockResolvedValue({
        ...baseEvent,
        title: 'Updated',
        event_type: baseEventType,
        leader: null,
        venue: null,
      });

      await service.updateEvent(1, { title: 'Updated' }, ACTOR_ID);

      expect(prisma.honors.findMany).not.toHaveBeenCalled();
      expect(prisma.camporee_event_honors.deleteMany).not.toHaveBeenCalled();
    });

    it('clears honors when PATCH sends honor_ids []', async () => {
      prisma.camporee_events.findUnique.mockResolvedValue(baseEvent);
      prisma.camporee_events.update.mockResolvedValue({
        ...baseEvent,
        event_type: baseEventType,
        leader: null,
        venue: null,
      });

      await service.updateEvent(1, { honor_ids: [] }, ACTOR_ID);

      expect(prisma.camporee_event_honors.deleteMany).toHaveBeenCalledWith({
        where: { camporee_event_id: 1 },
      });
      expect(prisma.camporee_event_honors.createMany).not.toHaveBeenCalled();
    });

    it('rejects duplicate honor_ids', async () => {
      prisma.camporee_events.findUnique.mockResolvedValue(baseEvent);

      await expect(
        service.updateEvent(1, { honor_ids: [42, 42] }, ACTOR_ID),
      ).rejects.toMatchObject({
        code: ErrorCode.CAMPOREE_EVENT_HONOR_DUPLICATE,
      });
    });

    it('rejects more than 20 honor_ids', async () => {
      prisma.camporee_events.findUnique.mockResolvedValue(baseEvent);
      const honorIds = Array.from({ length: 21 }, (_, index) => index + 1);

      await expect(
        service.updateEvent(1, { honor_ids: honorIds }, ACTOR_ID),
      ).rejects.toMatchObject({
        code: ErrorCode.CAMPOREE_EVENT_HONOR_LIMIT,
      });
    });

    it('rejects inactive or missing honors', async () => {
      prisma.camporee_events.findUnique.mockResolvedValue(baseEvent);
      prisma.honors.findMany.mockResolvedValue([{ honor_id: 42 }]);

      await expect(
        service.updateEvent(1, { honor_ids: [42, 99] }, ACTOR_ID),
      ).rejects.toMatchObject({
        code: ErrorCode.CAMPOREE_EVENT_HONOR_NOT_FOUND,
      });
    });

    it('keeps honors on preview when agenda is masked', async () => {
      prisma.local_camporees.findUnique.mockResolvedValue({
        ...baseLocalCamporee,
        start_date: new Date('2099-01-01T00:00:00.000Z'),
        agenda_visible_from: new Date('2099-01-01T00:00:00.000Z'),
      });
      prisma.camporee_events.findMany.mockResolvedValue([baseEvent]);
      prisma.camporee_events.count.mockResolvedValue(1);
      prisma.camporee_event_honors.findMany.mockResolvedValue([
        {
          camporee_event_id: 1,
          display_order: 0,
          honor: nudosHonor,
        },
      ]);

      const result = await service.listEvents(1, 'local', undefined, {
        actorId: ACTOR_ID,
        allowManagerBypass: false,
      });

      expect(result.agenda_visible).toBe(false);
      expect(result.data[0].starts_at).toBeNull();
      expect(result.data[0].honors).toHaveLength(1);
      expect(result.data[0].honors[0].name).toBe('Nudos');
    });
  });
  describe('attachments', () => {
    const pdf = (over: Partial<Express.Multer.File> = {}) =>
      ({
        originalname: 'reglamento.pdf',
        mimetype: 'application/pdf',
        size: 1234,
        buffer: Buffer.from('%PDF-1.4 test'),
        ...over,
      }) as Express.Multer.File;
    const row = {
      camporee_event_attachment_id: 'att-1',
      camporee_event_id: 1,
      file_key: 'camporee-events/1/k.pdf',
      file_name: 'reglamento.pdf',
      mime_type: 'application/pdf',
      size_bytes: 1234,
      display_order: 3,
      created_at: new Date('2026-07-01T10:00:00.000Z'),
    };

    it('rejects a missing file', async () => {
      await expect(
        service.uploadAttachment(1, undefined, ACTOR_ID),
      ).rejects.toMatchObject({
        response: { code: ErrorCode.CAMPOREE_EVENT_ATTACHMENT_REQUIRED },
      });
    });

    it('rejects files over 10MB', async () => {
      await expect(
        service.uploadAttachment(
          1,
          pdf({ size: 10 * 1024 * 1024 + 1 }),
          ACTOR_ID,
        ),
      ).rejects.toBeInstanceOf(AppBadRequestException);
      expect(fileStorage.upload).not.toHaveBeenCalled();
    });

    it('rejects disallowed MIME and magic-byte mismatch', async () => {
      await expect(
        service.uploadAttachment(1, pdf({ mimetype: 'text/plain' }), ACTOR_ID),
      ).rejects.toBeInstanceOf(AppBadRequestException);
      await expect(
        service.uploadAttachment(
          1,
          pdf({ buffer: Buffer.from('not a pdf') }),
          ACTOR_ID,
        ),
      ).rejects.toBeInstanceOf(AppBadRequestException);
      expect(fileStorage.upload).not.toHaveBeenCalled();
    });

    it('throws 404 when the event is missing or inactive', async () => {
      prisma.camporee_events.findFirst.mockResolvedValue(null);
      await expect(
        service.uploadAttachment(9, pdf(), ACTOR_ID),
      ).rejects.toBeInstanceOf(AppNotFoundException);
    });

    it('throws 409 when the event already has 10 active attachments', async () => {
      prisma.camporee_events.findFirst.mockResolvedValue({
        camporee_event_id: 1,
      });
      prisma.camporee_event_attachments.aggregate.mockResolvedValue({
        _count: { _all: 10 },
        _max: { display_order: 9 },
      });
      await expect(
        service.uploadAttachment(1, pdf(), ACTOR_ID),
      ).rejects.toBeInstanceOf(AppConflictException);
      expect(fileStorage.upload).not.toHaveBeenCalled();
    });

    it('uploads, stores the row with next display_order and returns a signed url', async () => {
      prisma.camporee_events.findFirst.mockResolvedValue({
        camporee_event_id: 1,
      });
      prisma.camporee_event_attachments.aggregate.mockResolvedValue({
        _count: { _all: 3 },
        _max: { display_order: 2 },
      });
      prisma.camporee_event_attachments.create.mockResolvedValue(row);

      const result = await service.uploadAttachment(1, pdf(), ACTOR_ID);

      const [alias, key, , opts] = fileStorage.upload.mock.calls[0];
      expect(alias).toBe(StorageBucketAlias.CAMPOREE_EVENT_ATTACHMENTS);
      expect(key).toMatch(/^1\/\d+-[0-9a-f-]{36}\.pdf$/);
      expect(opts).toEqual({
        contentType: 'application/pdf',
        overwrite: false,
      });
      expect(prisma.camporee_event_attachments.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          camporee_event_id: 1,
          created_by: ACTOR_ID,
          display_order: 3,
          size_bytes: 1234,
          mime_type: 'application/pdf',
        }),
      });
      expect(result).toEqual({
        attachment_id: 'att-1',
        file_name: 'reglamento.pdf',
        mime_type: 'application/pdf',
        size_bytes: 1234,
        url: 'signed:camporee-events/1/k.pdf',
        created_at: '2026-07-01T10:00:00.000Z',
      });
    });

    it('removes the uploaded object when the DB insert fails', async () => {
      prisma.camporee_events.findFirst.mockResolvedValue({
        camporee_event_id: 1,
      });
      prisma.camporee_event_attachments.aggregate.mockResolvedValue({
        _count: { _all: 0 },
        _max: { display_order: null },
      });
      prisma.camporee_event_attachments.create.mockRejectedValue(
        new Error('db'),
      );
      await expect(
        service.uploadAttachment(1, pdf(), ACTOR_ID),
      ).rejects.toThrow('db');
      expect(fileStorage.deleteMany).toHaveBeenCalledWith(
        StorageBucketAlias.CAMPOREE_EVENT_ATTACHMENTS,
        ['camporee-events/1/k.pdf'],
      );
    });

    it('lists active attachments with signed urls', async () => {
      prisma.camporee_events.findFirst.mockResolvedValue({
        camporee_event_id: 1,
      });
      prisma.camporee_event_attachments.findMany.mockResolvedValue([row]);
      const result = await service.listAttachments(1);
      expect(prisma.camporee_event_attachments.findMany).toHaveBeenCalledWith({
        where: { camporee_event_id: { in: [1] }, active: true },
        orderBy: [{ display_order: 'asc' }, { created_at: 'asc' }],
      });
      expect(result).toHaveLength(1);
      expect(result[0].url).toBe('signed:camporee-events/1/k.pdf');
      expect(fileStorage.getSignedDownloadUrl).toHaveBeenCalledWith(
        StorageBucketAlias.CAMPOREE_EVENT_ATTACHMENTS,
        'camporee-events/1/k.pdf',
        { expiresInSeconds: 900 },
      );
    });

    it('soft deletes and removes the R2 object', async () => {
      prisma.camporee_event_attachments.findFirst.mockResolvedValue(row);
      await service.deleteAttachment(1, 'att-1', ACTOR_ID);
      expect(prisma.camporee_event_attachments.findFirst).toHaveBeenCalledWith({
        where: {
          camporee_event_attachment_id: 'att-1',
          camporee_event_id: 1,
          active: true,
        },
      });
      expect(prisma.camporee_event_attachments.update).toHaveBeenCalledWith({
        where: { camporee_event_attachment_id: 'att-1' },
        data: { active: false, modified_at: expect.any(Date) },
      });
      expect(fileStorage.deleteMany).toHaveBeenCalledTimes(1);
    });

    it('does not throw when the R2 delete fails', async () => {
      prisma.camporee_event_attachments.findFirst.mockResolvedValue(row);
      fileStorage.deleteMany.mockRejectedValue(new Error('r2 down'));
      await expect(
        service.deleteAttachment(1, 'att-1', ACTOR_ID),
      ).resolves.toBeDefined();
    });

    it('throws 404 when the attachment does not belong to the event', async () => {
      prisma.camporee_event_attachments.findFirst.mockResolvedValue(null);
      await expect(
        service.deleteAttachment(1, 'nope', ACTOR_ID),
      ).rejects.toBeInstanceOf(AppNotFoundException);
      expect(prisma.camporee_event_attachments.update).not.toHaveBeenCalled();
    });

    it('includes attachments in list and detail, batch-loaded once, even when agenda is masked', async () => {
      prisma.local_camporees.findUnique.mockResolvedValue(baseLocalCamporee);
      prisma.camporee_events.findMany.mockResolvedValue([
        baseEvent,
        { ...baseEvent, camporee_event_id: 2 },
      ]);
      prisma.camporee_events.count.mockResolvedValue(2);
      prisma.camporee_event_attachments.findMany.mockResolvedValue([row]);

      const list = await service.listEvents(1, 'local');
      expect(prisma.camporee_event_attachments.findMany).toHaveBeenCalledTimes(
        1,
      );
      expect(list.data[0].attachments).toHaveLength(1);
      expect(list.data[1].attachments).toEqual([]);

      prisma.camporee_events.findFirst.mockResolvedValue({
        ...baseEvent,
        event_type: baseEventType,
        leader: null,
        venue: null,
      });
      const detail = await service.getEvent(1);
      expect((detail as any).attachments[0].attachment_id).toBe('att-1');
    });
  });
});
