import { PERMISSIONS_KEY } from '../common/decorators/permissions.decorator';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AUTHORIZATION_RESOURCE_KEY } from '../common/decorators/authorization-resource.decorator';
import { CLUB_ROLES_KEY } from '../common/guards/club-roles.guard';
import { ClubsController } from './clubs.controller';
import { UpdateClubDto } from './dto/club.dto';

describe('ClubsController.getAssignableRoles', () => {
  it('delegates to ClubsService with route params', async () => {
    const getAssignableRoles = jest.fn().mockResolvedValue({ roles: [] });
    const controller = new ClubsController(
      { getAssignableRoles } as never,
      {} as never,
    );

    await expect(controller.getAssignableRoles(10, 7, 'u1')).resolves.toEqual({
      roles: [],
    });
    expect(getAssignableRoles).toHaveBeenCalledWith(10, 7, 'u1');
  });

  it('requires club_roles:read', () => {
    const meta = Reflect.getMetadata(
      PERMISSIONS_KEY,
      ClubsController.prototype.getAssignableRoles,
    );
    expect(meta).toEqual({ permissions: ['club_roles:read'], mode: 'all' });
  });
});

describe('ClubsController deactivate and reactivate', () => {
  it('needs clubs:delete without a club role, on both routes', () => {
    for (const handler of [
      ClubsController.prototype.remove,
      ClubsController.prototype.reactivate,
    ]) {
      expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toEqual({
        permissions: ['clubs:delete'],
        mode: 'all',
      });
      expect(Reflect.getMetadata(CLUB_ROLES_KEY, handler)).toBeUndefined();
      expect(Reflect.getMetadata(AUTHORIZATION_RESOURCE_KEY, handler)).toEqual(
        expect.objectContaining({ type: 'club', clubIdParam: 'clubId' }),
      );
    }
  });
});

describe('UpdateClubDto', () => {
  it('rejects active: the club board never deactivates its club', async () => {
    const dto = plainToInstance(UpdateClubDto, { name: 'Club', active: false });

    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

    expect(errors.some((error) => error.property === 'active')).toBe(true);
  });
});
