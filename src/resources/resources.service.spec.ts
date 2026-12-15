import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  AppForbiddenException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { PERMISSIONS_KEY } from '../common/decorators/permissions.decorator';
import { MemberTerritoryScopeService } from '../common/authorization/member-territory-scope.service';
import { PrismaService } from '../prisma/prisma.service';
import { ResourceQueryDto } from './dto/resource-query.dto';
import { UpdateResourceDto } from './dto/update-resource.dto';
import { ResourcesController } from './resources.controller';
import { ResourcesService } from './resources.service';

type Territory = { id: number; name: string };

/** Request snapshot (`req.authorization`) of an actor with global roles. */
function actor(
  roles: string[],
  global: {
    division?: Territory;
    union?: Territory;
    local_field?: Territory;
    country?: Territory;
  },
  permissions: string[],
) {
  return {
    grants: {
      global_roles: roles.map((role_name) => ({
        role_name,
        permissions,
        scope: global,
      })),
      club_assignments: [] as unknown[],
    },
    active_assignment: { assignment_id: null },
    effective: { permissions, scope: { global, club: null } },
  };
}

const ALL = [
  'resources:read',
  'resources:create',
  'resources:update',
  'resources:delete',
];
const NO_DELETE = ['resources:read', 'resources:create', 'resources:update'];

const superAdmin = actor(['super-admin'], {}, ALL);
const unionAdmin = actor(['admin'], { union: { id: 7, name: 'Unión 7' } }, ALL);
const unionAssistant = actor(
  ['assistant-admin'],
  { union: { id: 7, name: 'Unión 7' } },
  NO_DELETE,
);
const divisionDirector = actor(
  ['director-dia'],
  { division: { id: 1, name: 'DIA' } },
  ALL,
);
const fieldDirector = actor(
  ['director-lf'],
  { local_field: { id: 30, name: 'Campo 30' } },
  ALL,
);
const unanchoredAdmin = actor(['admin'], {}, ALL);
const coordinator = actor(
  ['coordinator'],
  { local_field: { id: 30, name: 'Campo 30' } },
  ['resources:read'],
);

function buildPrisma() {
  const prisma = {
    resources: {
      create: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      groupBy: jest.fn().mockResolvedValue([]),
      update: jest.fn(),
    },
    resource_categories: { findUnique: jest.fn() },
    club_types: { findUnique: jest.fn(), findMany: jest.fn() },
    divisions: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
    },
    unions: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue({ division_id: 1 }),
    },
    local_fields: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ local_field_id: 30 }, { local_field_id: 31 }]),
      findUnique: jest.fn().mockResolvedValue({
        union_id: 7,
        unions: { division_id: 1 },
      }),
      findFirst: jest.fn(),
    },
    clubs: { count: jest.fn() },
    users: { count: jest.fn() },
    $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
  };
  return prisma;
}

function buildService(prisma = buildPrisma(), fileStorage: any = {}) {
  const memberTerritory = {
    effectiveAssignmentForLocalField: jest
      .fn()
      .mockResolvedValue({ active: true }),
    effectiveAssignmentForScope: jest.fn().mockResolvedValue({ active: true }),
  };
  const service = new ResourcesService(
    prisma as unknown as PrismaService,
    memberTerritory as unknown as MemberTerritoryScopeService,
    fileStorage,
  );
  return { service, prisma, memberTerritory, fileStorage };
}

const textDto = (scope_level: string, scope_id?: number) => ({
  title: 'Manual',
  resource_type: 'text',
  scope_level,
  ...(scope_id !== undefined && { scope_id }),
  content: 'contenido',
});

describe('ResourcesService panel visibility per tier (H4)', () => {
  it('union anchor sees system, its division, itself and its local fields, with no club-type filter', async () => {
    const { service, prisma } = buildService();

    await service.findAll({}, unionAdmin);

    const where = prisma.resources.findMany.mock.calls[0][0].where;
    expect(where.AND).toEqual([
      {
        OR: [
          { scope_level: 'system' },
          { scope_level: 'division', scope_id: { in: [1] } },
          { scope_level: 'union', scope_id: { in: [7] } },
          { scope_level: 'local_field', scope_id: { in: [30, 31] } },
        ],
      },
    ]);
    expect(JSON.stringify(where)).not.toContain('club_type_id');
    expect(prisma.local_fields.findMany).toHaveBeenCalledWith({
      where: { union_id: 7 },
      select: { local_field_id: true },
    });
  });

  it('division anchor sees system, itself and every union and local field below', async () => {
    const prisma = buildPrisma();
    prisma.unions.findMany.mockResolvedValue([
      { union_id: 7 },
      { union_id: 8 },
    ]);
    const { service } = buildService(prisma);

    await service.findAll({}, divisionDirector);

    expect(prisma.resources.findMany.mock.calls[0][0].where.AND).toEqual([
      {
        OR: [
          { scope_level: 'system' },
          { scope_level: 'division', scope_id: { in: [1] } },
          { scope_level: 'union', scope_id: { in: [7, 8] } },
          { scope_level: 'local_field', scope_id: { in: [30, 31] } },
        ],
      },
    ]);
  });

  it('local field anchor sees system and its ancestors', async () => {
    const { service, prisma } = buildService();

    await service.findAll({}, fieldDirector);

    expect(prisma.resources.findMany.mock.calls[0][0].where.AND).toEqual([
      {
        OR: [
          { scope_level: 'system' },
          { scope_level: 'division', scope_id: { in: [1] } },
          { scope_level: 'union', scope_id: { in: [7] } },
          { scope_level: 'local_field', scope_id: { in: [30] } },
        ],
      },
    ]);
  });

  it('super-admin sees everything', async () => {
    const { service, prisma } = buildService();

    await service.findAll({}, superAdmin);

    expect(prisma.resources.findMany.mock.calls[0][0].where).toEqual({
      active: true,
    });
  });

  it('an unanchored admin gets 403 ADMIN_USER_SCOPE_MISSING', async () => {
    const { service } = buildService();

    await expect(service.findAll({}, unanchoredAdmin)).rejects.toMatchObject({
      code: ErrorCode.ADMIN_USER_SCOPE_MISSING,
    });
  });

  it('coordinators keep the app rule (club-type filter included)', async () => {
    const { service, prisma } = buildService();

    await service.findAll({}, coordinator);

    expect(prisma.resources.findMany.mock.calls[0][0].where.AND).toEqual([
      {
        OR: [
          { scope_level: 'system' },
          { scope_level: 'local_field', scope_id: 30 },
        ],
      },
      { OR: [{ club_type_id: null }] },
    ]);
  });

  it('decorates items with scope name, uploader and per-action flags', async () => {
    const prisma = buildPrisma();
    prisma.resources.findMany.mockResolvedValue([
      {
        resource_id: 'r-union',
        scope_level: 'union',
        scope_id: 7,
        active: true,
        users: { user_id: 'u-1', name: 'Mateo', paternal_last_name: 'Herrera' },
      },
      {
        resource_id: 'r-field',
        scope_level: 'local_field',
        scope_id: 30,
        active: true,
        users: { user_id: 'u-2', name: 'Ana', paternal_last_name: null },
      },
      {
        resource_id: 'r-system',
        scope_level: 'system',
        scope_id: null,
        active: true,
        users: null,
      },
    ]);
    prisma.unions.findMany.mockResolvedValue([
      { union_id: 7, name: 'Unión 7' },
    ]);
    prisma.local_fields.findMany.mockImplementation(({ where }: any) =>
      Promise.resolve(
        where.local_field_id
          ? [{ local_field_id: 30, name: 'Campo 30' }]
          : [{ local_field_id: 30 }],
      ),
    );
    const { service } = buildService(prisma);

    const admin = await service.findAll({}, unionAdmin);
    expect(admin.data).toEqual([
      expect.objectContaining({
        resource_id: 'r-union',
        scope_name: 'Unión 7',
        uploaded_by_user: { user_id: 'u-1', name: 'Mateo Herrera' },
        can_edit: true,
        can_delete: true,
      }),
      expect.objectContaining({
        resource_id: 'r-field',
        scope_name: 'Campo 30',
        uploaded_by_user: { user_id: 'u-2', name: 'Ana' },
        can_edit: false,
        can_delete: false,
      }),
      expect.objectContaining({
        resource_id: 'r-system',
        scope_name: null,
        uploaded_by_user: null,
        can_edit: false,
        can_delete: false,
      }),
    ]);

    const assistant = await service.findAll({}, unionAssistant);
    expect(assistant.data[0]).toMatchObject({
      can_edit: true,
      can_delete: false,
    });
  });

  it('applies sort, «Todos los clubes» and the escaped title search', async () => {
    const { service, prisma } = buildService();
    const query = plainToInstance(ResourceQueryDto, {
      sort: 'size',
      no_club_type: 'true',
      club_type_id: '2',
      search: '100%_ok',
    });
    expect(await validate(query)).toEqual([]);

    await service.findAll(query, superAdmin);

    const args = prisma.resources.findMany.mock.calls[0][0];
    expect(args.where).toMatchObject({
      club_type_id: null,
      title: { contains: '100\\%\\_ok', mode: 'insensitive' },
    });
    expect(args.orderBy).toEqual([
      { file_size: { sort: 'desc', nulls: 'last' } },
      { created_at: 'desc' },
    ]);
  });
});

describe('ResourcesService anchor rule (H7)', () => {
  it('lets a union admin publish only at its union', async () => {
    const { service, prisma } = buildService();
    prisma.resources.create.mockResolvedValue({ resource_id: 'new' });

    await service.create(textDto('union', 7), undefined, 'u-1', unionAdmin);
    expect(prisma.resources.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ scope_level: 'union', scope_id: 7 }),
      }),
    );

    await expect(
      service.create(textDto('union', 8), undefined, 'u-1', unionAdmin),
    ).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_SCOPE_ACCESS_DENIED_UNION,
    });
    // Below the anchor is not the anchor.
    await expect(
      service.create(textDto('local_field', 30), undefined, 'u-1', unionAdmin),
    ).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_SCOPE_ACCESS_DENIED_LOCAL_FIELD,
    });
    await expect(
      service.create(textDto('system'), undefined, 'u-1', unionAdmin),
    ).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_SCOPE_ACCESS_DENIED_SYSTEM,
    });
  });

  it('lets super-admin publish at any level, system included', async () => {
    const { service, prisma } = buildService();
    prisma.resources.create.mockResolvedValue({ resource_id: 'new' });

    await service.create(textDto('system'), undefined, 'u-1', superAdmin);
    await service.create(
      textDto('local_field', 99),
      undefined,
      'u-1',
      superAdmin,
    );
    expect(prisma.resources.create).toHaveBeenCalledTimes(2);
  });

  it('denies coordinators (open tier) and unanchored admins', async () => {
    const fileStorage = { getSignedUploadUrl: jest.fn() };
    const { service } = buildService(buildPrisma(), fileStorage);
    const dto = {
      resource_type: 'document' as const,
      scope_level: 'local_field' as const,
      scope_id: 30,
      file_name: 'manual.pdf',
      mime_type: 'application/pdf',
      file_size: 1024,
    };

    await expect(
      service.generateUploadUrl(dto, coordinator),
    ).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_SCOPE_ACCESS_DENIED_LOCAL_FIELD,
    });
    await expect(
      service.generateUploadUrl(dto, unanchoredAdmin),
    ).rejects.toMatchObject({ code: ErrorCode.ADMIN_USER_SCOPE_MISSING });
    expect(fileStorage.getSignedUploadUrl).not.toHaveBeenCalled();
  });

  it('edits only at the exact anchor and never uploads outside it', async () => {
    const prisma = buildPrisma();
    prisma.resources.findUnique.mockResolvedValue({
      resource_id: 'res-1',
      resource_type: 'document',
      scope_level: 'union',
      scope_id: 7,
      file_key: 'union/7/old.pdf',
      active: true,
    });
    const fileStorage = { upload: jest.fn(), deleteMany: jest.fn() };
    const { service } = buildService(prisma, fileStorage);

    await expect(
      service.update(
        'res-1',
        { title: 'Otro' },
        {
          buffer: Buffer.from('%PDF-1.4\n'),
          originalname: 'manual.pdf',
          mimetype: 'application/pdf',
          size: 9,
        } as Express.Multer.File,
        fieldDirector,
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_SCOPE_ACCESS_DENIED_UNION,
    });
    expect(fileStorage.upload).not.toHaveBeenCalled();
    expect(prisma.resources.update).not.toHaveBeenCalled();
  });

  it('assistant-admin never deletes (403) even at its anchor', async () => {
    const prisma = buildPrisma();
    prisma.resources.findUnique.mockResolvedValue({
      resource_id: 'res-1',
      scope_level: 'union',
      scope_id: 7,
      active: true,
    });
    const { service } = buildService(prisma);

    await expect(
      service.remove('res-1', unionAssistant, 'u-assistant'),
    ).rejects.toBeInstanceOf(AppForbiddenException);
    expect(prisma.resources.update).not.toHaveBeenCalled();
  });

  it('delete, trash and restore routes require resources:delete', () => {
    const permissionsOf = (method: keyof ResourcesController) =>
      Reflect.getMetadata(
        PERMISSIONS_KEY,
        ResourcesController.prototype[method],
      );

    expect(permissionsOf('remove').permissions).toEqual(['resources:delete']);
    expect(permissionsOf('restore').permissions).toEqual(['resources:delete']);
    expect(permissionsOf('findTrash').permissions).toEqual([
      'resources:delete',
    ]);
    expect(permissionsOf('summary').permissions).toEqual(['resources:read']);
    expect(permissionsOf('overview').permissions).toEqual(['resources:read']);
    expect(permissionsOf('publishTargets').permissions).toEqual([
      'resources:create',
    ]);
  });
});

describe('ResourcesService delete and restore (S6)', () => {
  it('DELETE moves the resource to «Eliminados» with who and when', async () => {
    const prisma = buildPrisma();
    prisma.resources.findUnique.mockResolvedValue({
      resource_id: 'res-1',
      scope_level: 'union',
      scope_id: 7,
      active: true,
    });
    const { service } = buildService(prisma);

    await service.remove('res-1', unionAdmin, 'u-admin');

    expect(prisma.resources.update).toHaveBeenCalledWith({
      where: { resource_id: 'res-1' },
      data: {
        active: false,
        deleted_at: expect.any(Date),
        deleted_by: 'u-admin',
      },
    });
  });

  it('DELETE of an already deleted resource is 404', async () => {
    const prisma = buildPrisma();
    prisma.resources.findUnique.mockResolvedValue({
      resource_id: 'res-1',
      scope_level: 'union',
      scope_id: 7,
      active: false,
    });
    const { service } = buildService(prisma);

    await expect(
      service.remove('res-1', unionAdmin, 'u-admin'),
    ).rejects.toBeInstanceOf(AppNotFoundException);
  });

  it('restore of a resource that is not deleted is 409 RESOURCE_NOT_DELETED', async () => {
    const prisma = buildPrisma();
    prisma.resources.findUnique.mockResolvedValue({
      resource_id: 'res-1',
      scope_level: 'union',
      scope_id: 7,
      active: true,
    });
    const { service } = buildService(prisma);

    await expect(service.restore('res-1', unionAdmin)).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_NOT_DELETED,
    });
    expect(prisma.resources.update).not.toHaveBeenCalled();
  });

  it('restores at the anchor and refuses below it', async () => {
    const prisma = buildPrisma();
    prisma.resources.findUnique.mockResolvedValueOnce({
      resource_id: 'res-1',
      scope_level: 'union',
      scope_id: 7,
      active: false,
    });
    prisma.resources.update.mockResolvedValue({
      resource_id: 'res-1',
      scope_level: 'union',
      scope_id: 7,
      active: true,
      users: null,
    });
    prisma.unions.findMany.mockResolvedValue([
      { union_id: 7, name: 'Unión 7' },
    ]);
    const { service } = buildService(prisma);

    await expect(service.restore('res-1', unionAdmin)).resolves.toMatchObject({
      resource_id: 'res-1',
      can_delete: true,
    });
    expect(prisma.resources.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { active: true, deleted_at: null, deleted_by: null },
      }),
    );

    prisma.resources.findUnique.mockResolvedValueOnce({
      resource_id: 'res-2',
      scope_level: 'local_field',
      scope_id: 30,
      active: false,
    });
    await expect(service.restore('res-2', unionAdmin)).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_SCOPE_ACCESS_DENIED_LOCAL_FIELD,
    });
  });

  it('«Eliminados» lists at or below the anchor; only the anchor rows can be restored', async () => {
    const prisma = buildPrisma();
    prisma.resources.findMany.mockImplementation(({ where }: any) =>
      Promise.resolve(
        where?.active === false
          ? [
              {
                resource_id: 'd-union',
                scope_level: 'union',
                scope_id: 7,
                active: false,
                users: null,
                deleted_by_user: {
                  user_id: 'u-9',
                  name: 'Mateo',
                  paternal_last_name: 'Herrera',
                },
              },
              {
                resource_id: 'd-field',
                scope_level: 'local_field',
                scope_id: 30,
                active: false,
                users: null,
                deleted_by_user: null,
              },
            ]
          : [],
      ),
    );
    const { service } = buildService(prisma);

    const result = await service.findTrash({}, unionAdmin);

    const args = prisma.resources.findMany.mock.calls[0][0];
    expect(args.where).toEqual({
      active: false,
      AND: [
        {
          OR: [
            { scope_level: 'union', scope_id: { in: [7] } },
            { scope_level: 'local_field', scope_id: { in: [30, 31] } },
          ],
        },
      ],
    });
    expect(args.orderBy).toEqual([
      { deleted_at: { sort: 'desc', nulls: 'last' } },
      { modified_at: 'desc' },
    ]);
    expect(result.data).toEqual([
      expect.objectContaining({
        resource_id: 'd-union',
        can_restore: true,
        can_edit: false,
        deleted_by_user: { user_id: 'u-9', name: 'Mateo Herrera' },
      }),
      expect.objectContaining({
        resource_id: 'd-field',
        can_restore: false,
        deleted_by_user: null,
      }),
    ]);
  });

  it('super-admin «Eliminados» has no territorial cut', async () => {
    const { service, prisma } = buildService();

    await service.findTrash({}, superAdmin);

    expect(prisma.resources.findMany.mock.calls[0][0].where).toEqual({
      active: false,
    });
  });
});

describe('UpdateResourceDto (V2)', () => {
  const errorsFor = async (body: Record<string, unknown>) =>
    validate(plainToInstance(UpdateResourceDto, body), {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

  it.each([
    ['active', { active: false }],
    ['scope_level', { scope_level: 'system' }],
    ['scope_id', { scope_id: 3 }],
    ['resource_type', { resource_type: 'audio' }],
  ])('rejects %s', async (property, body) => {
    const errors = await errorsFor(body);
    expect(errors.map((error) => error.property)).toEqual([property]);
  });

  it('accepts null to clear the category and the club type', async () => {
    await expect(
      errorsFor({ resource_category_id: null, club_type_id: null }),
    ).resolves.toEqual([]);
    await expect(
      errorsFor({ resource_category_id: 'x' }),
    ).resolves.toHaveLength(1);
  });

  it('null clears and undefined keeps', async () => {
    const prisma = buildPrisma();
    prisma.resources.findUnique.mockResolvedValue({
      resource_id: 'res-1',
      resource_type: 'text',
      scope_level: 'union',
      scope_id: 7,
      file_key: null,
      active: true,
    });
    prisma.resources.update.mockResolvedValue({
      resource_id: 'res-1',
      scope_level: 'union',
      scope_id: 7,
      active: true,
      users: null,
    });
    const { service } = buildService(prisma);

    await service.update(
      'res-1',
      { resource_category_id: null, club_type_id: null },
      undefined,
      unionAdmin,
    );

    expect(prisma.resources.update.mock.calls[0][0].data).toEqual({
      resource_category_id: null,
      club_type_id: null,
    });
    expect(prisma.resource_categories.findUnique).not.toHaveBeenCalled();
    expect(prisma.club_types.findUnique).not.toHaveBeenCalled();
  });
});

describe('ResourcesService summary, overview and publish targets', () => {
  it('summary counts by type and hides «Eliminados» without resources:delete', async () => {
    const prisma = buildPrisma();
    prisma.resources.count.mockResolvedValue(4);
    prisma.resources.groupBy.mockResolvedValue([
      { resource_type: 'document', _count: { _all: 3 } },
      { resource_type: 'text', _count: { _all: 1 } },
    ]);
    const { service } = buildService(prisma);

    await expect(
      service.summary({ resource_type: 'audio' }, unionAssistant),
    ).resolves.toEqual({
      published: 4,
      published_by_my_territory: 4,
      new_30d: 4,
      by_type: { document: 3, audio: 0, image: 0, video_link: 0, text: 1 },
      deleted: null,
    });
    // resource_type is not a summary filter.
    expect(JSON.stringify(prisma.resources.count.mock.calls)).not.toContain(
      'audio',
    );

    const admin = await service.summary({}, unionAdmin);
    expect(admin.deleted).toBe(4);
  });

  it('summary counts every published resource as changeable for super-admin', async () => {
    const prisma = buildPrisma();
    prisma.resources.count.mockImplementation(({ where }) =>
      Promise.resolve(
        JSON.stringify(where).includes('"scope_level":"system"') ? 1 : 6,
      ),
    );
    prisma.resources.groupBy.mockResolvedValue([]);
    const { service } = buildService(prisma);

    const summary = await service.summary({}, superAdmin);

    expect(summary.published).toBe(6);
    expect(summary.published_by_my_territory).toBe(6);
  });

  it('overview adds reach and «Cómo lo ve un miembro»', async () => {
    const prisma = buildPrisma();
    prisma.resources.findFirst.mockResolvedValue({
      resource_id: 'res-1',
      scope_level: 'union',
      scope_id: 7,
      club_type_id: 2,
      resource_category_id: 5,
      file_key: null,
      active: true,
      users: null,
      deleted_by_user: null,
    });
    prisma.unions.findMany.mockResolvedValue([
      { union_id: 7, name: 'Unión 7' },
    ]);
    prisma.club_types.findMany.mockResolvedValue([
      { club_type_id: 2, name: 'Conquistadores' },
    ]);
    prisma.clubs.count.mockResolvedValue(12);
    prisma.users.count.mockResolvedValue(340);
    prisma.resources.count.mockResolvedValue(8);
    prisma.resources.findMany
      .mockResolvedValueOnce([
        { resource_id: 'a', title: 'A', resource_type: 'document' },
      ])
      .mockResolvedValueOnce([
        { resource_id: 'b', title: 'B', resource_type: 'text' },
      ]);
    const { service, memberTerritory } = buildService(prisma);

    const result = await service.overview('res-1', unionAdmin);

    expect(result).toMatchObject({
      resource_id: 'res-1',
      signed_url: null,
      can_edit: true,
      can_delete: true,
      scope_name: 'Unión 7',
      reach: {
        clubs: 12,
        people: 340,
        by_club_type: [
          { club_type_id: 2, name: 'Conquistadores', clubs: 12, people: 340 },
        ],
      },
      member_view: {
        scope_name: 'Unión 7',
        others: 8,
        sample: [
          { resource_id: 'a', title: 'A', resource_type: 'document' },
          { resource_id: 'b', title: 'B', resource_type: 'text' },
        ],
      },
    });
    expect(memberTerritory.effectiveAssignmentForScope).toHaveBeenCalledWith({
      level: 'union',
      unionId: 7,
    });
    expect(prisma.users.count).toHaveBeenCalledWith({
      where: {
        active: true,
        club_role_assignments: {
          some: {
            active: true,
            club_sections: {
              active: true,
              club_type_id: 2,
              clubs: { active: true, local_fields: { union_id: 7 } },
            },
          },
        },
      },
    });
  });

  it('overview hides deleted resources from actors without resources:delete', async () => {
    const { service, prisma } = buildService();

    await expect(
      service.overview('res-1', unionAssistant),
    ).rejects.toBeInstanceOf(AppNotFoundException);
    expect(prisma.resources.findFirst).toHaveBeenCalledTimes(1);
  });

  it('publish targets: anchored actors get their anchor only', async () => {
    const prisma = buildPrisma();
    prisma.unions.findUnique.mockResolvedValue({
      name: 'Unión 7',
      divisions: { name: 'DIA' },
    });
    const { service } = buildService(prisma);

    await expect(service.publishTargets(unionAdmin)).resolves.toEqual([
      { level: 'union', nodes: [{ id: 7, name: 'Unión 7', context: 'DIA' }] },
    ]);
    await expect(service.publishTargets(coordinator)).resolves.toEqual([]);
    await expect(service.publishTargets(unanchoredAdmin)).rejects.toMatchObject(
      { code: ErrorCode.ADMIN_USER_SCOPE_MISSING },
    );
  });

  it('publish targets: super-admin gets system and every active node', async () => {
    const prisma = buildPrisma();
    prisma.divisions.findMany.mockResolvedValue([
      { division_id: 1, name: 'DIA' },
    ]);
    prisma.unions.findMany.mockResolvedValue([
      { union_id: 7, name: 'Unión 7', divisions: { name: 'DIA' } },
    ]);
    prisma.local_fields.findMany.mockResolvedValue([
      { local_field_id: 30, name: 'Campo 30', unions: { name: 'Unión 7' } },
    ]);
    const { service } = buildService(prisma);

    await expect(service.publishTargets(superAdmin)).resolves.toEqual([
      {
        level: 'system',
        nodes: [{ id: null, name: 'Sistema', context: null }],
      },
      { level: 'division', nodes: [{ id: 1, name: 'DIA', context: null }] },
      { level: 'union', nodes: [{ id: 7, name: 'Unión 7', context: 'DIA' }] },
      {
        level: 'local_field',
        nodes: [{ id: 30, name: 'Campo 30', context: 'Unión 7' }],
      },
    ]);
  });
});

describe('ResourcesService file replacement', () => {
  it('replaces the stored file (same type) and removes the previous object', async () => {
    const prisma = buildPrisma();
    prisma.resources.findUnique.mockResolvedValue({
      resource_id: 'res-1',
      resource_type: 'document',
      scope_level: 'system',
      scope_id: null,
      file_key: 'system/system/old.pdf',
      active: true,
    });
    prisma.resources.update.mockResolvedValue({
      resource_id: 'res-1',
      scope_level: 'system',
      scope_id: null,
      active: true,
      file_key: 'system/system/new.pdf',
      users: null,
    });
    const fileStorage = {
      upload: jest.fn().mockResolvedValue({ key: 'system/system/new.pdf' }),
      deleteMany: jest.fn().mockResolvedValue(undefined),
    };
    const { service } = buildService(prisma, fileStorage);

    await service.update(
      'res-1',
      { title: 'Manual actualizado' },
      {
        buffer: Buffer.from('%PDF-1.4\n'),
        originalname: Buffer.from('Guía IRÉ.pdf', 'utf8').toString('latin1'),
        mimetype: 'application/pdf',
        size: 9,
      } as Express.Multer.File,
      superAdmin,
    );

    expect(fileStorage.upload).toHaveBeenCalledWith(
      'RESOURCES_FILES',
      expect.stringMatching(/^system\/system\/.+\.pdf$/),
      Buffer.from('%PDF-1.4\n'),
      { contentType: 'application/pdf' },
    );
    expect(prisma.resources.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          title: 'Manual actualizado',
          file_key: 'system/system/new.pdf',
          file_name: 'Guía IRÉ.pdf',
          file_size: 9,
          file_mime_type: 'application/pdf',
        }),
      }),
    );
    expect(fileStorage.deleteMany).toHaveBeenCalledWith('RESOURCES_FILES', [
      'system/system/old.pdf',
    ]);
  });

  it('does not issue signed URLs for inactive resources', async () => {
    const { service } = buildService();

    await expect(
      service.getSignedUrl('res-1', superAdmin),
    ).rejects.toBeInstanceOf(AppNotFoundException);
  });
});

describe('ResourcesService app visibility (unchanged)', () => {
  const member = {
    grants: {
      global_roles: [],
      club_assignments: [
        {
          assignment_id: 'assignment-1',
          role_name: 'director',
          permissions: ['resources:read'],
          section: { club_section_id: 123, club_type_id: 2 },
          scope: {
            union: { id: 20, name: 'Unión Norte' },
            local_field: { id: 30, name: 'Campo Centro' },
          },
        },
      ],
    },
    active_assignment: { assignment_id: 'assignment-1' },
    effective: {
      permissions: ['resources:read'],
      scope: {
        global: { division: { id: 1, name: 'DIA' } },
        club: { section: { club_section_id: 123, club_type_id: 2 } },
      },
    },
  };

  it('keeps system, division, union, local field and the active club type', async () => {
    const { service, prisma } = buildService();

    await service.getVisibleResources({ search: '100%_ok' }, member);

    expect(prisma.resources.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          title: { contains: '100\\%\\_ok', mode: 'insensitive' },
          AND: [
            {
              OR: expect.arrayContaining([
                { scope_level: 'system' },
                { scope_level: 'division', scope_id: 1 },
                { scope_level: 'union', scope_id: 20 },
                { scope_level: 'local_field', scope_id: 30 },
              ]),
            },
            { OR: [{ club_type_id: null }, { club_type_id: 2 }] },
          ],
        }),
      }),
    );
  });
});

describe('ResourcesService createFromUploaded magic bytes', () => {
  const dto = {
    title: 'Manual',
    resource_type: 'document' as const,
    scope_level: 'system' as const,
    file_key: 'system/system/abc.pdf',
    file_name: 'manual.pdf',
    file_mime_type: 'application/pdf',
    file_size: 1024,
  };

  function build(prefix: Buffer) {
    const prisma = buildPrisma();
    prisma.resources.create.mockResolvedValue({ resource_id: 'resource-1' });
    const fileStorage = {
      getObjectInfo: jest.fn().mockResolvedValue({
        size: 1024,
        contentType: 'application/pdf',
      }),
      getObjectPrefix: jest.fn().mockResolvedValue(prefix),
    };
    return buildService(prisma, fileStorage);
  }

  it('persists when the R2 prefix matches the declared PDF MIME', async () => {
    const { service, prisma } = build(Buffer.from('%PDF-1.7\n'));

    await expect(
      service.createFromUploaded(dto, 'user-1', superAdmin),
    ).resolves.toEqual({ resource_id: 'resource-1' });
    expect(prisma.resources.create).toHaveBeenCalled();
  });

  it('rejects when magic bytes do not match the declared MIME', async () => {
    const { service, prisma } = build(Buffer.from([0xff, 0xd8, 0xff, 0xe0]));

    await expect(
      service.createFromUploaded(dto, 'user-1', superAdmin),
    ).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_FILE_CONTENT_MISMATCH,
    });
    expect(prisma.resources.create).not.toHaveBeenCalled();
  });
});
