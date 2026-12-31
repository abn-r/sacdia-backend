import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ListCertificationEnrollmentsDto } from './list-certification-enrollments.dto';
import { WithdrawCertificationDto } from './withdraw-certification.dto';

const check = async <T extends object>(cls: new () => T, plain: object) =>
  validate(plainToInstance(cls, plain));

describe('ListCertificationEnrollmentsDto', () => {
  it('defaults to limit 500', () => {
    expect(plainToInstance(ListCertificationEnrollmentsDto, {}).limit).toBe(
      500,
    );
  });

  it('accepts the contract query', async () => {
    expect(
      await check(ListCertificationEnrollmentsDto, {
        page: '2',
        limit: '500',
        search: ' orion ',
        status: 'IN_PROGRESS',
        local_field_id: '5',
        situation: 'parado',
      }),
    ).toHaveLength(0);
  });

  it.each([
    { limit: 501 },
    { limit: 0 },
    { situation: 'urgent' },
    { status: 'NOPE' },
    { local_field_id: 'x' },
  ])('rejects %j', async (bad) => {
    expect((await check(ListCertificationEnrollmentsDto, bad)).length).toBe(1);
  });
});

describe('WithdrawCertificationDto', () => {
  it('trims and accepts 3 to 500 characters', async () => {
    const dto = plainToInstance(WithdrawCertificationDto, {
      reason: '  abc  ',
    });
    expect(dto.reason).toBe('abc');
    expect(await validate(dto)).toHaveLength(0);
    expect(
      await check(WithdrawCertificationDto, { reason: 'x'.repeat(500) }),
    ).toHaveLength(0);
  });

  it.each([
    {},
    { reason: '' },
    { reason: '  ab  ' },
    { reason: 'x'.repeat(501) },
    { reason: 7 },
  ])('rejects %j', async (bad) => {
    expect((await check(WithdrawCertificationDto, bad)).length).toBeGreaterThan(
      0,
    );
  });
});
