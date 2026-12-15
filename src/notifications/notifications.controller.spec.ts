import {
  AUTHORIZATION_RESOURCE_KEY,
  PERMISSIONS_KEY,
} from '../common/decorators';
import { NotificationsController } from './notifications.controller';

describe('NotificationsController metadata', () => {
  it('allows authenticated users to read their inbox history without notifications:send', () => {
    expect(
      Reflect.getMetadata(
        PERMISSIONS_KEY,
        NotificationsController.prototype.getHistory,
      ),
    ).toBeUndefined();
  });

  it('requires notifications:club on the active assignment for the club send', () => {
    expect(
      Reflect.getMetadata(
        PERMISSIONS_KEY,
        NotificationsController.prototype.sendToClub,
      ),
    ).toEqual({
      mode: 'all',
      permissions: ['notifications:club'],
    });
    expect(
      Reflect.getMetadata(
        AUTHORIZATION_RESOURCE_KEY,
        NotificationsController.prototype.sendToClub,
      ),
    ).toEqual({
      type: 'active_assignment',
      bind: [{ kind: 'club_section', source: 'param', field: 'instanceId' }],
    });
  });

  it('no longer exposes the legacy send, broadcast and club-target routes', () => {
    const proto = NotificationsController.prototype as unknown as Record<
      string,
      unknown
    >;
    expect(proto.sendToUser).toBeUndefined();
    expect(proto.broadcast).toBeUndefined();
    expect(proto.getAuthorizedClubTargets).toBeUndefined();
  });
});
