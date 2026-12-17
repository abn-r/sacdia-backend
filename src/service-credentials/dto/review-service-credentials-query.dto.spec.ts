import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ReviewServiceCredentialsQueryDto } from './review-service-credentials-query.dto';

async function failing(input: Record<string, unknown>): Promise<string[]> {
  const dto = plainToInstance(ReviewServiceCredentialsQueryDto, input);
  return (await validate(dto)).map((error) => error.property);
}

describe('ReviewServiceCredentialsQueryDto', () => {
  it('defaults to pending, validity all, page 1 and limit 20', () => {
    const dto = plainToInstance(ReviewServiceCredentialsQueryDto, {});
    expect(dto).toMatchObject({
      status: 'PENDING_REVIEW',
      validity: 'all',
      page: 1,
      limit: 20,
    });
    expect(dto.local_field_id).toBeUndefined();
  });

  it.each(['all', 'expiring', 'expired'])('accepts validity %s', async (v) => {
    expect(await failing({ validity: v })).toEqual([]);
  });

  it.each(['soon', 'EXPIRED', '', 'valid'])(
    'rejects validity %p',
    async (v) => {
      expect(await failing({ validity: v })).toEqual(['validity']);
    },
  );

  it('accepts validity with any status (the service ignores it)', async () => {
    expect(await failing({ status: 'REJECTED', validity: 'expired' })).toEqual(
      [],
    );
  });

  it('coerces local_field_id from the query string', async () => {
    const dto = plainToInstance(ReviewServiceCredentialsQueryDto, {
      local_field_id: '7',
    });
    expect(dto.local_field_id).toBe(7);
    expect(await validate(dto)).toEqual([]);
  });

  it.each(['0', '-3', '1.5', 'abc'])(
    'rejects local_field_id %p',
    async (value) => {
      expect(await failing({ local_field_id: value })).toEqual([
        'local_field_id',
      ]);
    },
  );
});
