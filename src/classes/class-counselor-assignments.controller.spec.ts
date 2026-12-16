import { AUTHORIZATION_RESOURCE_KEY } from '../common/decorators/authorization-resource.decorator';
import { ClassCounselorAssignmentsController } from './class-counselor-assignments.controller';
import { ClassCounselorAssignmentsService } from './class-counselor-assignments.service';

describe('ClassCounselorAssignmentsController', () => {
  const service = {
    listAssignments: jest.fn(),
    createAssignment: jest.fn(),
    updateAssignment: jest.fn(),
    removeAssignment: jest.fn(),
  };

  let controller: ClassCounselorAssignmentsController;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new ClassCounselorAssignmentsController(
      service as unknown as ClassCounselorAssignmentsService,
    );
  });

  it('delegates creation with club, section and actor scope', async () => {
    service.createAssignment.mockResolvedValue({
      assignment_id: '44444444-4444-4444-4444-444444444444',
    });

    const dto = {
      user_id: '22222222-2222-2222-2222-222222222222',
      class_id: 7,
    };

    await expect(
      controller.createAssignment(1, 20, dto, {
        sub: '11111111-1111-1111-1111-111111111111',
      }),
    ).resolves.toEqual({
      assignment_id: '44444444-4444-4444-4444-444444444444',
    });

    expect(service.createAssignment).toHaveBeenCalledWith({
      clubId: 1,
      sectionId: 20,
      actorUserId: '11111111-1111-1111-1111-111111111111',
      dto,
    });
  });

  it('delegates scoped listing with optional filters', async () => {
    service.listAssignments.mockResolvedValue([]);

    await expect(
      controller.listAssignments(1, 20, 2026, 7, 'false'),
    ).resolves.toEqual([]);

    expect(service.listAssignments).toHaveBeenCalledWith({
      clubId: 1,
      sectionId: 20,
      ecclesiasticalYearId: 2026,
      classId: 7,
      active: false,
      withoutContact: false,
    });
  });

  it('delegates patch and delete by assignment id', async () => {
    service.updateAssignment.mockResolvedValue({
      assignment_id: '44444444-4444-4444-4444-444444444444',
    });
    service.removeAssignment.mockResolvedValue({
      assignment_id: '44444444-4444-4444-4444-444444444444',
    });

    await expect(
      controller.updateAssignment('44444444-4444-4444-4444-444444444444', {
        responsibility_type: 'assistant',
      }),
    ).resolves.toEqual({
      assignment_id: '44444444-4444-4444-4444-444444444444',
    });
    await expect(
      controller.removeAssignment('44444444-4444-4444-4444-444444444444'),
    ).resolves.toEqual({
      assignment_id: '44444444-4444-4444-4444-444444444444',
    });
  });

  describe('authorization resource', () => {
    const resourceOf = (handler: unknown) =>
      Reflect.getMetadata(AUTHORIZATION_RESOURCE_KEY, handler as object);
    const proto = ClassCounselorAssignmentsController.prototype;

    it('lets a coordinator read the sections their scope covers, and nothing else', () => {
      expect(resourceOf(proto.listAssignments)).toEqual({
        type: 'club_section',
        idParam: 'sectionId',
        clubIdParam: 'clubId',
        coordinatorSections: true,
        pastorDistrict: true,
      });
    });

    it('asks the service to leave contact data out when the pastor grant is set', async () => {
      service.listAssignments.mockResolvedValue([]);
      await controller.listAssignments(1, 20, 2026, 7, undefined, {
        pastorDistrictGrant: true,
      });
      expect(service.listAssignments).toHaveBeenCalledWith(
        expect.objectContaining({ withoutContact: true }),
      );
      await controller.listAssignments(1, 20, 2026, 7, undefined, {});
      expect(service.listAssignments).toHaveBeenLastCalledWith(
        expect.objectContaining({ withoutContact: false }),
      );
    });

    it('keeps the write handlers closed to the coordinator path', () => {
      for (const handler of [
        proto.createAssignment,
        proto.updateAssignment,
        proto.removeAssignment,
      ]) {
        const resource = resourceOf(handler);
        expect(resource).toBeDefined();
        expect(resource.coordinatorSections).toBeUndefined();
        expect(resource.pastorDistrict).toBeUndefined();
      }
    });
  });
});
