import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ListCertificateImportsQueryDto } from './list-certificate-imports-query.dto';

const parse = (plain: Record<string, unknown>) => {
  const dto = plainToInstance(ListCertificateImportsQueryDto, plain);
  return { dto, errors: validateSync(dto) };
};

describe('ListCertificateImportsQueryDto', () => {
  it('defaults to the decide tab, page 1, limit 20', () => {
    const { dto, errors } = parse({});
    expect(errors).toHaveLength(0);
    expect(dto).toMatchObject({ tab: 'decide', page: 1, limit: 20 });
  });

  it('accepts the three tabs and rejects anything else', () => {
    for (const tab of ['decide', 'member', 'done']) {
      expect(parse({ tab }).errors).toHaveLength(0);
    }
    expect(parse({ tab: 'pending' }).errors).not.toHaveLength(0);
  });

  it('trims search and caps it at 100 characters', () => {
    expect(parse({ search: '  mateo  ' }).dto.search).toBe('mateo');
    expect(parse({ search: 'a'.repeat(101) }).errors).not.toHaveLength(0);
  });

  it('coerces numeric filters and caps the limit', () => {
    const { dto, errors } = parse({
      local_field_id: '3',
      club_type_id: '2',
      page: '2',
      limit: '100',
    });
    expect(errors).toHaveLength(0);
    expect(dto).toMatchObject({
      local_field_id: 3,
      club_type_id: 2,
      page: 2,
      limit: 100,
    });
    expect(parse({ limit: '101' }).errors).not.toHaveLength(0);
    expect(parse({ club_type_id: 'x' }).errors).not.toHaveLength(0);
  });
});
