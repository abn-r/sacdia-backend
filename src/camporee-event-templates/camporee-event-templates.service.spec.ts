import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException } from '@nestjs/common';
import { CamporeeEventTemplatesService } from './camporee-event-templates.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  AppNotFoundException,
  AppBadRequestException,
} from '../common/errors/app.exception';
import { AuthorizationSnapshot } from '../common/services/authorization-context.service';

// ─── Mock factories ────────────────────────────────────────────────────────

const makePrismaMock = () => {
  const mock = {
    camporee_event_templates: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    camporee_event_template_rubrics: {
      create: jest.fn(),
      updateMany: jest.fn(),
    },
    camporee_event_types: {
      findUnique: jest.fn(),
    },
    local_fields: {
      findUnique: jest.fn(),
    },
    unions: {
      findUnique: jest.fn(),
    },
    $transaction: jest.fn((callback: any) => callback(mock)),
  };
  return mock;
};

// ─── Auth snapshots ────────────────────────────────────────────────────────

const makeSuperAdminAuth = (): AuthorizationSnapshot => ({
  grants: {
    global_roles: [
      { role_name: 'super-admin', union_id: null, local_field_id: null } as any,
    ],
    club_assignments: [],
  },
  active_assignment: { assignment_id: null },
  effective: {
    permissions: [
      'camporee_events:read',
      'camporee_events:create',
      'camporee_events:update',
      'camporee_events:delete',
    ],
    scope: { global: {}, club: null },
  },
});

const makeAdminAuth = (
  role: string,
  global: Record<string, unknown>,
): AuthorizationSnapshot => ({
  grants: {
    global_roles: [{ role_name: role } as any],
    club_assignments: [],
  },
  active_assignment: { assignment_id: null },
  effective: {
    permissions: ['camporee_events:read', 'camporee_events:create'],
    scope: { global: global, club: null },
  },
});

const makeUnionAdminAuth = (unionId: number): AuthorizationSnapshot => ({
  grants: {
    global_roles: [
      {
        role_name: 'director-union',
        permissions: [],
        scope: { union: { id: unionId } },
      },
    ],
    club_assignments: [],
  },
  active_assignment: { assignment_id: null },
  effective: {
    permissions: ['camporee_events:read', 'camporee_events:create'],
    scope: { global: {}, club: null },
  },
});

const makeLfAdminAuth = (lfId: number): AuthorizationSnapshot => ({
  grants: {
    global_roles: [
      {
        role_name: 'director-lf',
        permissions: [],
        scope: { union: { id: 10 }, local_field: { id: lfId } },
      },
    ],
    club_assignments: [],
  },
  active_assignment: { assignment_id: null },
  effective: {
    permissions: ['camporee_events:read', 'camporee_events:create'],
    scope: { global: {}, club: null },
  },
});

// ─── Fixtures ─────────────────────────────────────────────────────────────

const ACTOR_ID = 'actor-uuid';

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
  created_at: new Date(),
  modified_at: new Date(),
  created_by: ACTOR_ID,
  modified_by: ACTOR_ID,
};

const activeEventType = {
  event_type_id: 1,
  code: 'technical',
  name: 'Técnico',
  active: true,
};

// ─── Tests ────────────────────────────────────────────────────────────────

describe('CamporeeEventTemplatesService', () => {
  let service: CamporeeEventTemplatesService;
  let prisma: ReturnType<typeof makePrismaMock>;

  beforeEach(async () => {
    prisma = makePrismaMock();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CamporeeEventTemplatesService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();

    service = module.get<CamporeeEventTemplatesService>(
      CamporeeEventTemplatesService,
    );
  });

  // ── listTemplates ────────────────────────────────────────────────────────

  describe('listTemplates', () => {
    it('super-admin sees all templates', async () => {
      prisma.camporee_event_templates.findMany.mockResolvedValue([
        baseTemplate,
      ]);
      const result = await service.listTemplates(makeSuperAdminAuth(), {});
      expect(result).toEqual([baseTemplate]);
    });

    it('union admin sees templates scoped to their union', async () => {
      prisma.camporee_event_templates.findMany.mockResolvedValue([
        baseTemplate,
      ]);
      const result = await service.listTemplates(makeUnionAdminAuth(10), {});
      const call = prisma.camporee_event_templates.findMany.mock.calls[0][0];
      expect(call.where).toHaveProperty('OR');
      expect(result).toHaveLength(1);
    });
  });

  describe('admin territory', () => {
    it('admin anchored to a union sees only that union and its local fields', async () => {
      prisma.camporee_event_templates.findMany.mockResolvedValue([]);
      await service.listTemplates(
        makeAdminAuth('admin', { union: { id: 10 } }),
        {},
      );
      const where =
        prisma.camporee_event_templates.findMany.mock.calls[0][0].where;
      expect(where.OR).toEqual([
        { scope: 'union', union_id: 10 },
        { scope: 'local_field', local_field: { union_id: 10 } },
      ]);
    });

    it('admin without territory sees nothing', async () => {
      prisma.camporee_event_templates.findMany.mockResolvedValue([]);
      await service.listTemplates(makeAdminAuth('assistant-admin', {}), {});
      const where =
        prisma.camporee_event_templates.findMany.mock.calls[0][0].where;
      expect(where.event_template_id).toBe(-1);
    });

    it('admin cannot create a template for another union', async () => {
      await expect(
        service.createTemplate(
          {
            scope: 'union',
            union_id: 99,
            event_type_id: 1,
            title: 'X',
            max_points: 100,
            participants_mode: 'count',
            participants_count: 1,
          },
          makeAdminAuth('admin', { union: { id: 10 } }),
          ACTOR_ID,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('admin cannot read a template outside the anchor union', async () => {
      prisma.camporee_event_templates.findUnique.mockResolvedValue({
        ...baseTemplate,
        scope: 'union',
        union_id: 99,
      });
      await expect(
        service.getTemplate(1, makeAdminAuth('admin', { union: { id: 10 } })),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('super-admin keeps national reach', async () => {
      prisma.camporee_event_templates.findUnique.mockResolvedValue({
        ...baseTemplate,
        scope: 'union',
        union_id: 99,
      });
      await expect(
        service.getTemplate(1, makeSuperAdminAuth()),
      ).resolves.toBeDefined();
    });
  });

  // ── getTemplate ──────────────────────────────────────────────────────────

  describe('getTemplate', () => {
    it('throws not found when template does not exist', async () => {
      prisma.camporee_event_templates.findUnique.mockResolvedValue(null);
      await expect(
        service.getTemplate(999, makeSuperAdminAuth()),
      ).rejects.toBeInstanceOf(AppNotFoundException);
    });

    it('returns template for super-admin', async () => {
      prisma.camporee_event_templates.findUnique.mockResolvedValue(
        baseTemplate,
      );
      const result = await service.getTemplate(1, makeSuperAdminAuth());
      expect(result).toEqual(baseTemplate);
    });
  });

  // ── createTemplate ───────────────────────────────────────────────────────

  describe('createTemplate', () => {
    it('creates template for super-admin', async () => {
      prisma.camporee_event_types.findUnique.mockResolvedValue(activeEventType);
      prisma.camporee_event_templates.create.mockResolvedValue(baseTemplate);

      const result = await service.createTemplate(
        {
          scope: 'union',
          union_id: 10,
          event_type_id: 1,
          title: 'Orden Cerrado',
          max_points: 100,
          min_points: 0,
          participants_mode: 'count',
          participants_count: 8,
        },
        makeSuperAdminAuth(),
        ACTOR_ID,
      );

      expect(result).toEqual(baseTemplate);
    });

    it('creates reusable scoring rubrics when template scoring is enabled', async () => {
      prisma.camporee_event_types.findUnique.mockResolvedValue(activeEventType);
      prisma.camporee_event_templates.create.mockResolvedValue({
        ...baseTemplate,
        scoring_enabled: true,
      });

      await service.createTemplate(
        {
          scope: 'union',
          union_id: 10,
          event_type_id: 1,
          title: 'Orden Cerrado',
          max_points: 100,
          scoring_enabled: true,
          rubrics: [
            { title: 'Alineación', max_points: 40 },
            { title: 'Técnica', max_points: 60 },
          ],
          participants_mode: 'count',
          participants_count: 8,
        },
        makeSuperAdminAuth(),
        ACTOR_ID,
      );

      expect(
        prisma.camporee_event_template_rubrics.create,
      ).toHaveBeenCalledTimes(2);
      expect(prisma.camporee_event_templates.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ scoring_enabled: true }),
        }),
      );
    });

    it('rejects scoring templates when rubric sum differs from max_points', async () => {
      await expect(
        service.createTemplate(
          {
            scope: 'union',
            union_id: 10,
            event_type_id: 1,
            title: 'Orden Cerrado',
            max_points: 100,
            scoring_enabled: true,
            rubrics: [{ title: 'Alineación', max_points: 40 }],
            participants_mode: 'count',
            participants_count: 8,
          },
          makeSuperAdminAuth(),
          ACTOR_ID,
        ),
      ).rejects.toBeInstanceOf(AppBadRequestException);
    });

    it('throws bad request when max_points < min_points', async () => {
      await expect(
        service.createTemplate(
          {
            scope: 'union',
            union_id: 10,
            event_type_id: 1,
            title: 'X',
            max_points: 5,
            min_points: 10,
            participants_mode: 'count',
            participants_count: 1,
          },
          makeSuperAdminAuth(),
          ACTOR_ID,
        ),
      ).rejects.toBeInstanceOf(AppBadRequestException);
    });

    it('throws forbidden when union admin tries to create for different union', async () => {
      await expect(
        service.createTemplate(
          {
            scope: 'union',
            union_id: 99, // not their union (10)
            event_type_id: 1,
            title: 'X',
            max_points: 100,
            participants_mode: 'count',
            participants_count: 1,
          },
          makeUnionAdminAuth(10),
          ACTOR_ID,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('throws bad request for invalid scope payload (union scope without union_id)', async () => {
      await expect(
        service.createTemplate(
          {
            scope: 'union',
            event_type_id: 1,
            title: 'X',
            max_points: 100,
            participants_mode: 'count',
            participants_count: 1,
          },
          makeSuperAdminAuth(),
          ACTOR_ID,
        ),
      ).rejects.toBeInstanceOf(AppBadRequestException);
    });
  });

  // ── deleteTemplate ───────────────────────────────────────────────────────

  describe('deleteTemplate', () => {
    it('throws not found for non-existent template', async () => {
      prisma.camporee_event_templates.findUnique.mockResolvedValue(null);
      await expect(
        service.deleteTemplate(999, makeSuperAdminAuth(), ACTOR_ID),
      ).rejects.toBeInstanceOf(AppNotFoundException);
    });

    it('throws forbidden when lf admin tries to delete union template', async () => {
      prisma.camporee_event_templates.findUnique.mockResolvedValue(
        baseTemplate,
      ); // union scope, union_id=10
      await expect(
        service.deleteTemplate(1, makeLfAdminAuth(5), ACTOR_ID),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('soft deletes template for super-admin', async () => {
      const deleted = { ...baseTemplate, active: false };
      prisma.camporee_event_templates.findUnique.mockResolvedValue(
        baseTemplate,
      );
      prisma.camporee_event_templates.update.mockResolvedValue(deleted);

      const result = await service.deleteTemplate(
        1,
        makeSuperAdminAuth(),
        ACTOR_ID,
      );
      expect(result.active).toBe(false);
    });
  });

  describe('territory read from the grant scope', () => {
    const update = (scope: string, id: number, auth: AuthorizationSnapshot) => {
      prisma.camporee_event_templates.findUnique.mockResolvedValue({
        ...baseTemplate,
        scope,
        union_id: scope === 'union' ? id : null,
        local_field_id: scope === 'local_field' ? id : null,
      });
      prisma.camporee_event_templates.update.mockResolvedValue(baseTemplate);
      return service.updateTemplate(1, { title: 'Nuevo' }, auth, ACTOR_ID);
    };

    it.each([
      ['union', 10, makeUnionAdminAuth(10)],
      ['local_field', 7, makeLfAdminAuth(7)],
    ])('lets the owner update its %s template', async (scope, id, auth) => {
      await expect(update(scope, id, auth)).resolves.toBeDefined();
    });

    it.each([
      ['union', 11, makeUnionAdminAuth(10)],
      ['local_field', 8, makeLfAdminAuth(7)],
      ['union', 10, makeLfAdminAuth(7)],
    ])('rejects a foreign %s template (%i)', async (scope, id, auth) => {
      await expect(update(scope, id, auth)).rejects.toThrow(ForbiddenException);
    });
  });
});
