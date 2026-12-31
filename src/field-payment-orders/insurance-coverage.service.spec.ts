import {
  InsuranceCoverageService,
  countStatuses,
} from './insurance-coverage.service';
import { photoStorageStub } from '../common/testing/member-photo-storage.testing';

// Fixed "today": 2026-11-17 (America/Mexico_City). Year 5: 2026-01-01 .. 2026-12-31.
const NOW = new Date('2026-11-17T18:00:00.000Z');
const YEAR = {
  year_id: 5,
  start_date: new Date('2026-01-01T00:00:00.000Z'),
  end_date: new Date('2026-12-31T00:00:00.000Z'),
};
const FUTURE = new Date('2026-12-01T00:00:00.000Z');
const PAST = new Date('2026-11-01T00:00:00.000Z');

beforeAll(() => {
  jest.useFakeTimers({ now: NOW });
});
afterAll(() => {
  jest.useRealTimers();
});

const person = (
  userId: string,
  name: string,
  role: string,
  image: string | null = null,
) => ({
  user_id: userId,
  club_section_id: 11,
  roles: { role_name: role },
  users: {
    name,
    paternal_last_name: 'Test',
    maternal_last_name: null,
    user_image: image,
    gender: userId === 'u-reas' ? 'F' : null,
  },
});

const coverage = (
  id: number,
  userId: string,
  opts: { slotId: number; purchasingSection: number; folio: string },
) => ({
  insurance_assignment_id: id,
  user_id: userId,
  valid_from: NOW,
  valid_until: YEAR.end_date,
  confirmed_at: NOW,
  coverage_slot: {
    insurance_coverage_slot_id: opts.slotId,
    current_section_id: opts.purchasingSection,
    purchasing_section_id: opts.purchasingSection,
    purchasing_section: {
      club_types: { name: `Tipo ${opts.purchasingSection}` },
      clubs: { name: `Club ${opts.purchasingSection}` },
    },
    purchase: {
      external_reference: opts.folio,
      reviewed_at: new Date('2026-03-01T12:00:00.000Z'),
      owner_club: { name: `Club ${opts.purchasingSection}` },
    },
  },
});

const liveLine = (userId: string, status: string, expires = FUTURE) => ({
  beneficiary_user_id: userId,
  order: {
    field_payment_order_id: `ord-${userId}`,
    folio_reference: `ORD-${userId}`,
    status,
    expires_at: expires,
    club_section_id: 11,
  },
});

describe('InsuranceCoverageService.getOverview', () => {
  let prisma: any;
  let service: InsuranceCoverageService;

  beforeEach(() => {
    prisma = {
      ecclesiastical_years: { findFirst: jest.fn().mockResolvedValue(YEAR) },
      club_sections: {
        findUnique: jest.fn().mockResolvedValue({
          club_type_id: 1,
          main_club_id: 5,
          clubs: { local_field_id: 7 },
        }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      club_role_assignments: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            person('u-cov', 'Cova', 'member', 'pic.jpg'),
            person('u-else', 'Elsa', 'member'),
            person('u-reas', 'Dora', 'director'),
            person('u-order', 'Oscar', 'member'),
            person('u-rev', 'Rita', 'member'),
            person('u-rej', 'Raul', 'member'),
            person('u-none', 'Nora', 'member'),
            person('u-stale', 'Sara', 'member'),
          ]),
      },
      enrollments: {
        findMany: jest.fn().mockResolvedValue([
          { user_id: 'u-cov', classes: { name: 'Amigo' } },
          { user_id: 'u-none', classes: { name: 'Compañero' } },
        ]),
      },
      insurance_cycle_configs: {
        findFirst: jest.fn().mockResolvedValue({
          insurance_cycle_config_id: 33,
          unit_cost: 150,
          purchase_deadline: new Date('2026-12-15T00:00:00.000Z'),
        }),
        findMany: jest
          .fn()
          .mockResolvedValue([{ insurance_cycle_config_id: 33 }]),
      },
      insurance_assignments: {
        findMany: jest.fn().mockImplementation(({ where }: any) => {
          if (where.coverage_slot?.current_section_id) {
            return Promise.resolve([]); // free coverages
          }
          if (where.status === 'RELEASED') {
            return Promise.resolve([
              {
                insurance_coverage_slot_id: 3,
                insurance_assignment_id: 20,
                user_subject: {
                  name: 'Antiguo',
                  paternal_last_name: 'Titular',
                  maternal_last_name: null,
                },
              },
            ]);
          }
          return Promise.resolve([
            coverage(10, 'u-cov', {
              slotId: 1,
              purchasingSection: 11,
              folio: 'F1',
            }),
            coverage(11, 'u-else', {
              slotId: 2,
              purchasingSection: 40,
              folio: 'F2',
            }),
            coverage(21, 'u-reas', {
              slotId: 3,
              purchasingSection: 11,
              folio: 'F3',
            }),
          ]);
        }),
      },
      insurance_slot_movements: {
        findMany: jest.fn().mockResolvedValue([
          {
            insurance_assignment_id: 21,
            insurance_coverage_slot_id: 3,
            created_at: new Date('2026-09-01T10:00:00.000Z'),
            performer: {
              name: 'Dir',
              paternal_last_name: 'Ector',
              maternal_last_name: null,
            },
          },
        ]),
      },
      field_payment_orders: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn(),
      },
      field_payment_order_lines: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            liveLine('u-order', 'ISSUED'),
            liveLine('u-rev', 'PROOF_SUBMITTED'),
            liveLine('u-rej', 'PROOF_REJECTED'),
            liveLine('u-stale', 'ISSUED', PAST),
          ]),
        updateMany: jest.fn(),
      },
    };
    service = new InsuranceCoverageService(prisma, photoStorageStub() as never);
  });

  describe('getPendingSummary', () => {
    const summaryOf = (overview: any) => ({
      purchase_deadline: overview.cycle?.purchase_deadline ?? null,
      uninsured: overview.counts.uninsured,
      free_coverages_count: overview.free_coverages_count,
    });

    it('gives the same figures as the overview, without the per-person reads', async () => {
      const expected = summaryOf(await service.getOverview(11));
      expect(expected.uninsured).toBe(2);
      prisma.enrollments.findMany.mockClear();
      prisma.insurance_slot_movements.findMany.mockClear();

      expect(await service.getPendingSummary(11, YEAR, NOW)).toEqual(expected);
      expect(prisma.enrollments.findMany).not.toHaveBeenCalled();
      expect(prisma.insurance_slot_movements.findMany).not.toHaveBeenCalled();
    });

    it('counts a free coverage like the overview does', async () => {
      const read =
        prisma.insurance_assignments.findMany.getMockImplementation();
      prisma.insurance_assignments.findMany.mockImplementation((args: any) =>
        args.where.coverage_slot?.current_section_id
          ? Promise.resolve([
              {
                insurance_assignment_id: 90,
                user_id: 'u-left',
                valid_until: YEAR.end_date,
                user_subject: { name: 'Fue' },
                coverage_slot: {
                  current_section_id: 11,
                  assignments: [{ insurance_assignment_id: 90 }],
                  purchase: { external_reference: 'F9' },
                },
              },
            ])
          : read(args),
      );

      const overview = await service.getOverview(11);
      expect(overview.free_coverages_count).toBe(1);
      expect(await service.getPendingSummary(11, YEAR, NOW)).toEqual(
        summaryOf(overview),
      );
    });

    it('has no deadline without an active cycle and is empty without a year', async () => {
      prisma.insurance_cycle_configs.findFirst.mockResolvedValue(null);
      expect(
        (await service.getPendingSummary(11, YEAR, NOW)).purchase_deadline,
      ).toBeNull();

      prisma.club_sections.findUnique.mockClear();
      expect(await service.getPendingSummary(11, null, NOW)).toEqual({
        purchase_deadline: null,
        uninsured: 0,
        free_coverages_count: 0,
      });
      expect(prisma.club_sections.findUnique).not.toHaveBeenCalled();
    });
  });

  it('carries the gender of each person for the gendered role name', async () => {
    const overview = await service.getOverview(11);

    expect(
      overview.people.find((row) => row.user_id === 'u-reas')?.gender,
    ).toBe('F');
  });

  it('returns year, cycle, counts and every member AND staff with their status, uninsured first', async () => {
    const overview = await service.getOverview(11);

    expect(overview.year).toEqual({
      ecclesiastical_year_id: 5,
      label: '2026',
      start_date: '2026-01-01',
      end_date: '2026-12-31',
    });
    expect(overview.cycle).toEqual({
      insurance_cycle_config_id: 33,
      unit_cost: '150.00',
      purchase_deadline: '2026-12-15',
      currency: 'MXN',
    });
    expect(overview.counts).toEqual({
      total: 8,
      covered: 3,
      in_process: 3,
      uninsured: 2,
    });
    expect(overview.free_coverages_count).toBe(0);

    expect(overview.people.map((p) => [p.user_id, p.status])).toEqual([
      ['u-none', 'uninsured'],
      ['u-stale', 'uninsured'], // ISSUED past expires_at no longer holds a place
      ['u-order', 'in_order'],
      ['u-rej', 'proof_rejected'],
      ['u-rev', 'in_review'],
      ['u-cov', 'covered'],
      ['u-reas', 'covered'],
      ['u-else', 'covered'],
    ]);
  });

  it('treats a PROOF_REJECTED order past expires_at as no live order, but keeps one within its window', async () => {
    const statusOf = async (expires: Date) => {
      prisma.field_payment_order_lines.findMany.mockResolvedValue([
        liveLine('u-rej', 'PROOF_REJECTED', expires),
      ]);
      const overview = await service.getOverview(11);
      return overview.people.find((p) => p.user_id === 'u-rej')?.status;
    };

    expect(await statusOf(PAST)).toBe('uninsured');
    expect(await statusOf(FUTURE)).toBe('proof_rejected');
  });

  it('only counts order lines that still hold the guard (a reassigned paid line does not)', async () => {
    await service.findLiveOrderLines(prisma, YEAR.year_id, ['u-back']);

    expect(prisma.field_payment_order_lines.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          purpose: 'INSURANCE',
          beneficiary_user_id: { in: ['u-back'] },
          active_guard: true,
        }),
      }),
    );
  });

  it('releaseExpiredOrders also expires lapsed PROOF_REJECTED orders and frees their guard', async () => {
    prisma.field_payment_orders.findMany.mockResolvedValue([
      { field_payment_order_id: 'o-rej' },
    ]);

    await service.releaseExpiredOrders(prisma, ['u-rej']);

    expect(prisma.field_payment_orders.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ['ISSUED', 'PROOF_REJECTED'] },
          expires_at: { lt: expect.any(Date) },
        }),
      }),
    );
    expect(prisma.field_payment_orders.updateMany).toHaveBeenCalledWith({
      where: {
        field_payment_order_id: { in: ['o-rej'] },
        status: { in: ['ISSUED', 'PROOF_REJECTED'] },
        expires_at: { lt: expect.any(Date) },
      },
      data: { status: 'EXPIRED', expired_at: expect.any(Date) },
    });
    expect(prisma.field_payment_order_lines.updateMany).toHaveBeenCalledWith({
      where: { field_payment_order_id: { in: ['o-rej'] } },
      data: { active_guard: false },
    });
  });

  it('describes who/where for each covered person and the active order for in-process ones', async () => {
    const { people } = await service.getOverview(11);
    const byId = Object.fromEntries(people.map((p) => [p.user_id, p]));

    expect(byId['u-cov']).toMatchObject({
      name: 'Cova Test',
      picture: 'signed:pic.jpg',
      role_label: 'Amigo',
      is_staff: false,
      active_order: null,
      coverage: {
        source: 'paid_here',
        paid_in_section_name: 'Tipo 11',
        paid_in_club_name: 'Club 11',
        order_folio: 'F1',
        approved_at: '2026-03-01T12:00:00.000Z',
        valid_until: '2026-12-31',
        reassigned_from_name: null,
        reassigned_by_name: null,
        reassigned_at: null,
      },
    });
    expect(byId['u-else'].coverage).toMatchObject({
      source: 'paid_elsewhere',
      paid_in_section_name: 'Tipo 40',
      paid_in_club_name: 'Club 40',
      order_folio: 'F2',
    });
    expect(byId['u-reas']).toMatchObject({
      is_staff: true,
      role_label: 'director',
      coverage: {
        source: 'reassigned',
        reassigned_from_name: 'Antiguo Titular',
        reassigned_by_name: 'Dir Ector',
        reassigned_at: '2026-09-01T10:00:00.000Z',
      },
    });
    expect(byId['u-order']).toMatchObject({
      coverage: null,
      active_order: {
        order_id: 'ord-u-order',
        folio: 'ORD-u-order',
        status: 'ISSUED',
        expires_at: FUTURE.toISOString(),
      },
    });
    expect(byId['u-none']).toMatchObject({
      role_label: 'Compañero',
      coverage: null,
      active_order: null,
    });
  });

  it('computes "covered" from insurance_assignments (ACTIVE, valid today, same ecclesiastical year, any club type)', async () => {
    await service.getOverview(11);
    const call = prisma.insurance_assignments.findMany.mock.calls.find(
      ([arg]: any) =>
        !arg.where.coverage_slot?.current_section_id &&
        arg.where.status === 'ACTIVE',
    );
    expect(call[0].where).toMatchObject({
      status: 'ACTIVE',
      valid_until: { gte: new Date('2026-11-17T00:00:00.000Z') },
      coverage_slot: {
        purchase: { cycle_config: { ecclesiastical_year_id: 5 } },
      },
    });
    expect(prisma.insurance_cycle_configs.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          local_field_id: 7,
          club_type_id: 1,
          ecclesiastical_year_id: 5,
          active: true,
        }),
      }),
    );
  });

  it('cycle is null when the LF has no active cycle for this year and club type', async () => {
    prisma.insurance_cycle_configs.findFirst.mockResolvedValue(null);
    const overview = await service.getOverview(11);
    expect(overview.cycle).toBeNull();
    expect(overview.counts.total).toBe(8);
  });

  it('returns an empty overview when no ecclesiastical year contains today', async () => {
    prisma.ecclesiastical_years.findFirst.mockResolvedValue(null);
    const overview = await service.getOverview(11);
    expect(overview).toEqual({
      year: null,
      cycle: null,
      counts: { total: 0, covered: 0, in_process: 0, uninsured: 0 },
      free_coverages_count: 0,
      people: [],
    });
  });

  it('shows a person with both a staff and a member row once, as staff', async () => {
    prisma.club_role_assignments.findMany.mockResolvedValue([
      person('u-1', 'Uno', 'member'),
      person('u-1', 'Uno', 'treasurer'),
    ]);
    prisma.insurance_assignments.findMany.mockResolvedValue([]);
    prisma.field_payment_order_lines.findMany.mockResolvedValue([]);
    const { people } = await service.getOverview(11);
    expect(people).toHaveLength(1);
    expect(people[0]).toMatchObject({
      is_staff: true,
      role_label: 'treasurer',
    });
  });
});

describe('InsuranceCoverageService.getFreeCoverages', () => {
  let prisma: any;
  let service: InsuranceCoverageService;

  const slotAssignments = (ids: number[]) =>
    ids.map((id) => ({ insurance_assignment_id: id }));

  beforeEach(() => {
    prisma = {
      ecclesiastical_years: { findFirst: jest.fn().mockResolvedValue(YEAR) },
      club_sections: {
        findUnique: jest.fn().mockResolvedValue({ main_club_id: 5 }),
      },
      insurance_assignments: {
        findMany: jest.fn().mockResolvedValue([
          {
            insurance_assignment_id: 31,
            user_id: 'left',
            valid_until: YEAR.end_date,
            user_subject: {
              name: 'Lola',
              paternal_last_name: 'Salió',
              maternal_last_name: null,
            },
            coverage_slot: {
              assignments: slotAssignments([30, 31]),
              purchase: { external_reference: 'ORD-P' },
            },
          },
          {
            insurance_assignment_id: 32,
            user_id: 'stays',
            valid_until: YEAR.end_date,
            user_subject: {
              name: 'Sam',
              paternal_last_name: 'Queda',
              maternal_last_name: null,
            },
            coverage_slot: {
              assignments: slotAssignments([32]),
              purchase: { external_reference: 'ORD-Q' },
            },
          },
        ]),
      },
      club_role_assignments: {
        findMany: jest.fn().mockImplementation(({ where }: any) =>
          where.active === true
            ? Promise.resolve([{ user_id: 'stays' }]) // still active in the club
            : Promise.resolve([
                {
                  user_id: 'left',
                  end_date: new Date('2026-10-01T00:00:00.000Z'),
                  modified_at: new Date('2026-10-02T00:00:00.000Z'),
                },
              ]),
        ),
      },
      field_payment_order_lines: {
        findMany: jest.fn().mockResolvedValue([
          {
            insurance_assignment_id: 30,
            order: {
              field_payment_order_id: 'ord-1',
              folio_reference: 'ORD20260030',
            },
          },
        ]),
      },
    };
    service = new InsuranceCoverageService(prisma, photoStorageStub() as never);
  });

  it('lists only coverages whose holder is no longer active in the club', async () => {
    const free = await service.getFreeCoverages(11);

    expect(free).toEqual([
      {
        insurance_assignment_id: 31,
        holder: { user_id: 'left', name: 'Lola Salió' },
        valid_until: '2026-12-31',
        order_id: 'ord-1',
        order_folio: 'ORD20260030',
        left_at: '2026-10-01T00:00:00.000Z',
      },
    ]);
    const where = prisma.insurance_assignments.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({
      subject_type: 'MEMBER',
      status: 'ACTIVE',
      valid_until: { gte: new Date('2026-11-17T00:00:00.000Z') },
      coverage_slot: {
        current_section_id: 11,
        purchase: { cycle_config: { ecclesiastical_year_id: 5 } },
      },
    });
  });

  it('falls back to the purchase reference when no order line is linked', async () => {
    prisma.field_payment_order_lines.findMany.mockResolvedValue([]);
    const [item] = await service.getFreeCoverages(11);
    expect(item.order_id).toBeNull();
    expect(item.order_folio).toBe('ORD-P');
  });

  it('is empty without current year, club, or candidates', async () => {
    prisma.ecclesiastical_years.findFirst.mockResolvedValue(null);
    expect(await service.getFreeCoverages(11)).toEqual([]);
    prisma.ecclesiastical_years.findFirst.mockResolvedValue(YEAR);
    prisma.club_sections.findUnique.mockResolvedValue({ main_club_id: null });
    expect(await service.getFreeCoverages(11)).toEqual([]);
    prisma.club_sections.findUnique.mockResolvedValue({ main_club_id: 5 });
    prisma.insurance_assignments.findMany.mockResolvedValue([]);
    expect(await service.getFreeCoverages(11)).toEqual([]);
  });
});

describe('InsuranceCoverageService bridge helpers', () => {
  it('deactivateBridge targets the holder and the order folio', async () => {
    const tx: any = { member_insurances: { updateMany: jest.fn() } };
    const service = new InsuranceCoverageService(
      {} as any,
      photoStorageStub() as never,
    );
    await service.deactivateBridge(tx, {
      userId: 'u1',
      folioReference: 'ORD1',
      actorId: 'a1',
    });
    expect(tx.member_insurances.updateMany).toHaveBeenCalledWith({
      where: {
        user_id: 'u1',
        insurance_type: 'GENERAL_ACTIVITIES',
        active: true,
        policy_number: 'ORD1',
      },
      data: { active: false, modified_by_id: 'a1' },
    });
  });
});

describe('InsuranceCoverageService.classifySections (shared classifier)', () => {
  let prisma: any;
  let service: InsuranceCoverageService;

  const row = (
    userId: string,
    name: string,
    role: string,
    sectionId: number,
  ) => ({ ...person(userId, name, role), club_section_id: sectionId });

  beforeEach(() => {
    prisma = {
      club_role_assignments: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            row('u-cov', 'Cova', 'member', 11),
            row('u-none', 'Nora', 'member', 11),
            row('u-rev', 'Rita', 'member', 12),
            row('u-order', 'Oscar', 'director', 12),
            row('u-cov', 'Cova', 'member', 12),
          ]),
      },
      enrollments: { findMany: jest.fn().mockResolvedValue([]) },
      insurance_cycle_configs: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ insurance_cycle_config_id: 33 }]),
      },
      insurance_assignments: {
        findMany: jest.fn().mockResolvedValue([
          {
            ...coverage(10, 'u-cov', {
              slotId: 1,
              purchasingSection: 11,
              folio: 'F1',
            }),
            coverage_slot: {
              ...coverage(10, 'u-cov', {
                slotId: 1,
                purchasingSection: 11,
                folio: 'F1',
              }).coverage_slot,
              purchase: {
                external_reference: 'F1',
                reviewed_at: new Date('2026-03-01T12:00:00.000Z'),
                classification: 'EXTRAORDINARY',
                owner_club: { name: 'Club 11' },
              },
            },
          },
        ]),
      },
      insurance_slot_movements: { findMany: jest.fn().mockResolvedValue([]) },
      field_payment_orders: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn(),
      },
      field_payment_order_lines: {
        findMany: jest.fn().mockResolvedValue([
          {
            beneficiary_user_id: 'u-rev',
            order: {
              field_payment_order_id: 'ord-rev',
              folio_reference: 'ORD-REV',
              status: 'PROOF_SUBMITTED',
              expires_at: FUTURE,
              proof_submitted_at: new Date('2026-11-10T09:00:00.000Z'),
              club_section_id: 12,
            },
          },
          {
            beneficiary_user_id: 'u-order',
            order: {
              field_payment_order_id: 'ord-o',
              folio_reference: 'ORD-O',
              status: 'ISSUED',
              expires_at: FUTURE,
              proof_submitted_at: null,
              club_section_id: 12,
            },
          },
        ]),
      },
    };
    service = new InsuranceCoverageService(prisma, photoStorageStub() as never);
  });

  it('classifies many sections with one query per table, regardless of section count', async () => {
    const result = await service.classifySections(prisma, [11, 12], YEAR, {
      now: NOW,
      detailed: true,
    });

    expect(prisma.club_role_assignments.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.insurance_assignments.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.field_payment_order_lines.findMany).toHaveBeenCalledTimes(1);
    expect(
      prisma.club_role_assignments.findMany.mock.calls[0][0].where
        .club_section_id,
    ).toEqual({ in: [11, 12] });

    expect(result.get(11)?.map((p) => [p.user_id, p.status])).toEqual([
      ['u-none', 'uninsured'],
      ['u-cov', 'covered'],
    ]);
    expect(result.get(12)?.map((p) => [p.user_id, p.status])).toEqual([
      ['u-order', 'in_order'],
      ['u-rev', 'in_review'],
      ['u-cov', 'covered'],
    ]);
  });

  it('exposes the purchase classification and the proof timestamp (additive fields)', async () => {
    const result = await service.classifySections(prisma, [11, 12], YEAR, {
      now: NOW,
      detailed: true,
    });
    const cov = result.get(11)?.find((p) => p.user_id === 'u-cov');
    expect(cov?.coverage).toMatchObject({
      source: 'paid_here',
      classification: 'EXTRAORDINARY',
    });
    // same holder seen from the other section is "paid elsewhere"
    expect(
      result.get(12)?.find((p) => p.user_id === 'u-cov')?.coverage?.source,
    ).toBe('paid_elsewhere');
    expect(
      result.get(12)?.find((p) => p.user_id === 'u-rev')?.active_order,
    ).toMatchObject({
      status: 'PROOF_SUBMITTED',
      proof_submitted_at: '2026-11-10T09:00:00.000Z',
    });
    expect(
      result.get(12)?.find((p) => p.user_id === 'u-order')?.active_order,
    ).toMatchObject({ proof_submitted_at: null });
  });

  it('maps a legacy (unclassified) purchase to classification null', async () => {
    prisma.insurance_assignments.findMany.mockResolvedValue([
      coverage(10, 'u-cov', { slotId: 1, purchasingSection: 11, folio: 'F1' }),
    ]);
    const result = await service.classifySections(prisma, [11], YEAR, {
      now: NOW,
      detailed: true,
    });
    expect(
      result.get(11)?.find((p) => p.user_id === 'u-cov')?.coverage
        ?.classification,
    ).toBeNull();
  });

  it('gives the same status with detailed true or false (counts path = overview path)', async () => {
    const detailed = await service.classifySections(prisma, [11, 12], YEAR, {
      now: NOW,
      detailed: true,
    });
    const light = await service.classifySections(prisma, [11, 12], YEAR, {
      now: NOW,
      detailed: false,
    });
    for (const sectionId of [11, 12]) {
      expect(light.get(sectionId)?.map((p) => [p.user_id, p.status])).toEqual(
        detailed.get(sectionId)?.map((p) => [p.user_id, p.status]),
      );
    }
    expect(light.get(11)?.every((p) => p.coverage === null)).toBe(true);
  });

  it('countStatuses sums per status', () => {
    expect(
      countStatuses([
        { status: 'covered' },
        { status: 'covered' },
        { status: 'in_review' },
        { status: 'uninsured' },
      ]),
    ).toEqual({
      total: 4,
      covered: 2,
      uninsured: 1,
      in_order: 0,
      in_review: 1,
      proof_rejected: 0,
    });
  });
});

describe('InsuranceCoverageService.getFreeCoveragesForSections', () => {
  const sectionClubs = new Map([
    [11, 5],
    [12, 6],
  ]);
  const assignment = (id: number, userId: string, section: number) => ({
    insurance_assignment_id: id,
    user_id: userId,
    valid_until: YEAR.end_date,
    user_subject: {
      name: userId,
      paternal_last_name: 'X',
      maternal_last_name: null,
    },
    coverage_slot: {
      current_section_id: section,
      assignments: [{ insurance_assignment_id: id }],
      purchase: { external_reference: `ORD-${id}` },
    },
  });

  it('is free per club of the section: still active in THAT club does not count', async () => {
    const prisma: any = {
      insurance_assignments: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            assignment(1, 'left-11', 11),
            assignment(2, 'stays-11', 11),
            assignment(3, 'left-12', 12),
          ]),
      },
      club_role_assignments: {
        findMany: jest.fn().mockResolvedValue([
          { user_id: 'stays-11', club_sections: { main_club_id: 5 } },
          // active in club 5, but the slot sits in club 6: still free there
          { user_id: 'left-12', club_sections: { main_club_id: 5 } },
        ]),
      },
    };
    const service = new InsuranceCoverageService(
      prisma,
      photoStorageStub() as never,
    );
    const free = await service.getFreeCoveragesForSections(
      prisma,
      YEAR,
      sectionClubs,
      { detailed: false },
    );
    expect(
      free.map((f) => [f.insurance_assignment_id, f.club_section_id]),
    ).toEqual([
      [1, 11],
      [3, 12],
    ]);
    expect(prisma.insurance_assignments.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.club_role_assignments.findMany).toHaveBeenCalledTimes(1);
  });

  it('detailed adds the order folio and the departure date', async () => {
    const prisma: any = {
      insurance_assignments: {
        findMany: jest.fn().mockResolvedValue([assignment(1, 'left', 11)]),
      },
      club_role_assignments: {
        findMany: jest.fn().mockImplementation(({ where }: any) =>
          where.active === true
            ? Promise.resolve([])
            : Promise.resolve([
                {
                  user_id: 'left',
                  end_date: new Date('2026-10-01T00:00:00.000Z'),
                  modified_at: new Date('2026-10-02T00:00:00.000Z'),
                  club_sections: { main_club_id: 5 },
                },
              ]),
        ),
      },
      field_payment_order_lines: {
        findMany: jest.fn().mockResolvedValue([
          {
            insurance_assignment_id: 1,
            order: { field_payment_order_id: 'o1', folio_reference: 'ORD9' },
          },
        ]),
      },
    };
    const service = new InsuranceCoverageService(
      prisma,
      photoStorageStub() as never,
    );
    const [item] = await service.getFreeCoveragesForSections(
      prisma,
      YEAR,
      sectionClubs,
      { detailed: true },
    );
    expect(item).toMatchObject({
      club_section_id: 11,
      order_id: 'o1',
      order_folio: 'ORD9',
      left_at: '2026-10-01T00:00:00.000Z',
    });
  });
});
