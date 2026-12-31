import { ValidationPipe } from '@nestjs/common';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../../config/i18n-validation-details';
import { buildValidationErrorBody } from '../../common/validation/validation-error-body';
import { ReviewAssignmentRequestDto } from './review-assignment-request.dto';
import { ReviewTransferRequestDto } from './review-transfer-request.dto';

const pipe = new ValidationPipe({
  ...GLOBAL_VALIDATION_PIPE_OPTIONS,
  exceptionFactory: (errors) => errors as never,
});

describe.each([
  ['ReviewAssignmentRequestDto', ReviewAssignmentRequestDto],
  ['ReviewTransferRequestDto', ReviewTransferRequestDto],
])('%s action', (_name, metatype) => {
  it('accepts approved without comment and rejected with a 5-500 comment', async () => {
    await expect(
      pipe.transform({ action: 'approved' }, { type: 'body', metatype }),
    ).resolves.toMatchObject({ action: 'approved' });
    await expect(
      pipe.transform(
        { action: 'rejected', comment: '  sin cupo  ' },
        { type: 'body', metatype },
      ),
    ).resolves.toMatchObject({ action: 'rejected', comment: 'sin cupo' });
  });

  it.each([
    ['missing', undefined],
    ['blank', '      '],
    ['too short', 'abcd'],
    ['too long', 'a'.repeat(501)],
  ])('refuses a rejection with a %s comment', async (_label, comment) => {
    await expect(
      pipe.transform(
        { action: 'rejected', comment },
        { type: 'body', metatype },
      ),
    ).rejects.toBeDefined();
  });

  it('keeps the approve comment optional with a 500 cap', async () => {
    await expect(
      pipe.transform(
        { action: 'approved', comment: 'ok' },
        { type: 'body', metatype },
      ),
    ).resolves.toMatchObject({ comment: 'ok' });
    await expect(
      pipe.transform(
        { action: 'approved', comment: 'a'.repeat(501) },
        { type: 'body', metatype },
      ),
    ).rejects.toBeDefined();
  });

  it('lists the valid values when the action is not allowed', async () => {
    const errors = (await pipe
      .transform({ action: 'maybe' }, { type: 'body', metatype })
      .catch((e: unknown) => e)) as Array<{
      constraints: Record<string, string>;
    }>;

    const message = Object.values(errors[0].constraints).join(' ');
    expect(message).toContain('approved, rejected');

    const body = buildValidationErrorBody({
      errors,
      path: '/x',
      translate: (_key, args) => `values=${String(args?.values)}`,
    });
    expect(body.message).toEqual(['values=approved, rejected']);
  });
});
