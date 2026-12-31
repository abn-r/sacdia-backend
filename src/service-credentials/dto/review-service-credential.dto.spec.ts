import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ApproveServiceCredentialDto } from './review-service-credential.dto';

async function failing(input: Record<string, unknown>): Promise<string[]> {
  const dto = plainToInstance(ApproveServiceCredentialDto, input);
  return (await validate(dto)).map((error) => error.property);
}

describe('ApproveServiceCredentialDto', () => {
  it('accepts an empty body', async () => {
    expect(await failing({})).toEqual([]);
  });

  it('still accepts a YYYY-MM-DD expires_at (ignored by the service), even a past one', async () => {
    expect(await failing({ expires_at: '2028-12-31' })).toEqual([]);
    expect(await failing({ expires_at: '2020-01-01' })).toEqual([]);
  });

  it.each([['31/12/2028'], ['2028-1-1'], [20281231]])(
    'keeps the format validator: %s is rejected',
    async (expires_at) => {
      expect(await failing({ expires_at })).toEqual(['expires_at']);
    },
  );
});
