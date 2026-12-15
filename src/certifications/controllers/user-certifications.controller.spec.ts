import { Test, TestingModule } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import { UserCertificationsController } from '../certifications.controller';
import { CertificationsService } from '../certifications.service';
import { CertificationEnrollmentsService } from '../enrollments/certification-enrollments.service';
import { PERMISSIONS_KEY } from '../../common/decorators/permissions.decorator';
import { AUTHORIZATION_RESOURCE_KEY } from '../../common/decorators/authorization-resource.decorator';
import { JwtAuthGuard, PermissionsGuard } from '../../common/guards';
import { ErrorCode } from '../../common/errors/error-codes';
import type { ResolvedAuthorizationProfile } from '../../common/services/authorization-context.service';

const ACTOR_ID = 'actor-uuid';
const TARGET_ID = '11111111-1111-4111-8111-111111111111';
const profile = {} as ResolvedAuthorizationProfile;

describe('UserCertificationsController (panel follow-up)', () => {
  let controller: UserCertificationsController;
  const certifications = {
    withdrawEnrollment: jest.fn(),
  };
  const enrollments = {
    list: jest.fn(),
    requirementStats: jest.fn(),
  };
  const reflector = new Reflector();

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      controllers: [UserCertificationsController],
      providers: [
        { provide: CertificationsService, useValue: certifications },
        { provide: CertificationEnrollmentsService, useValue: enrollments },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(PermissionsGuard)
      .useValue({ canActivate: () => true })
      .compile();
    controller = module.get(UserCertificationsController);
  });

  describe('permission metadata', () => {
    const meta = (method: keyof UserCertificationsController) => ({
      permissions: reflector.get(
        PERMISSIONS_KEY,
        UserCertificationsController.prototype[method] as () => unknown,
      ),
      resource: reflector.get(
        AUTHORIZATION_RESOURCE_KEY,
        UserCertificationsController.prototype[method] as () => unknown,
      ),
    });

    it('enrollments list needs user_certifications:read on the global resource (binds local_field_id)', () => {
      expect(meta('listEnrollments')).toEqual({
        permissions: { permissions: ['user_certifications:read'], mode: 'all' },
        resource: {
          type: 'global',
          bind: [
            {
              kind: 'local_field',
              source: 'query',
              field: 'local_field_id',
              optional: true,
            },
          ],
        },
      });
    });

    it('requirement-stats needs user_certifications:read on the global resource', () => {
      expect(meta('getRequirementStats')).toEqual({
        permissions: { permissions: ['user_certifications:read'], mode: 'all' },
        resource: {
          type: 'global',
          bind: [
            {
              kind: 'local_field',
              source: 'query',
              field: 'local_field_id',
              optional: true,
            },
          ],
        },
      });
    });

    it('withdraw needs user_certifications:manage on the user resource (territory by guard)', () => {
      expect(meta('withdrawCertification')).toEqual({
        permissions: {
          permissions: ['user_certifications:manage'],
          mode: 'all',
        },
        resource: { type: 'user', ownerParam: 'userId' },
      });
    });
  });

  it('passes the authorization profile to the list', async () => {
    enrollments.list.mockResolvedValue({ items: [] });
    const query = { situation: 'revision' as const };

    const result = await controller.listEnrollments(
      { user: { sub: ACTOR_ID }, authorizationProfile: profile },
      1,
      query,
    );

    expect(enrollments.list).toHaveBeenCalledWith(1, query, profile);
    expect(result).toEqual({ status: 'success', data: { items: [] } });
  });

  it('rejects the list without a resolved profile', async () => {
    await expect(
      controller.listEnrollments({ user: {} }, 1, {}),
    ).rejects.toMatchObject({ code: ErrorCode.GUARD_USER_NOT_AUTHENTICATED });
    expect(enrollments.list).not.toHaveBeenCalled();
  });

  it('passes the authorization profile to requirement-stats', async () => {
    enrollments.requirementStats.mockResolvedValue({ sections: [] });
    await controller.getRequirementStats(
      { user: { sub: ACTOR_ID }, authorizationProfile: profile },
      1,
      { local_field_id: 5 },
    );
    expect(enrollments.requirementStats).toHaveBeenCalledWith(
      1,
      { local_field_id: 5 },
      profile,
    );
  });

  describe('withdrawCertification', () => {
    it('withdraws with the ACTOR (not the participant) and the reason', async () => {
      certifications.withdrawEnrollment.mockResolvedValue({ message: 'ok' });

      const result = await controller.withdrawCertification(
        { user: { sub: ACTOR_ID } },
        TARGET_ID,
        4,
        { reason: 'Left the club' },
      );

      expect(certifications.withdrawEnrollment).toHaveBeenCalledWith(
        TARGET_ID,
        4,
        ACTOR_ID,
        'Left the club',
      );
      expect(result).toEqual({ status: 'success', message: 'ok' });
    });

    it('rejects when the actor cannot be identified', async () => {
      await expect(
        controller.withdrawCertification({ user: {} }, TARGET_ID, 4, {
          reason: 'abc',
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.GUARD_USER_NOT_AUTHENTICATED,
      });
      expect(certifications.withdrawEnrollment).not.toHaveBeenCalled();
    });
  });
});
