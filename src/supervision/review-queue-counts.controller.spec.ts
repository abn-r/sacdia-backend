import { ValidationPipe } from '@nestjs/common';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../config/i18n-validation-details';
import { ReviewQueueCountsQueryDto } from './dto/review-queue-counts.dto';
import { ReviewQueueCountsController } from './review-queue-counts.controller';

describe('ReviewQueueCountsController', () => {
  const service = { getCounts: jest.fn(), getMembershipSections: jest.fn() };
  const controller = new ReviewQueueCountsController(service as never);
  const user = { user_id: 'actor-1' };

  beforeEach(() => jest.resetAllMocks());

  describe('include query validation (global pipe options)', () => {
    const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
    const check = (value: unknown) =>
      pipe.transform(value, {
        type: 'query',
        metatype: ReviewQueueCountsQueryDto,
      });

    it('rejects include=foo with a 400', async () => {
      await expect(check({ include: 'foo' })).rejects.toMatchObject({
        status: 400,
      });
    });

    it('accepts include=oldest and no include at all', async () => {
      await expect(check({ include: 'oldest' })).resolves.toMatchObject({
        include: 'oldest',
      });
      await expect(check({})).resolves.toBeDefined();
    });
  });

  it('without include answers { counts } only and never asks for oldest', async () => {
    service.getCounts.mockResolvedValue({ transfers: 1 });

    const result = await controller.getCounts(user, {});

    expect(service.getCounts).toHaveBeenCalledWith('actor-1');
    expect(result).toEqual({
      status: 'success',
      data: { counts: { transfers: 1 } },
    });
    expect(result.data).not.toHaveProperty('oldest');
  });

  it('with include=oldest answers counts and oldest', async () => {
    service.getCounts.mockResolvedValue({
      counts: { transfers: 1 },
      oldest: { transfers: '2026-01-01T00:00:00.000Z' },
    });

    const result = await controller.getCounts(user, { include: 'oldest' });

    expect(service.getCounts).toHaveBeenCalledWith('actor-1', {
      includeOldest: true,
    });
    expect(result.data).toEqual({
      counts: { transfers: 1 },
      oldest: { transfers: '2026-01-01T00:00:00.000Z' },
    });
  });
});
