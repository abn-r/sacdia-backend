import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { EvaluateSectionDto } from './evaluate-section.dto';

const check = async (plain: Record<string, unknown>) => {
  const dto = plainToInstance(EvaluateSectionDto, plain);
  const errors = await validate(dto);
  return { dto, fields: errors.map((e) => e.property) };
};

describe('EvaluateSectionDto', () => {
  it('keeps the old contract: only earned_points (decision defaults to APPROVED)', async () => {
    const { fields, dto } = await check({ earned_points: 80, notes: 'ok' });
    expect(fields).toEqual([]);
    expect(dto.decision).toBeUndefined();
  });

  it('APPROVED needs earned_points', async () => {
    expect((await check({ decision: 'APPROVED' })).fields).toContain(
      'earned_points',
    );
    expect((await check({})).fields).toContain('earned_points');
  });

  it('APPROVED does not need a reason', async () => {
    expect(
      (await check({ decision: 'APPROVED', earned_points: 0 })).fields,
    ).toEqual([]);
  });

  it('REJECTED needs a reason of 5 to 500 characters and no points', async () => {
    expect((await check({ decision: 'REJECTED' })).fields).toContain('reason');
    expect(
      (await check({ decision: 'REJECTED', reason: 'abc' })).fields,
    ).toContain('reason');
    expect(
      (await check({ decision: 'REJECTED', reason: '     ' })).fields,
    ).toContain('reason');
    expect(
      (await check({ decision: 'REJECTED', reason: 'x'.repeat(501) })).fields,
    ).toContain('reason');
    expect(
      (await check({ decision: 'REJECTED', reason: 'Motivo claro' })).fields,
    ).toEqual([]);
  });

  it('rejects an unknown decision and negative points', async () => {
    expect(
      (await check({ decision: 'MAYBE', earned_points: 1 })).fields,
    ).toContain('decision');
    expect((await check({ earned_points: -1 })).fields).toContain(
      'earned_points',
    );
  });
});
