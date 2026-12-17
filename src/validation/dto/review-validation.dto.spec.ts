import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ReviewValidationDto } from './review-validation.dto';

const check = async (plain: object) => {
  const dto = plainToInstance(ReviewValidationDto, plain);
  return { dto, errors: await validate(dto) };
};

describe('ReviewValidationDto action casing (B6)', () => {
  it.each(['approved', 'APPROVED', 'Approved', ' aPPROVED '])(
    'accepts %p and normalizes it to approved',
    async (action) => {
      const { dto, errors } = await check({ action });
      expect(errors).toEqual([]);
      expect(dto.action).toBe('approved');
    },
  );

  it.each(['rejected', 'REJECTED', 'Rejected'])(
    'accepts %p (with a reason) and normalizes it to rejected',
    async (action) => {
      const { dto, errors } = await check({
        action,
        comment: 'Falta evidencia',
      });
      expect(errors).toEqual([]);
      expect(dto.action).toBe('rejected');
    },
  );

  it('still demands a reason when rejecting, whatever the casing', async () => {
    const { errors } = await check({ action: 'REJECTED' });
    expect(errors.map((e) => e.property)).toContain('comment');
  });

  it.each(['pending', '', 'approve'])('rejects %p', async (action) => {
    const { errors } = await check({ action });
    expect(errors.map((e) => e.property)).toEqual(['action']);
  });

  it('rejects a non string action', async () => {
    const { errors } = await check({ action: 1 });
    expect(errors.map((e) => e.property)).toEqual(['action']);
  });
});
