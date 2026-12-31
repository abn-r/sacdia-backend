import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  AuthorizeWithoutProofDto,
  RejectCamporeeOrderDto,
} from './review-camporee-order.dto';
import { ReviewQueueQueryDto } from './review-queue.query.dto';

describe.each([
  ['RejectCamporeeOrderDto', RejectCamporeeOrderDto],
  ['AuthorizeWithoutProofDto', AuthorizeWithoutProofDto],
])('%s reason', (_name, cls) => {
  const run = (reason: unknown) =>
    validate(plainToInstance<object, object>(cls, { reason }));

  it('rejects 4 characters', async () => {
    expect(await run('abcd')).toHaveLength(1);
  });

  it('accepts 5 characters', async () => {
    expect(await run('abcde')).toHaveLength(0);
  });

  it('trims before validating', async () => {
    expect(await run('  abcd  ')).toHaveLength(1);
    expect(await run('  abcde  ')).toHaveLength(0);
  });

  it('accepts 500 and rejects 501', async () => {
    expect(await run('a'.repeat(500))).toHaveLength(0);
    expect(await run('a'.repeat(501))).toHaveLength(1);
  });

  it('rejects missing or non-string', async () => {
    expect(await run(undefined)).not.toHaveLength(0);
    expect(await run(12345)).not.toHaveLength(0);
  });
});

describe('ReviewQueueQueryDto', () => {
  it('allows no view (default behaviour)', async () => {
    expect(
      await validate(plainToInstance(ReviewQueueQueryDto, {})),
    ).toHaveLength(0);
  });

  it('accepts known views and rejects unknown', async () => {
    for (const view of [
      'review',
      'deliver',
      'awaiting_payment',
      'rejected',
      'closed',
    ]) {
      expect(
        await validate(plainToInstance(ReviewQueueQueryDto, { view })),
      ).toHaveLength(0);
    }
    expect(
      await validate(plainToInstance(ReviewQueueQueryDto, { view: 'x' })),
    ).toHaveLength(1);
  });
});
