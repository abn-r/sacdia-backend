import { PrismaService } from '../prisma/prisma.service';
import { findSectionReference } from '../common/reference-data/reference-data';
import { ClassCounselorAssignmentsService } from './class-counselor-assignments.service';
import { ClassProgressScopeService } from './class-progress-scope.service';
import { applicationClientStub } from '../common/reference-data/reference-memory.testing';

const section = (overrides: Record<string, unknown> = {}) => ({
  club_section_id: 20,
  main_club_id: 1,
  club_type_id: 2,
  active: true,
  ...overrides,
});

describe.each([
  [
    'ClassCounselorAssignmentsService',
    (prisma: PrismaService) => {
      const service = new ClassCounselorAssignmentsService(
        prisma,
        {} as never,
        {} as never,
      );
      return (clubId: number) =>
        service['assertSectionBelongsToClub'](clubId, 20);
    },
  ],
  [
    'ClassProgressScopeService',
    (prisma: PrismaService) => {
      const service = new ClassProgressScopeService(
        prisma,
        {} as never,
        {} as never,
        {} as never,
      );
      return (clubId: number) => service['resolveSection'](clubId, 20);
    },
  ],
])('%s remembered section', (_name, build) => {
  const rejection = { code: 'CLASS_COUNSELOR_SECTION_NOT_FOUND' };

  it('still rejects an inactive section', async () => {
    const findUnique = jest.fn().mockResolvedValue(section({ active: false }));
    const prisma = applicationClientStub({ club_sections: { findUnique } });
    await findSectionReference(prisma, 20);

    await expect(build(prisma)(1)).rejects.toMatchObject(rejection);
    expect(findUnique).toHaveBeenCalledTimes(1);
  });

  it('still rejects a section of another club', async () => {
    const findUnique = jest.fn().mockResolvedValue(section());
    const resolve = build(
      applicationClientStub({ club_sections: { findUnique } }),
    );
    await expect(resolve(1)).resolves.toMatchObject({ club_section_id: 20 });

    await expect(resolve(9)).rejects.toMatchObject(rejection);
    expect(findUnique).toHaveBeenCalledTimes(1);
  });
});
