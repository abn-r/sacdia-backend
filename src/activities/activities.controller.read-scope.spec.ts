import { ActivitiesController } from './activities.controller';
import { ErrorCode } from '../common/errors/error-codes';

/**
 * Activities panel B2: what the handlers do with the grants the policies
 * leave on the request (coordinatorSectionGrant / coordinatorSectionIds,
 * pastorDistrictGrant).
 */
describe('ActivitiesController: coordinator and pastor reads', () => {
  const service = {
    findByClub: jest.fn().mockResolvedValue({ data: [], meta: {} }),
    findOne: jest.fn().mockResolvedValue({ activity_id: 1 }),
    getAttendance: jest.fn().mockResolvedValue({ activity_id: 1 }),
  };
  const controller = new ActivitiesController(service as never);

  // Their own active section (another club) must not drive the member filter.
  const ownSection = {
    authorization: {
      effective: { scope: { club: { section: { club_section_id: 77 } } } },
    },
  };
  const coordinatorReq = {
    user: { sub: 'coord-1', kind: 'user' },
    coordinatorSectionGrant: true,
    coordinatorSectionIds: [5],
    ...ownSection,
  };
  const pastorReq = {
    user: { sub: 'pastor-1', kind: 'user' },
    pastorDistrictGrant: true,
    ...ownSection,
  };
  const memberReq = { user: { sub: 'member-1', kind: 'user' }, ...ownSection };

  const list = (req: object, sectionId?: number) =>
    controller.findByClub(
      100,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      req,
      '2026-04-01',
      '2026-06-30',
      sectionId,
      'section_attendance',
    );

  beforeEach(() => jest.clearAllMocks());

  it('list: a coordinator is narrowed to the covered sections, without the member filter', async () => {
    await list(coordinatorReq);
    const [, , , userSectionId, viewer, view] =
      service.findByClub.mock.calls[0];
    expect(userSectionId).toBeNull();
    expect(viewer).toBeNull();
    expect(view).toMatchObject({
      sectionAttendance: true,
      coveredSectionIds: [5],
    });
  });

  it('list: a covered sectionId passes through', async () => {
    await list(coordinatorReq, 5);
    expect(service.findByClub.mock.calls[0][1]).toMatchObject({ sectionId: 5 });
  });

  it('list: a sectionId the coordinator does not cover is a 403', async () => {
    await expect(list(coordinatorReq, 6)).rejects.toMatchObject({
      code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED,
      status: 403,
    });
    expect(service.findByClub).not.toHaveBeenCalled();
  });

  it('list: a pastor sees the whole club, without the member filter', async () => {
    await list(pastorReq, 6);
    const [, filters, , userSectionId, viewer, view] =
      service.findByClub.mock.calls[0];
    expect(filters).toMatchObject({ sectionId: 6 });
    expect(userSectionId).toBeNull();
    expect(viewer).toBeNull();
    expect(view.coveredSectionIds).toBeUndefined();
  });

  it('list: a club member keeps the member audience filter', async () => {
    await list(memberReq);
    const [, , , userSectionId, viewer, view] =
      service.findByClub.mock.calls[0];
    expect(userSectionId).toBe(77);
    expect(viewer).toBe('member-1');
    expect(view.coveredSectionIds).toBeUndefined();
  });

  it('detail: coordinator and pastor read without the member viewer; the coordinator is narrowed', async () => {
    await controller.findOne(1, coordinatorReq, 'section_attendance');
    expect(service.findOne).toHaveBeenLastCalledWith(1, null, {
      withoutMemberLists: false,
      sectionAttendance: true,
      coveredSectionIds: [5],
    });

    await controller.findOne(1, pastorReq, 'section_attendance');
    expect(service.findOne).toHaveBeenLastCalledWith(1, null, {
      withoutMemberLists: false,
      sectionAttendance: true,
      coveredSectionIds: undefined,
    });

    await controller.findOne(1, memberReq);
    expect(service.findOne).toHaveBeenLastCalledWith(
      1,
      { userId: 'member-1', sectionId: 77 },
      expect.objectContaining({ coveredSectionIds: undefined }),
    );
  });

  it('attendance: the coordinator covered sections reach the service; everyone else gets undefined', async () => {
    await controller.getAttendance(1, coordinatorReq);
    expect(service.getAttendance).toHaveBeenLastCalledWith(1, [5]);

    await controller.getAttendance(1, pastorReq);
    expect(service.getAttendance).toHaveBeenLastCalledWith(1, undefined);

    await controller.getAttendance(1, memberReq);
    expect(service.getAttendance).toHaveBeenLastCalledWith(1, undefined);
  });
});
