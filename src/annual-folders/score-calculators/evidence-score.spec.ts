import { Test } from '@nestjs/testing';
import { PrismaService } from '../../prisma/prisma.service';
import { EvidenceScoreService } from './evidence-score';

describe('EvidenceScoreService.calc', () => {
  let svc: EvidenceScoreService;
  let prisma: { $queryRaw: jest.Mock };

  beforeEach(async () => {
    prisma = { $queryRaw: jest.fn() };
    const moduleRef = await Test.createTestingModule({
      providers: [
        EvidenceScoreService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    svc = moduleRef.get(EvidenceScoreService);
  });

  it('returns 0 when no evaluated records (default for 0/0)', async () => {
    prisma.$queryRaw.mockResolvedValueOnce([{ validated: 0n, rejected: 0n }]);
    const result = await svc.calc(42, 5);
    expect(result).toBe(0);
  });

  it('returns 100 when all validated', async () => {
    prisma.$queryRaw.mockResolvedValueOnce([{ validated: 22n, rejected: 0n }]);
    const result = await svc.calc(42, 5);
    expect(result).toBe(100);
  });

  it('returns 0 when all rejected', async () => {
    prisma.$queryRaw.mockResolvedValueOnce([{ validated: 0n, rejected: 5n }]);
    const result = await svc.calc(42, 5);
    expect(result).toBe(0);
  });

  it('returns 88 for 22 validated / 3 rejected', async () => {
    prisma.$queryRaw.mockResolvedValueOnce([{ validated: 22n, rejected: 3n }]);
    const result = await svc.calc(42, 5);
    expect(result).toBe(88);
  });

  it('rounds to 2 decimals', async () => {
    prisma.$queryRaw.mockResolvedValueOnce([{ validated: 1n, rejected: 2n }]);
    const result = await svc.calc(42, 5);
    expect(result).toBe(33.33);
  });

  it('handles missing rows array safely (defensive)', async () => {
    prisma.$queryRaw.mockResolvedValueOnce([]);
    const result = await svc.calc(42, 5);
    expect(result).toBe(0);
  });

  it('reads the section evaluations of the club annual folders of the year', async () => {
    prisma.$queryRaw.mockResolvedValueOnce([{ validated: 1n, rejected: 0n }]);
    await svc.calc(42, 5);
    const [strings, ...values] = prisma.$queryRaw.mock.calls[0] as [
      TemplateStringsArray,
      ...unknown[],
    ];
    const sql = strings.join('?');
    expect(sql).toContain('FROM annual_folder_section_evaluations e');
    expect(sql).toContain('ce.ecclesiastical_year_id');
    expect(sql).not.toContain('folders_section_records');
    expect(values).toEqual([42, 5]);
  });
});

describe('EvidenceScoreService: PREAPPROVED_LF counts as validated', () => {
  it('the validated filter includes PREAPPROVED_LF and CLOSED_YEAR rows the field validated, and pending leaves PREAPPROVED_LF out', async () => {
    const prisma = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ validated: 1n, rejected: 0n, pending: 0n }]),
    };
    const svc = new EvidenceScoreService(prisma as unknown as PrismaService);
    await svc.counts(42, 5);
    const [strings] = prisma.$queryRaw.mock.calls[0] as [TemplateStringsArray];
    const sql = strings.join('?').replace(/\s+/g, ' ');

    const validated = sql.slice(0, sql.indexOf('AS validated'));
    expect(validated).toContain(
      "'VALIDATED'::annual_folder_section_status_enum",
    );
    expect(validated).toContain(
      "'PREAPPROVED_LF'::annual_folder_section_status_enum",
    );
    expect(validated).toMatch(/CLOSED_YEAR.*lf_approved_at IS NOT NULL/);

    const pending = sql.slice(
      sql.indexOf('AS rejected'),
      sql.indexOf('AS pending'),
    );
    expect(pending).not.toContain('PREAPPROVED_LF');
  });
});

describe('EvidenceScoreService.counts', () => {
  it('returns validated, rejected and pending as numbers', async () => {
    const prisma = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ validated: 4n, rejected: 1n, pending: 7n }]),
    };
    const svc = new EvidenceScoreService(prisma as unknown as PrismaService);
    await expect(svc.counts(42, 5)).resolves.toEqual({
      validated: 4,
      rejected: 1,
      pending: 7,
    });
  });

  it('returns zeros when the query returns no row', async () => {
    const prisma = { $queryRaw: jest.fn().mockResolvedValueOnce([]) };
    const svc = new EvidenceScoreService(prisma as unknown as PrismaService);
    await expect(svc.counts(42, 5)).resolves.toEqual({
      validated: 0,
      rejected: 0,
      pending: 0,
    });
  });
});
