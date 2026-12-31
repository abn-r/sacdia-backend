import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CreateActivityDto,
  CreateActivitySeriesDto,
  RecordAttendanceDto,
  UpdateActivityDto,
} from './activities.dto';

async function nameConstraints(
  cls: new () => object,
  plain: Record<string, unknown>,
): Promise<string[]> {
  const dto = plainToInstance(cls, plain);
  const errors = await validate(dto);
  const nameError = errors.find((error) => error.property === 'name');
  return Object.keys(nameError?.constraints ?? {});
}

describe('activity DTO name validation', () => {
  describe('CreateActivityDto', () => {
    it.each(['', '   '])('rejects a blank name (%j)', async (name) => {
      await expect(
        nameConstraints(CreateActivityDto, { name }),
      ).resolves.toEqual(expect.arrayContaining(['isNotEmpty']));
    });

    it('rejects a name shorter than 3 chars after trimming', async () => {
      await expect(
        nameConstraints(CreateActivityDto, { name: '  ab  ' }),
      ).resolves.toEqual(['minLength']);
    });

    it('rejects a missing name', async () => {
      await expect(nameConstraints(CreateActivityDto, {})).resolves.not.toEqual(
        [],
      );
    });

    it('accepts and trims a valid name', async () => {
      const dto = plainToInstance(CreateActivityDto, { name: '  Campamento ' });
      expect(dto.name).toBe('Campamento');
      await expect(
        nameConstraints(CreateActivityDto, { name: '  Campamento ' }),
      ).resolves.toEqual([]);
    });

    it('applies the same rule to activity series', async () => {
      await expect(
        nameConstraints(CreateActivitySeriesDto, { name: '' }),
      ).resolves.toEqual(expect.arrayContaining(['isNotEmpty']));
    });
  });

  describe('UpdateActivityDto', () => {
    it('allows omitting the name', async () => {
      await expect(nameConstraints(UpdateActivityDto, {})).resolves.toEqual([]);
    });

    it('rejects a blank name when provided', async () => {
      await expect(
        nameConstraints(UpdateActivityDto, { name: '  ' }),
      ).resolves.toEqual(expect.arrayContaining(['isNotEmpty']));
    });

    it('rejects a name shorter than 3 chars when provided', async () => {
      await expect(
        nameConstraints(UpdateActivityDto, { name: 'ab' }),
      ).resolves.toEqual(['minLength']);
    });

    it('accepts a valid name', async () => {
      await expect(
        nameConstraints(UpdateActivityDto, { name: 'Excursión' }),
      ).resolves.toEqual([]);
    });
  });
});

async function dateConstraints(
  cls: new () => object,
  plain: Record<string, unknown>,
): Promise<string[]> {
  const errors = await validate(plainToInstance(cls, plain));
  const dateError = errors.find((error) => error.property === 'activity_date');
  return Object.keys(dateError?.constraints ?? {});
}

describe('activity DTO activity_date validation', () => {
  describe('CreateActivityDto', () => {
    it.each([
      ['missing', {}],
      ['null', { activity_date: null }],
      ['empty', { activity_date: '' }],
    ])('rejects a %s date', async (_label, plain) => {
      await expect(
        dateConstraints(CreateActivityDto, plain),
      ).resolves.not.toEqual([]);
    });

    it('accepts an ISO date', async () => {
      await expect(
        dateConstraints(CreateActivityDto, { activity_date: '2026-11-05' }),
      ).resolves.toEqual([]);
    });

    it('applies the same rule to activity series', async () => {
      await expect(
        dateConstraints(CreateActivitySeriesDto, {}),
      ).resolves.not.toEqual([]);
    });
  });

  describe('UpdateActivityDto', () => {
    it('allows omitting the date', async () => {
      await expect(dateConstraints(UpdateActivityDto, {})).resolves.toEqual([]);
    });

    it.each([
      ['null', null],
      ['empty', ''],
    ])('rejects clearing the date with %s', async (_label, value) => {
      await expect(
        dateConstraints(UpdateActivityDto, { activity_date: value }),
      ).resolves.not.toEqual([]);
    });

    it('accepts a new ISO date', async () => {
      await expect(
        dateConstraints(UpdateActivityDto, { activity_date: '2026-11-06' }),
      ).resolves.toEqual([]);
    });
  });

  describe('UpdateActivityDto active flag', () => {
    // Deactivation goes through DELETE (activities:delete), never through PATCH.
    const validateStrict = (plain: Record<string, unknown>) =>
      validate(plainToInstance(UpdateActivityDto, plain), {
        whitelist: true,
        forbidNonWhitelisted: true,
      });

    it('rejects `active` as a non-whitelisted property', async () => {
      const errors = await validateStrict({ active: false });
      expect(errors).toHaveLength(1);
      expect(errors[0].property).toBe('active');
      expect(errors[0].constraints).toHaveProperty('whitelistValidation');
    });

    it('still accepts a regular update', async () => {
      await expect(
        validateStrict({ activity_place: 'Salón' }),
      ).resolves.toEqual([]);
    });
  });
});

describe('RecordAttendanceDto', () => {
  async function errorsFor(user_ids: unknown) {
    const dto = plainToInstance(RecordAttendanceDto, { user_ids });
    return validate(dto);
  }

  it('accepts user ids of any UUID version (seeded users use v5)', async () => {
    await expect(
      errorsFor([
        '16de2271-e15c-588c-8049-a2276e4be9bc',
        '11111111-1111-4111-8111-111111111111',
      ]),
    ).resolves.toHaveLength(0);
  });

  it('rejects values that are not UUIDs', async () => {
    const errors = await errorsFor(['not-a-uuid']);
    expect(errors[0]?.constraints).toHaveProperty('isUuid');
  });
});
