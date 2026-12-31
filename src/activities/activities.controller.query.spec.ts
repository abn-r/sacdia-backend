import { ActivitiesController } from './activities.controller';
import { ErrorCode } from '../common/errors/error-codes';

describe('ActivitiesController: panel query params', () => {
  const service = {
    findByClub: jest.fn().mockResolvedValue({ data: [], meta: {} }),
    findOne: jest.fn().mockResolvedValue({ activity_id: 1 }),
  };
  const controller = new ActivitiesController(service as never);
  const admin = { user: { sub: 'admin-1', kind: 'user' } };

  const list = (query: {
    from?: string;
    to?: string;
    sectionId?: number;
    include?: string;
  }) =>
    controller.findByClub(
      3,
      undefined,
      'true',
      undefined,
      undefined,
      undefined,
      undefined,
      admin,
      query.from,
      query.to,
      query.sectionId,
      query.include,
    );

  beforeEach(() => jest.clearAllMocks());

  it('passes from, to and sectionId as filters and opts into section_attendance', async () => {
    await list({
      from: '2026-04-01',
      to: '2026-06-30',
      sectionId: 8,
      include: 'section_attendance',
    });

    const [clubId, filters, , userSectionId, viewer, view] =
      service.findByClub.mock.calls[0];
    expect(clubId).toBe(3);
    expect(filters).toEqual({
      clubTypeId: undefined,
      active: true,
      activityTypeId: undefined,
      seriesId: undefined,
      from: '2026-04-01',
      to: '2026-06-30',
      sectionId: 8,
    });
    expect(userSectionId).toBeNull();
    expect(viewer).toBeNull();
    expect(view).toEqual({
      withoutMemberLists: false,
      sectionAttendance: true,
    });
  });

  it.each([
    [{ from: '2026-02-30' }, ErrorCode.ACTIVITY_DATE_RANGE_INVALID],
    [
      { from: '2026-06-01', to: '2026-05-01' },
      ErrorCode.ACTIVITY_DATE_RANGE_INVALID,
    ],
    [
      { include: 'section_attendance', from: '2026-04-01' },
      ErrorCode.ACTIVITY_SECTION_ATTENDANCE_RANGE_REQUIRED,
    ],
    [{ include: 'everything' }, ErrorCode.ACTIVITY_INCLUDE_INVALID],
  ])('answers 400 for %p', async (query, code) => {
    await expect(list(query)).rejects.toMatchObject({ code, status: 400 });
    expect(service.findByClub).not.toHaveBeenCalled();
  });

  it('detail: include=section_attendance opts in; unknown include is a 400', async () => {
    await controller.findOne(1, admin, 'section_attendance');
    expect(service.findOne).toHaveBeenCalledWith(1, null, {
      withoutMemberLists: false,
      sectionAttendance: true,
    });

    await expect(controller.findOne(1, admin, 'nope')).rejects.toMatchObject({
      code: ErrorCode.ACTIVITY_INCLUDE_INVALID,
    });
  });
});
