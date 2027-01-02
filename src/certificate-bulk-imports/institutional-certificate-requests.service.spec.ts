import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { InstitutionalCertificateRequestsService } from './institutional-certificate-requests.service';

const completedAt = new Date('2008-07-07T00:00:00.000Z');

function requestRow(overrides: Record<string, unknown> = {}) {
  return {
    request_id: 'request-1',
    user_id: 'owner-1',
    class_id: 9,
    file_id: 'file-1',
    status: 'PENDING_REVIEW',
    revision: 0,
    completed_at: completedAt,
    ecclesiastical_year_id: null,
    decision_reason: null,
    reviewed_at: null,
    class: { asset_code: 'GM-02', name: 'Guía Mayor Avanzado' },
    ...overrides,
  };
}

describe('InstitutionalCertificateRequestsService', () => {
  const tx = {
    institutional_certificate_requests: { create: jest.fn() },
    certificate_bulk_import_files: { update: jest.fn() },
    institutional_certificate_request_events: { create: jest.fn() },
    users: { findUnique: jest.fn() },
    classes: { findUnique: jest.fn() },
    ecclesiastical_years: { findMany: jest.fn() },
    enrollments: { findMany: jest.fn() },
    investiture_authorization_people: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
  };

  const prisma = {
    classes: { findUnique: jest.fn() },
    certificate_bulk_import_files: { findFirst: jest.fn(), update: jest.fn() },
    institutional_certificate_requests: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
      updateMany: jest.fn(),
      groupBy: jest.fn(),
    },
    institutional_certificate_request_events: { create: jest.fn() },
    certificate_bulk_import_items: { update: jest.fn() },
    certificate_bulk_import_item_events: { create: jest.fn() },
    certificate_bulk_import_batches: { update: jest.fn() },
    ecclesiastical_years: { findMany: jest.fn() },
    users: { findUnique: jest.fn() },
    enrollments: {
      create: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
    },
    investiture_authorization_people: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
    $executeRaw: jest.fn(),
    $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };

  const application = { resolveBatchStatus: jest.fn() };
  const notifier = { afterDecision: jest.fn() };

  let service: InstitutionalCertificateRequestsService;

  // The fixtures treat 2026 as the open year.
  beforeEach(() => {
    jest.useFakeTimers({
      now: new Date('2026-12-15T18:00:00Z'),
      advanceTimers: true,
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.$transaction.mockImplementation(
      async (callback: (client: typeof tx) => unknown) => callback(tx),
    );
    service = new InstitutionalCertificateRequestsService(
      prisma as any,
      application as any,
      notifier as any,
    );
    prisma.classes.findUnique.mockResolvedValue({
      class_id: 9,
      asset_code: 'GM-02',
      name: 'Guía Mayor Avanzado',
      active: false,
      minimum_age: 16,
    });
    prisma.certificate_bulk_import_files.findFirst.mockResolvedValue({
      file_id: 'file-1',
      upload_status: 'CONFIRMED',
      object_key: 'sealed-key',
      batch: { user_id: 'owner-1', batch_id: 'batch-1' },
    });
    prisma.institutional_certificate_requests.findFirst.mockResolvedValue(null);
    prisma.ecclesiastical_years.findMany.mockResolvedValue([
      {
        year_id: 2008,
        start_date: new Date('2008-01-01T00:00:00.000Z'),
        end_date: new Date('2008-12-31T00:00:00.000Z'),
        active: false,
      },
    ]);
    prisma.users.findUnique.mockResolvedValue({
      birthday: new Date('1980-01-01T00:00:00.000Z'),
      users_roles: [{ roles: { role_name: 'super-admin' } }],
    });
    tx.users.findUnique.mockResolvedValue({
      birthday: new Date('1980-01-01T00:00:00.000Z'),
    });
    tx.classes.findUnique.mockResolvedValue({ minimum_age: 16 });
    tx.enrollments.findMany.mockResolvedValue([]);
    tx.investiture_authorization_people.findMany.mockResolvedValue([]);
    tx.investiture_authorization_people.updateMany.mockResolvedValue({
      count: 0,
    });
    prisma.enrollments.findMany.mockResolvedValue([]);
    prisma.investiture_authorization_people.findMany.mockResolvedValue([]);
    prisma.investiture_authorization_people.updateMany.mockResolvedValue({
      count: 1,
    });
    prisma.$executeRaw.mockResolvedValue(0);
    tx.ecclesiastical_years.findMany.mockResolvedValue([
      {
        year_id: 2008,
        start_date: new Date('2008-01-01T00:00:00.000Z'),
        end_date: new Date('2008-12-31T00:00:00.000Z'),
        active: false,
      },
    ]);
  });

  it('creates one institutional request and does not enroll the class', async () => {
    tx.institutional_certificate_requests.create.mockResolvedValue(
      requestRow({ ecclesiastical_year_id: 2008, batch_id: 'batch-1' }),
    );

    const view = await service.submit('owner-1', {
      class_id: 9,
      file_id: 'file-1',
      completed_at: '2008-07-07',
    });

    expect(view).toMatchObject({
      status: 'PENDING_REVIEW',
      asset_code: 'GM-02',
      enrollment_created: false,
      approval_blockers: [],
      batch_id: 'batch-1',
    });
    expect(tx.certificate_bulk_import_files.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { jurisdiction: 'INSTITUTIONAL' },
      }),
    );
    expect(prisma.enrollments.create).not.toHaveBeenCalled();
    expect(prisma.users.findUnique).not.toHaveBeenCalled();
    expect(tx.users.findUnique).toHaveBeenCalled();
    expect(tx.institutional_certificate_requests.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ ecclesiastical_year_id: 2008 }),
      }),
    );
  });

  it('rejects submit when only the transaction birthday is below the minimum', async () => {
    prisma.users.findUnique.mockResolvedValue({
      birthday: new Date('1990-01-01T00:00:00.000Z'),
    });
    tx.users.findUnique.mockResolvedValue({
      birthday: new Date('2000-01-01T00:00:00.000Z'),
    });

    await expect(
      service.submit('owner-1', {
        class_id: 9,
        file_id: 'file-1',
        completed_at: '2008-07-07',
      }),
    ).rejects.toMatchObject({
      code: 'CERTIFICATE_IMPORT_AGE_BELOW_MINIMUM',
    });
    expect(prisma.users.findUnique).not.toHaveBeenCalled();
    expect(tx.users.findUnique).toHaveBeenCalled();
    expect(tx.institutional_certificate_requests.create).not.toHaveBeenCalled();
    expect(prisma.enrollments.create).not.toHaveBeenCalled();
  });

  it('stores the ecclesiastical year read on the transaction client', async () => {
    prisma.ecclesiastical_years.findMany.mockResolvedValue([
      {
        year_id: 1999,
        start_date: new Date('1999-01-01T00:00:00.000Z'),
        end_date: new Date('1999-12-31T00:00:00.000Z'),
        active: false,
      },
    ]);
    tx.ecclesiastical_years.findMany.mockResolvedValue([
      {
        year_id: 2008,
        start_date: new Date('2008-01-01T00:00:00.000Z'),
        end_date: new Date('2008-12-31T00:00:00.000Z'),
        active: true,
      },
    ]);
    tx.institutional_certificate_requests.create.mockResolvedValue(
      requestRow({ ecclesiastical_year_id: 2008, batch_id: 'batch-1' }),
    );

    await service.submit('owner-1', {
      class_id: 9,
      file_id: 'file-1',
      completed_at: '2008-07-07',
    });

    expect(tx.institutional_certificate_requests.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ ecclesiastical_year_id: 2008 }),
      }),
    );
  });

  it('returns the winning request when a parallel submit hits the open unique index', async () => {
    prisma.institutional_certificate_requests.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(requestRow({ batch_id: 'batch-1' }));
    tx.institutional_certificate_requests.create.mockRejectedValue(
      Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
    );

    const view = await service.submit('owner-1', {
      class_id: 9,
      file_id: 'file-1',
      completed_at: '2008-07-07',
    });

    expect(view.request_id).toBe('request-1');
    expect(
      tx.institutional_certificate_request_events.create,
    ).not.toHaveBeenCalled();
    expect(prisma.enrollments.create).not.toHaveBeenCalled();
  });

  it('reuses an open request instead of creating a second one', async () => {
    prisma.institutional_certificate_requests.findFirst.mockResolvedValue(
      requestRow(),
    );

    const view = await service.submit('owner-1', {
      class_id: 9,
      file_id: 'file-1',
      completed_at: '2008-07-07',
    });

    expect(view.request_id).toBe('request-1');
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.enrollments.create).not.toHaveBeenCalled();
  });

  it('rejects an ordinary class and an unconfirmed file', async () => {
    prisma.classes.findUnique.mockResolvedValue({
      class_id: 1,
      asset_code: 'CQ-01',
      active: true,
    });

    await expect(
      service.submit('owner-1', {
        class_id: 1,
        file_id: 'file-1',
        completed_at: '2008-07-07',
      }),
    ).rejects.toThrow('CERTIFICATE_IMPORT_CLASS_NOT_INSTITUTIONAL');

    prisma.classes.findUnique.mockResolvedValue({
      class_id: 9,
      asset_code: 'GM-02',
      active: false,
    });
    prisma.certificate_bulk_import_files.findFirst.mockResolvedValue({
      file_id: 'file-1',
      upload_status: 'PENDING_UPLOAD',
      object_key: null,
      batch: { user_id: 'owner-1', batch_id: 'batch-1' },
    });

    await expect(
      service.submit('owner-1', {
        class_id: 9,
        file_id: 'file-1',
        completed_at: '2008-07-07',
      }),
    ).rejects.toThrow('CERTIFICATE_IMPORT_FILE_NOT_CONFIRMED');
  });

  it('denies Campo Local, generic admin and Union', async () => {
    for (const roleName of [
      'director-lf',
      'admin',
      'assistant-admin',
      'director-union',
      'assistant-union',
    ]) {
      prisma.users.findUnique.mockResolvedValue({
        users_roles: [{ roles: { role_name: roleName } }],
      });
      await expect(
        service.listForReview('reviewer-1', 1, 20),
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
    expect(
      prisma.institutional_certificate_requests.findMany,
    ).not.toHaveBeenCalled();
  });

  it('escapes LIKE wildcards in the reviewer q filter', async () => {
    prisma.users.findUnique.mockResolvedValue({
      users_roles: [{ roles: { role_name: 'super-admin' } }],
    });
    prisma.institutional_certificate_requests.findMany.mockResolvedValue([]);
    prisma.institutional_certificate_requests.count.mockResolvedValue(0);

    await service.listForReview('reviewer-1', 1, 20, { q: ' ana%_1 ' });

    const { where } =
      prisma.institutional_certificate_requests.findMany.mock.calls[0][0];
    const escaped = 'ana\\%\\_1';
    expect(where.user.OR).toEqual([
      { name: { contains: escaped, mode: 'insensitive' } },
      { paternal_last_name: { contains: escaped, mode: 'insensitive' } },
      { maternal_last_name: { contains: escaped, mode: 'insensitive' } },
    ]);
  });

  function approveOnPrisma() {
    prisma.$transaction.mockImplementation(
      async (callback: (client: typeof prisma) => unknown) => callback(prisma),
    );
  }

  it('approves without creating an enrollment and keeps a repeated approval quiet', async () => {
    approveOnPrisma();
    prisma.institutional_certificate_requests.findFirst
      .mockResolvedValueOnce(requestRow())
      .mockResolvedValueOnce(
        requestRow({
          status: 'APPROVED',
          ecclesiastical_year_id: 2008,
          revision: 1,
        }),
      );
    prisma.institutional_certificate_requests.updateMany.mockResolvedValue({
      count: 1,
    });

    const approved = await service.approve('super-1', 'request-1', {
      expected_revision: 0,
    });

    expect(approved).toMatchObject({
      status: 'APPROVED',
      enrollment_created: false,
    });
    expect(prisma.enrollments.create).not.toHaveBeenCalled();

    prisma.institutional_certificate_requests.findFirst.mockResolvedValue(
      requestRow({ status: 'APPROVED', revision: 1 }),
    );
    await service.approve('super-1', 'request-1', { expected_revision: 1 });
    expect(
      prisma.institutional_certificate_request_events.create,
    ).toHaveBeenCalledTimes(1);
  });

  it('blocks approval when the historical period is missing', async () => {
    approveOnPrisma();
    prisma.institutional_certificate_requests.findFirst.mockResolvedValue(
      requestRow(),
    );
    prisma.ecclesiastical_years.findMany.mockResolvedValue([]);

    await expect(
      service.approve('super-1', 'request-1', { expected_revision: 0 }),
    ).rejects.toMatchObject({
      code: 'CERTIFICATE_IMPORT_YEAR_NOT_FOUND',
    });
    expect(
      prisma.institutional_certificate_requests.updateMany,
    ).not.toHaveBeenCalled();
    expect(prisma.enrollments.create).not.toHaveBeenCalled();
  });

  it('does not approve when the birthday changes before the locked read', async () => {
    approveOnPrisma();
    let birthday = new Date('1990-01-01T00:00:00.000Z');
    prisma.users.findUnique.mockImplementation(async () => ({
      birthday,
      users_roles: [{ roles: { role_name: 'super-admin' } }],
    }));
    prisma.ecclesiastical_years.findMany.mockImplementation(async () => {
      birthday = new Date('2000-01-01T00:00:00.000Z');
      return [
        {
          year_id: 2008,
          start_date: new Date('2008-01-01T00:00:00.000Z'),
          end_date: new Date('2008-12-31T00:00:00.000Z'),
          active: false,
        },
      ];
    });
    prisma.institutional_certificate_requests.findFirst.mockResolvedValue(
      requestRow(),
    );

    await expect(
      service.approve('super-1', 'request-1', { expected_revision: 0 }),
    ).rejects.toMatchObject({
      code: 'CERTIFICATE_IMPORT_AGE_BELOW_MINIMUM',
    });
    expect(
      prisma.institutional_certificate_requests.updateMany,
    ).not.toHaveBeenCalled();
    expect(prisma.$transaction).toHaveBeenCalled();
  });

  it('stores the ecclesiastical year read inside the approval transaction', async () => {
    approveOnPrisma();
    let inside = false;
    prisma.$transaction.mockImplementation(async (callback) => {
      inside = true;
      try {
        return await callback(prisma);
      } finally {
        inside = false;
      }
    });
    prisma.ecclesiastical_years.findMany.mockImplementation(async () =>
      inside
        ? [
            {
              year_id: 2008,
              start_date: new Date('2008-01-01T00:00:00.000Z'),
              end_date: new Date('2008-12-31T00:00:00.000Z'),
              active: true,
            },
          ]
        : [
            {
              year_id: 1999,
              start_date: new Date('1999-01-01T00:00:00.000Z'),
              end_date: new Date('1999-12-31T00:00:00.000Z'),
              active: false,
            },
          ],
    );
    prisma.institutional_certificate_requests.findFirst
      .mockResolvedValueOnce(requestRow())
      .mockResolvedValueOnce(
        requestRow({
          status: 'APPROVED',
          ecclesiastical_year_id: 2008,
          revision: 1,
        }),
      );
    prisma.institutional_certificate_requests.updateMany.mockResolvedValue({
      count: 1,
    });

    const approved = await service.approve('super-1', 'request-1', {
      expected_revision: 0,
    });

    expect(approved.ecclesiastical_year_id).toBe(2008);
    expect(
      prisma.institutional_certificate_requests.updateMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ ecclesiastical_year_id: 2008 }),
      }),
    );
  });

  it('rejects a stale revision and a decision that contradicts a final one', async () => {
    approveOnPrisma();
    prisma.institutional_certificate_requests.findFirst.mockResolvedValue(
      requestRow({ revision: 2 }),
    );

    await expect(
      service.reject('super-1', 'request-1', {
        expected_revision: 1,
        reason: 'No coincide la persona',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    prisma.institutional_certificate_requests.findFirst.mockResolvedValue(
      requestRow({ status: 'APPROVED', revision: 1 }),
    );
    await expect(
      service.reject('super-1', 'request-1', {
        expected_revision: 1,
        reason: 'No coincide la persona',
      }),
    ).rejects.toThrow('CERTIFICATE_IMPORT_DECISION_IMMUTABLE');
    expect(
      prisma.institutional_certificate_requests.updateMany,
    ).not.toHaveBeenCalled();
  });

  it('C-1 rejects an institutional same-year approval while the request is pending', async () => {
    approveOnPrisma();
    prisma.ecclesiastical_years.findMany.mockResolvedValue([
      {
        year_id: 2008,
        start_date: new Date('2008-01-01T00:00:00.000Z'),
        end_date: new Date('2099-12-31T00:00:00.000Z'),
        active: true,
      },
    ]);
    prisma.institutional_certificate_requests.findFirst.mockResolvedValue(
      requestRow(),
    );
    prisma.enrollments.findMany.mockResolvedValue([
      {
        enrollment_id: 15,
        ecclesiastical_year_id: 2008,
        record_kind: 'OPERATIONAL',
      },
    ]);
    prisma.investiture_authorization_people.findMany.mockResolvedValue([
      {
        person_id: 'person-ana',
        enrollment_id: 15,
        request: { ecclesiastical_year_id: 2008 },
        enrollment: {
          ecclesiastical_year_id: 2008,
          record_kind: 'OPERATIONAL',
        },
      },
    ]);

    await expect(
      service.approve('super-1', 'request-1', { expected_revision: 0 }),
    ).rejects.toMatchObject({
      code: 'CERTIFICATE_IMPORT_AUTHORIZATION_PENDING',
    });
    expect(
      prisma.institutional_certificate_requests.updateMany,
    ).not.toHaveBeenCalled();
    expect(prisma.enrollments.create).not.toHaveBeenCalled();
  });

  it('C-1 retires the pending person when an earlier institutional certificate is approved', async () => {
    approveOnPrisma();
    prisma.ecclesiastical_years.findMany.mockImplementation(
      async (args: { where?: { year_id?: { in?: number[] } } }) =>
        args?.where?.year_id?.in
          ? [
              {
                year_id: 2008,
                start_date: new Date('2008-01-01T00:00:00.000Z'),
                end_date: new Date('2008-12-31T00:00:00.000Z'),
                active: false,
              },
              {
                year_id: 2026,
                start_date: new Date('2026-01-01T00:00:00.000Z'),
                end_date: new Date('2026-12-31T00:00:00.000Z'),
                active: true,
              },
            ]
          : [
              {
                year_id: 2008,
                start_date: new Date('2008-01-01T00:00:00.000Z'),
                end_date: new Date('2008-12-31T00:00:00.000Z'),
                active: false,
              },
            ],
    );
    prisma.institutional_certificate_requests.findFirst
      .mockResolvedValueOnce(requestRow())
      .mockResolvedValueOnce(
        requestRow({
          status: 'APPROVED',
          ecclesiastical_year_id: 2008,
          revision: 1,
        }),
      );
    prisma.institutional_certificate_requests.updateMany.mockResolvedValue({
      count: 1,
    });
    prisma.enrollments.findMany.mockResolvedValue([
      {
        enrollment_id: 15,
        ecclesiastical_year_id: 2026,
        record_kind: 'OPERATIONAL',
      },
    ]);
    prisma.investiture_authorization_people.findMany.mockResolvedValue([
      {
        person_id: 'person-ana',
        enrollment_id: 15,
        request: { ecclesiastical_year_id: 2026 },
        enrollment: {
          ecclesiastical_year_id: 2026,
          record_kind: 'OPERATIONAL',
        },
      },
    ]);

    const approved = await service.approve('super-1', 'request-1', {
      expected_revision: 0,
    });

    expect(approved.status).toBe('APPROVED');
    expect(prisma.enrollments.create).not.toHaveBeenCalled();
    expect(
      prisma.investiture_authorization_people.updateMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'REMOVED',
          resolution_code: 'HISTORICAL_CERTIFICATE_APPLIED',
          system_reason:
            'Investidura aplicada por certificado de un año anterior',
        }),
      }),
    );
  });

  describe('D7 self review', () => {
    it('403s approve and reject when the reviewer is the applicant', async () => {
      approveOnPrisma();
      prisma.institutional_certificate_requests.findFirst.mockResolvedValue(
        requestRow({ user_id: 'super-1' }),
      );

      await expect(
        service.approve('super-1', 'request-1', { expected_revision: 0 }),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.approve('super-1', 'request-1', { expected_revision: 0 }),
      ).rejects.toThrow('CERTIFICATE_IMPORT_INSTITUTIONAL_SELF_REVIEW');
      await expect(
        service.reject('super-1', 'request-1', {
          expected_revision: 0,
          reason: 'No coincide la persona',
        }),
      ).rejects.toThrow('CERTIFICATE_IMPORT_INSTITUTIONAL_SELF_REVIEW');
      expect(
        prisma.institutional_certificate_requests.updateMany,
      ).not.toHaveBeenCalled();
    });

    it('exposes can_decide=false with SELF_REVIEW / DECIDED', async () => {
      prisma.institutional_certificate_requests.findFirst.mockResolvedValue(
        requestRow({ user_id: 'super-1' }),
      );
      await expect(
        service.getForReview('super-1', 'request-1'),
      ).resolves.toMatchObject({
        can_decide: false,
        cannot_decide_reason: 'SELF_REVIEW',
      });

      prisma.institutional_certificate_requests.findFirst.mockResolvedValue(
        requestRow({ status: 'APPROVED' }),
      );
      await expect(
        service.getForReview('super-1', 'request-1'),
      ).resolves.toMatchObject({
        can_decide: false,
        cannot_decide_reason: 'DECIDED',
      });

      prisma.institutional_certificate_requests.findFirst.mockResolvedValue(
        requestRow(),
      );
      await expect(
        service.getForReview('super-1', 'request-1'),
      ).resolves.toMatchObject({
        can_decide: true,
        cannot_decide_reason: null,
      });
    });
  });

  describe('decision syncs the import row and the batch', () => {
    function linkedRow(overrides: Record<string, unknown> = {}) {
      return requestRow({
        batch_id: 'batch-1',
        item_id: 'item-1',
        ...overrides,
      });
    }

    function trackTransaction() {
      const state = { inside: false, calls: [] as string[] };
      const mark = (name: string) =>
        jest.fn(async (...args: unknown[]) => {
          state.calls.push(`${name}:${state.inside ? 'tx' : 'out'}`);
          void args;
          return name === 'item.update'
            ? { item_id: 'item-1', batch_id: 'batch-1' }
            : { count: 1 };
        });
      prisma.$transaction.mockImplementation(async (callback) => {
        state.inside = true;
        try {
          return await callback(prisma);
        } finally {
          state.inside = false;
        }
      });
      prisma.institutional_certificate_requests.updateMany.mockImplementation(
        mark('request.updateMany'),
      );
      prisma.certificate_bulk_import_items.update.mockImplementation(
        mark('item.update'),
      );
      prisma.certificate_bulk_import_item_events.create.mockImplementation(
        mark('item.event'),
      );
      prisma.certificate_bulk_import_batches.update.mockImplementation(
        mark('batch.update'),
      );
      application.resolveBatchStatus.mockImplementation(async () => {
        state.calls.push(`resolveBatchStatus:${state.inside ? 'tx' : 'out'}`);
        return 'APPROVED';
      });
      return state;
    }

    it('approving marks the row APPROVED, records ITEM_APPROVED and recomputes the batch in one transaction', async () => {
      const state = trackTransaction();
      prisma.institutional_certificate_requests.findFirst
        .mockResolvedValueOnce(linkedRow())
        .mockResolvedValueOnce(linkedRow({ status: 'APPROVED', revision: 1 }));

      await service.approve('super-1', 'request-1', {
        expected_revision: 0,
        comment: 'Todo en orden',
      });

      expect(prisma.certificate_bulk_import_items.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { item_id: 'item-1' },
          data: expect.objectContaining({
            status: 'APPROVED',
            reviewed_by_id: 'super-1',
            rejection_reason: null,
            reviewed_at: expect.any(Date),
          }),
        }),
      );
      const itemData =
        prisma.certificate_bulk_import_items.update.mock.calls[0][0].data;
      expect(itemData).not.toHaveProperty('applied_entity_type');
      expect(
        prisma.certificate_bulk_import_item_events.create,
      ).toHaveBeenCalledWith({
        data: expect.objectContaining({
          batch_id: 'batch-1',
          item_id: 'item-1',
          action: 'ITEM_APPROVED',
          comment: 'Todo en orden',
          performed_by_id: 'super-1',
          payload: { institutional_request_id: 'request-1' },
        }),
      });
      expect(application.resolveBatchStatus).toHaveBeenCalledWith(
        prisma,
        'batch-1',
      );
      expect(
        prisma.certificate_bulk_import_batches.update,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { batch_id: 'batch-1' },
          data: expect.objectContaining({ status: 'APPROVED' }),
        }),
      );
      expect(state.calls).toEqual([
        'request.updateMany:tx',
        'item.update:tx',
        'item.event:tx',
        'resolveBatchStatus:tx',
        'batch.update:tx',
      ]);
    });

    it('rejecting marks the row REJECTED with the reason and sets NEEDS_CORRECTION', async () => {
      trackTransaction();
      application.resolveBatchStatus.mockResolvedValue('NEEDS_CORRECTION');
      prisma.institutional_certificate_requests.findFirst
        .mockResolvedValueOnce(linkedRow())
        .mockResolvedValueOnce(linkedRow({ status: 'REJECTED', revision: 1 }));

      await service.reject('super-1', 'request-1', {
        expected_revision: 0,
        reason: ' No coincide la persona ',
      });

      expect(prisma.certificate_bulk_import_items.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'REJECTED',
            rejection_reason: 'No coincide la persona',
            reviewed_by_id: 'super-1',
          }),
        }),
      );
      expect(
        prisma.certificate_bulk_import_item_events.create,
      ).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'ITEM_REJECTED',
          comment: 'No coincide la persona',
          payload: { institutional_request_id: 'request-1' },
        }),
      });
      expect(
        prisma.certificate_bulk_import_batches.update,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'NEEDS_CORRECTION' }),
        }),
      );
    });

    it('notifies the member after approving a request that belongs to a batch, outside the transaction', async () => {
      const state = trackTransaction();
      notifier.afterDecision.mockImplementation(async () => {
        state.calls.push(`notify:${state.inside ? 'tx' : 'out'}`);
      });
      prisma.institutional_certificate_requests.findFirst
        .mockResolvedValueOnce(linkedRow())
        .mockResolvedValueOnce(linkedRow({ status: 'APPROVED', revision: 1 }));

      await service.approve('super-1', 'request-1', { expected_revision: 0 });

      expect(notifier.afterDecision).toHaveBeenCalledTimes(1);
      expect(notifier.afterDecision).toHaveBeenCalledWith(
        'batch-1',
        'approved',
      );
      expect(state.calls[state.calls.length - 1]).toBe('notify:out');
    });

    it('notifies the member with the class name and the reason after rejecting', async () => {
      trackTransaction();
      prisma.institutional_certificate_requests.findFirst
        .mockResolvedValueOnce(linkedRow())
        .mockResolvedValueOnce(linkedRow({ status: 'REJECTED', revision: 1 }));

      await service.reject('super-1', 'request-1', {
        expected_revision: 0,
        reason: ' No coincide la persona ',
      });

      expect(notifier.afterDecision).toHaveBeenCalledTimes(1);
      expect(notifier.afterDecision).toHaveBeenCalledWith(
        'batch-1',
        'rejected',
        { title: 'Guía Mayor Avanzado', reason: 'No coincide la persona' },
      );
    });

    it('does not notify when the request has no batch', async () => {
      trackTransaction();
      prisma.institutional_certificate_requests.findFirst
        .mockResolvedValueOnce(requestRow())
        .mockResolvedValueOnce(requestRow({ status: 'APPROVED', revision: 1 }))
        .mockResolvedValueOnce(requestRow())
        .mockResolvedValueOnce(requestRow({ status: 'REJECTED', revision: 1 }));

      await service.approve('super-1', 'request-1', { expected_revision: 0 });
      await service.reject('super-1', 'request-1', {
        expected_revision: 0,
        reason: 'No coincide la persona',
      });

      expect(notifier.afterDecision).not.toHaveBeenCalled();
    });

    it('does not notify again when the decision was already taken (idempotent replay)', async () => {
      trackTransaction();
      prisma.institutional_certificate_requests.findFirst.mockResolvedValue(
        linkedRow({ status: 'APPROVED', revision: 1 }),
      );

      await service.approve('super-1', 'request-1', { expected_revision: 0 });

      expect(notifier.afterDecision).not.toHaveBeenCalled();
    });

    it('does not touch import rows for a request created without a row', async () => {
      trackTransaction();
      prisma.institutional_certificate_requests.findFirst
        .mockResolvedValueOnce(requestRow())
        .mockResolvedValueOnce(requestRow({ status: 'REJECTED', revision: 1 }));

      await service.reject('super-1', 'request-1', {
        expected_revision: 0,
        reason: 'No coincide la persona',
      });

      expect(
        prisma.certificate_bulk_import_items.update,
      ).not.toHaveBeenCalled();
      expect(application.resolveBatchStatus).not.toHaveBeenCalled();
    });

    it('rolls back when the batch sync fails (error propagates out of the transaction)', async () => {
      trackTransaction();
      prisma.certificate_bulk_import_items.update.mockRejectedValue(
        new Error('db down'),
      );
      prisma.institutional_certificate_requests.findFirst.mockResolvedValue(
        linkedRow(),
      );

      await expect(
        service.reject('super-1', 'request-1', {
          expected_revision: 0,
          reason: 'No coincide la persona',
        }),
      ).rejects.toThrow('db down');
      expect(
        prisma.certificate_bulk_import_batches.update,
      ).not.toHaveBeenCalled();
    });
  });

  describe('review list and detail', () => {
    const richRow = (overrides: Record<string, unknown> = {}) =>
      requestRow({
        created_at: new Date('2026-12-01T10:00:00.000Z'),
        source: 'OCR',
        batch_id: 'batch-1',
        class: {
          asset_code: 'GM-02',
          name: 'Guía Mayor Avanzado',
          minimum_age: 18,
        },
        user: {
          name: 'Mateo',
          paternal_last_name: 'Herrera',
          maternal_last_name: null,
          birthday: new Date('1988-03-01T00:00:00.000Z'),
          local_field_id: 1,
          local_fields: { local_field_id: 1, name: 'Campo Norte' },
          club_role_assignments: [
            {
              club_sections: {
                club_type_id: 3,
                club_types: { name: 'Guías Mayores' },
                clubs: { club_id: 5, name: 'Club Orión' },
              },
            },
          ],
        },
        batch: {
          local_field_id: 9,
          local_field: { local_field_id: 9, name: 'X' },
        },
        year: {
          year_id: 2008,
          start_date: new Date('2008-01-01T00:00:00.000Z'),
          end_date: new Date('2008-12-31T00:00:00.000Z'),
        },
        reviewed_by: null,
        file: {
          file_id: 'file-1',
          file_name: 'cert.pdf',
          file_type: 'application/pdf',
          page_count: 2,
          uploaded_at: new Date('2026-10-01T10:00:00.000Z'),
        },
        item: { source_page: 1 },
        events: [
          {
            event_id: 'ev-1',
            action: 'REQUEST_SUBMITTED',
            comment: null,
            revision: 0,
            created_at: new Date('2026-12-01T10:00:00.000Z'),
            performed_by: {
              name: 'Mateo',
              paternal_last_name: 'Herrera',
              maternal_last_name: null,
            },
          },
        ],
        ...overrides,
      });

    it('adds applicant, club, field, year, ages, attempt and decision flags to each list row', async () => {
      prisma.institutional_certificate_requests.findMany.mockResolvedValue([
        richRow(),
      ]);
      prisma.institutional_certificate_requests.count.mockResolvedValue(1);
      prisma.institutional_certificate_requests.groupBy.mockResolvedValue([
        { status: 'PENDING_REVIEW', _count: { _all: 4 } },
        { status: 'REJECTED', _count: { _all: 1 } },
      ]);

      const result = await service.listForReview('super-1', 1, 20, {
        status: 'PENDING_REVIEW',
      });

      expect(result.counts).toEqual({
        PENDING_REVIEW: 4,
        APPROVED: 0,
        REJECTED: 1,
      });
      expect(result.items[0]).toMatchObject({
        submitted_at: new Date('2026-12-01T10:00:00.000Z'),
        source: 'OCR',
        applicant: {
          user_id: 'owner-1',
          name: 'Mateo Herrera',
          birthday: '1988-03-01',
        },
        club: {
          club_id: 5,
          name: 'Club Orión',
          club_type_id: 3,
          club_type_name: 'Guías Mayores',
        },
        local_field: { local_field_id: 1, name: 'Campo Norte' },
        year: { year_id: 2008, name: '2008', start_date: '2008-01-01' },
        minimum_age: 18,
        age_at_year_start: 19,
        attempt: 1,
        reviewed_by: null,
        can_decide: true,
        cannot_decide_reason: null,
      });
      expect(result.items[0]).not.toHaveProperty('guide_major');
      expect(result.items[0]).not.toHaveProperty('predecessor');
    });

    it('falls back to the batch field and a null club', async () => {
      prisma.institutional_certificate_requests.findMany.mockResolvedValue([
        richRow({
          user: {
            name: 'Ana',
            paternal_last_name: null,
            maternal_last_name: null,
            birthday: null,
            local_fields: null,
            club_role_assignments: [],
          },
        }),
      ]);
      prisma.institutional_certificate_requests.count.mockResolvedValue(1);

      const { items } = await service.listForReview('super-1');

      expect(items[0]).toMatchObject({
        club: null,
        local_field: { local_field_id: 9, name: 'X' },
        applicant: { birthday: null },
        age_at_year_start: null,
      });
    });

    it('sorts oldest first by default for PENDING_REVIEW and newest otherwise; sort overrides', async () => {
      prisma.institutional_certificate_requests.findMany.mockResolvedValue([]);
      prisma.institutional_certificate_requests.count.mockResolvedValue(0);
      const orderOf = (call: number) =>
        prisma.institutional_certificate_requests.findMany.mock.calls[call][0]
          .orderBy;

      await service.listForReview('super-1', 1, 20, {
        status: 'PENDING_REVIEW',
      });
      await service.listForReview('super-1', 1, 20, { status: 'APPROVED' });
      await service.listForReview('super-1', 1, 20);
      await service.listForReview('super-1', 1, 20, {
        status: 'PENDING_REVIEW',
        sort: 'newest',
      });
      await service.listForReview('super-1', 1, 20, {
        status: 'APPROVED',
        sort: 'oldest',
      });

      expect(orderOf(0)).toEqual({ created_at: 'asc' });
      expect(orderOf(1)).toEqual({ created_at: 'desc' });
      expect(orderOf(2)).toEqual({ created_at: 'desc' });
      expect(orderOf(3)).toEqual({ created_at: 'desc' });
      expect(orderOf(4)).toEqual({ created_at: 'asc' });
    });

    it('filters by local_field_id (applicant field, else batch) and keeps counts on the same filters minus status', async () => {
      prisma.institutional_certificate_requests.findMany.mockResolvedValue([]);
      prisma.institutional_certificate_requests.count.mockResolvedValue(0);
      prisma.institutional_certificate_requests.groupBy.mockResolvedValue([]);

      await service.listForReview('super-1', 1, 20, {
        status: 'REJECTED',
        classId: 9,
        localFieldId: 7,
        q: 'ana',
      });

      const { where } =
        prisma.institutional_certificate_requests.findMany.mock.calls[0][0];
      expect(where).toMatchObject({
        status: 'REJECTED',
        class_id: 9,
        active: true,
        AND: [
          {
            OR: [
              { user: { local_field_id: 7 } },
              { user: { local_field_id: null }, batch: { local_field_id: 7 } },
            ],
          },
        ],
      });
      const groupArgs =
        prisma.institutional_certificate_requests.groupBy.mock.calls[0][0];
      expect(groupArgs.by).toEqual(['status']);
      expect(groupArgs.where).not.toHaveProperty('status');
      expect(groupArgs.where).toMatchObject({ class_id: 9, active: true });
      expect(groupArgs.where.AND).toEqual(where.AND);
      expect(groupArgs.where.user).toEqual(where.user);
    });

    it('rejects an unknown status', async () => {
      await expect(
        service.listForReview('super-1', 1, 20, { status: 'NOPE' }),
      ).rejects.toThrow('CERTIFICATE_IMPORT_STATUS_INVALID');
    });

    it('builds the detail with file, source page, guide major, predecessor, attempt and events with names', async () => {
      prisma.institutional_certificate_requests.findFirst.mockImplementation(
        async (args: { where: { request_id?: string } }) =>
          args.where.request_id === 'request-0'
            ? {
                request_id: 'request-0',
                class: { name: 'Guía Mayor Avanzado' },
                completed_at: new Date('2008-07-07T00:00:00.000Z'),
                decision_reason: 'Foto ilegible',
                reviewed_at: new Date('2026-11-20T10:00:00.000Z'),
                reviewed_by: {
                  name: 'Rosa',
                  paternal_last_name: 'Díaz',
                  maternal_last_name: null,
                },
                file_id: 'file-0',
                file: {
                  file_name: 'old.pdf',
                  file_type: 'application/pdf',
                  uploaded_at: new Date('2026-09-01T08:00:00.000Z'),
                },
                batch_id: 'batch-0',
              }
            : richRow({
                request_id: 'request-1',
                predecessor_request_id: 'request-0',
                status: 'REJECTED',
                reviewed_by_id: 'super-2',
                reviewed_by: {
                  name: 'Rosa',
                  paternal_last_name: 'Díaz',
                  maternal_last_name: null,
                },
              }),
      );
      prisma.institutional_certificate_requests.findMany.mockResolvedValue([
        { request_id: 'request-0', predecessor_request_id: 'request--1' },
        { request_id: 'request--1', predecessor_request_id: null },
      ]);
      prisma.enrollments.findFirst.mockResolvedValue({
        investiture_date: new Date('2009-05-01T00:00:00.000Z'),
        ecclesiastical_year: null,
      });

      const detail = await service.getForReview('super-1', 'request-1');

      expect(detail).toMatchObject({
        attempt: 3,
        file: {
          file_id: 'file-1',
          file_name: 'cert.pdf',
          file_type: 'application/pdf',
          page_count: 2,
          uploaded_at: '2026-10-01T10:00:00.000Z',
        },
        source_page: 1,
        guide_major: { investiture_year: 2009 },
        predecessor: {
          request_id: 'request-0',
          completed_at: '2008-07-07',
          class_name: 'Guía Mayor Avanzado',
          decision_reason: 'Foto ilegible',
          reviewed_by_name: 'Rosa Díaz',
          file_id: 'file-0',
          file_name: 'old.pdf',
          file_type: 'application/pdf',
          uploaded_at: '2026-09-01T08:00:00.000Z',
          batch_id: 'batch-0',
        },
        reviewed_by: { user_id: 'super-2', name: 'Rosa Díaz' },
        events: [
          {
            event_id: 'ev-1',
            action: 'REQUEST_SUBMITTED',
            comment: null,
            revision: 0,
            performed_by_name: 'Mateo Herrera',
          },
        ],
      });
      expect(prisma.enrollments.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            user_id: 'owner-1',
            investiture_status: 'INVESTIDO',
            classes: { asset_code: 'GM-01' },
          }),
        }),
      );
    });

    it('returns a null guide major year and no predecessor when there is none', async () => {
      prisma.institutional_certificate_requests.findFirst.mockResolvedValue(
        richRow(),
      );
      prisma.enrollments.findFirst.mockResolvedValue(null);

      const detail = await service.getForReview('super-1', 'request-1');

      expect(detail).toMatchObject({
        guide_major: { investiture_year: null },
        predecessor: null,
        attempt: 1,
      });
    });

    it('resolves the year from the date when the request has no stored year', async () => {
      prisma.institutional_certificate_requests.findFirst.mockResolvedValue(
        richRow({ year: null }),
      );
      prisma.ecclesiastical_years.findMany.mockResolvedValue([
        {
          year_id: 2008,
          start_date: new Date('2007-09-01T00:00:00.000Z'),
          end_date: new Date('2008-08-31T00:00:00.000Z'),
          active: false,
        },
      ]);

      const detail = await service.getForReview('super-1', 'request-1');

      expect(detail.year).toEqual({
        year_id: 2008,
        name: '2007-2008',
        start_date: '2007-09-01',
      });
    });
  });
});
