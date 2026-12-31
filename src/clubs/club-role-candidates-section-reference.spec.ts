import { findSectionReference } from '../common/reference-data/reference-data';
import { ClubRoleCandidatesService } from './club-role-candidates.service';
import { applicationClientStub } from '../common/reference-data/reference-memory.testing';

describe('ClubRoleCandidatesService remembered section', () => {
  it('still rejects a section of another club', async () => {
    const findUnique = jest
      .fn()
      .mockResolvedValue({ club_section_id: 21, main_club_id: 9 });
    const prisma = applicationClientStub({ club_sections: { findUnique } });
    const service = new ClubRoleCandidatesService(
      prisma,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await findSectionReference(prisma, 21);

    await expect(service['resolveContext'](8, 21)).rejects.toMatchObject({
      code: 'CLUB_SECTION_NOT_FOUND',
    });
    expect(findUnique).toHaveBeenCalledTimes(1);
  });
});
