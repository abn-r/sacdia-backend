import { AnnualFoldersService } from '../annual-folders.service';
import { ErrorCode } from '../../common/errors/error-codes';

/**
 * Annual folder templates are written only inside the actor's territory:
 * the owner (union or local field) of the template, or of the new draft for
 * create and copy, must fall under the actor's tier.
 */

const ACTOR = 'actor-1';
const TEMPLATE_ID = 'a0000000-0000-4000-8000-000000000001';
const SECTION_ID = 'b0000000-0000-4000-8000-000000000001';

const denied = { code: ErrorCode.ANNUAL_FOLDER_TEMPLATE_TERRITORY_DENIED };

function draftTemplate(owner: {
  owner_union_id?: number | null;
  owner_local_field_id?: number | null;
}) {
  return {
    folder_template_id: TEMPLATE_ID,
    name: 'Carpeta 2026',
    club_type_id: 2,
    ecclesiastical_year_id: 1,
    active: false,
    status: 'DRAFT',
    owner_union_id: owner.owner_union_id ?? null,
    owner_local_field_id: owner.owner_local_field_id ?? null,
    sections: [],
    _count: { annual_folders: 0 },
  };
}

function build(canAccess: boolean) {
  const prisma: any = {
    local_fields: {
      findUnique: jest.fn().mockResolvedValue({
        local_field_id: 4,
        union_id: 20,
        unions: { division_id: 1 },
      }),
    },
    unions: {
      findUnique: jest.fn().mockResolvedValue({ union_id: 20, division_id: 1 }),
    },
    club_types: {
      findUnique: jest.fn().mockResolvedValue({ club_type_id: 2 }),
    },
    ecclesiastical_years: {
      findUnique: jest.fn().mockResolvedValue({ year_id: 1 }),
    },
    folder_templates: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    folder_template_sections: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    $transaction: jest.fn(),
  };
  const authorizationContext: any = {
    resolveUserAuthorization: jest.fn().mockResolvedValue({ actor: ACTOR }),
    canAccessHierarchyScope: jest.fn().mockReturnValue(canAccess),
  };
  const service = new AnnualFoldersService(
    prisma,
    {} as any,
    authorizationContext,
  );
  return { service, prisma, authorizationContext };
}

describe('AnnualFoldersService template territory', () => {
  it('checks a new field-owned template against its field, union and division', async () => {
    const { service, prisma, authorizationContext } = build(false);

    await expect(
      service.createTemplate(
        {
          name: 'Carpeta 2026',
          club_type_id: 2,
          ecclesiastical_year_id: 1,
          owner_local_field_id: 4,
        },
        ACTOR,
      ),
    ).rejects.toMatchObject(denied);

    expect(authorizationContext.canAccessHierarchyScope).toHaveBeenCalledWith(
      { actor: ACTOR },
      { division_id: 1, union_id: 20, local_field_id: 4 },
      'current-write',
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('checks a new union-owned template against the union and its division', async () => {
    const { service, authorizationContext } = build(false);

    await expect(
      service.createTemplate(
        {
          name: 'Carpeta 2026',
          club_type_id: 2,
          ecclesiastical_year_id: 1,
          owner_union_id: 20,
        },
        ACTOR,
      ),
    ).rejects.toMatchObject(denied);

    expect(authorizationContext.canAccessHierarchyScope).toHaveBeenCalledWith(
      { actor: ACTOR },
      { division_id: 1, union_id: 20, local_field_id: null },
      'current-write',
    );
  });

  it('refuses an owner that does not exist as an empty hierarchy', async () => {
    const { service, prisma, authorizationContext } = build(false);
    prisma.unions.findUnique.mockResolvedValueOnce(null);

    await expect(
      service.createTemplate(
        {
          name: 'Carpeta 2026',
          club_type_id: 2,
          ecclesiastical_year_id: 1,
          owner_union_id: 999,
        },
        ACTOR,
      ),
    ).rejects.toMatchObject(denied);

    expect(authorizationContext.canAccessHierarchyScope).toHaveBeenCalledWith(
      { actor: ACTOR },
      { division_id: null, union_id: null, local_field_id: null },
      'current-write',
    );
  });

  it('denies writes without an actor', async () => {
    const { service, authorizationContext } = build(true);

    await expect(
      service.createTemplate({
        name: 'Carpeta 2026',
        club_type_id: 2,
        ecclesiastical_year_id: 1,
        owner_union_id: 20,
      }),
    ).rejects.toMatchObject(denied);
    expect(
      authorizationContext.resolveUserAuthorization,
    ).not.toHaveBeenCalled();
  });

  it('checks the target owner of a copy, not the source', async () => {
    const { service, prisma } = build(false);
    prisma.folder_templates.findUnique.mockResolvedValueOnce(
      draftTemplate({ owner_union_id: 30 }),
    );

    await expect(
      service.copyTemplate(
        TEMPLATE_ID,
        { owner_union_id: null, owner_local_field_id: 4 },
        ACTOR,
      ),
    ).rejects.toMatchObject(denied);

    expect(prisma.local_fields.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { local_field_id: 4 } }),
    );
    expect(prisma.unions.findUnique).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('checks the stored owner before deleting a draft', async () => {
    const { service, prisma } = build(false);
    prisma.folder_templates.findUnique.mockResolvedValueOnce(
      draftTemplate({ owner_local_field_id: 4 }),
    );

    await expect(
      service.removeTemplate(TEMPLATE_ID, ACTOR),
    ).rejects.toMatchObject(denied);
    expect(prisma.folder_templates.delete).not.toHaveBeenCalled();
  });

  it('checks the template owner before adding, editing or removing a section', async () => {
    const { service, prisma } = build(false);
    prisma.folder_templates.findUnique.mockResolvedValueOnce(
      draftTemplate({ owner_union_id: 20 }),
    );
    prisma.folder_template_sections.findUnique.mockResolvedValue({
      section_id: SECTION_ID,
      folder_template_id: TEMPLATE_ID,
      folder_template: draftTemplate({ owner_union_id: 20 }),
      _count: { evidences: 0 },
    });

    await expect(
      service.addTemplateSection(
        TEMPLATE_ID,
        { name: 'Sección' } as any,
        ACTOR,
      ),
    ).rejects.toMatchObject(denied);
    await expect(
      service.updateTemplateSection(SECTION_ID, { name: 'Otra' }, ACTOR),
    ).rejects.toMatchObject(denied);
    await expect(
      service.removeTemplateSection(SECTION_ID, ACTOR),
    ).rejects.toMatchObject(denied);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('checks both the current and the new owner when an update moves it', async () => {
    const { service, prisma, authorizationContext } = build(true);
    authorizationContext.canAccessHierarchyScope
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false);
    prisma.folder_templates.findUnique.mockResolvedValueOnce(
      draftTemplate({ owner_local_field_id: 4 }),
    );

    await expect(
      service.updateTemplate(
        TEMPLATE_ID,
        { owner_local_field_id: null, owner_union_id: 30 } as any,
        ACTOR,
      ),
    ).rejects.toMatchObject(denied);
    expect(authorizationContext.canAccessHierarchyScope).toHaveBeenCalledTimes(
      2,
    );
    expect(prisma.folder_templates.update).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
