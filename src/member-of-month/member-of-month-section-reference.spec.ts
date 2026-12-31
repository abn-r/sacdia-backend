import { MemberOfMonthService } from './member-of-month.service';
import { applicationClientStub } from '../common/reference-data/reference-memory.testing';
import { photoStorageStub } from '../common/testing/member-photo-storage.testing';

describe('MemberOfMonthService remembered section', () => {
  it('still rejects a section of another club', async () => {
    const findUnique = jest
      .fn()
      .mockResolvedValue({ club_section_id: 21, main_club_id: 9 });
    const service = new MemberOfMonthService(
      applicationClientStub({ club_sections: { findUnique } }),
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      photoStorageStub() as never,
    );
    await expect(
      service['validateClubSection'](9, 21),
    ).resolves.toBeUndefined();

    await expect(service['validateClubSection'](8, 21)).rejects.toMatchObject({
      code: 'MOM_SECTION_NOT_FOUND',
    });
    expect(findUnique).toHaveBeenCalledTimes(1);
  });
});
