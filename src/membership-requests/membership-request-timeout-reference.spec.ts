import { findSystemConfigValue } from '../common/reference-data/reference-data';
import { MembershipRequestsService } from './membership-requests.service';
import { applicationClientStub } from '../common/reference-data/reference-memory.testing';

describe('MembershipRequestsService pending timeout', () => {
  it('reads it live in the expiry job even when it is remembered', async () => {
    const findUnique = jest.fn().mockResolvedValue({ config_value: '8' });
    const prisma = applicationClientStub({
      system_config: { findUnique },
      $transaction: jest.fn().mockRejectedValue(new Error('stop')),
    });
    const service = new MembershipRequestsService(
      prisma,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await findSystemConfigValue(prisma, 'membership.pending_timeout_days');

    await expect(service.expireStaleRequests()).rejects.toThrow('stop');
    expect(findUnique).toHaveBeenCalledTimes(2);
  });
});
