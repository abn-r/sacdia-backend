import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ApproveRequestDto } from './approve-request.dto';

const errorsFor = async (body: Record<string, unknown>) =>
  (await validate(plainToInstance(ApproveRequestDto, body))).map(
    (error) => error.property,
  );

describe('ApproveRequestDto', () => {
  it('accepts an empty body and a boolean declared_age_confirmed', async () => {
    expect(await errorsFor({})).toEqual([]);
    expect(await errorsFor({ declared_age_confirmed: true })).toEqual([]);
    expect(await errorsFor({ declared_age_confirmed: false })).toEqual([]);
  });

  it('rejects a non-boolean declared_age_confirmed', async () => {
    expect(await errorsFor({ declared_age_confirmed: 'yes' })).toEqual([
      'declared_age_confirmed',
    ]);
    expect(await errorsFor({ declared_age_confirmed: 1 })).toEqual([
      'declared_age_confirmed',
    ]);
  });
});
