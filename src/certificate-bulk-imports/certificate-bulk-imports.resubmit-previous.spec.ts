import { CertificateBulkImportsService } from './certificate-bulk-imports.service';
import { CertificateBulkImportItemType } from './certificate-bulk-imports.types';

describe('CertificateBulkImportsService resubmit previous values', () => {
  const tx = {
    certificate_bulk_import_batches: {
      create: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      update: jest.fn(),
    },
    certificate_bulk_import_files: {
      count: jest.fn(),
    },
    certificate_bulk_import_items: {
      create: jest.fn(),
      createMany: jest.fn(),
      count: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    honors: {
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
    },
    classes: { findUnique: jest.fn() },
    users: { findUnique: jest.fn() },
    ecclesiastical_years: { findMany: jest.fn() },
    enrollments: { findMany: jest.fn() },
    investiture_authorization_people: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
    certificate_bulk_import_item_events: {
      create: jest.fn(),
      deleteMany: jest.fn(),
    },
  };

  const prisma = {
    users: { findUnique: jest.fn() },
    certificate_bulk_import_batches: tx.certificate_bulk_import_batches,
    certificate_bulk_import_items: tx.certificate_bulk_import_items,
    certificate_bulk_import_item_events: tx.certificate_bulk_import_item_events,
    $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };

  const ocrProvider = {
    extract: jest.fn(),
  };

  const instructors = {
    assertEligible: jest.fn(),
    photoUrlsFor: jest.fn(),
  };

  let service: CertificateBulkImportsService;

  beforeEach(() => {
    jest.clearAllMocks();
    instructors.assertEligible.mockResolvedValue(undefined);
    instructors.photoUrlsFor.mockResolvedValue(new Map());
    service = new CertificateBulkImportsService(
      prisma as any,
      ocrProvider,
      null,
      instructors as never,
    );
    prisma.users.findUnique.mockResolvedValue({ local_field_id: 7 });
    tx.certificate_bulk_import_items.count.mockResolvedValue(1);
    tx.certificate_bulk_import_files.count.mockResolvedValue(1);
    tx.honors.findUnique.mockResolvedValue({ active: true });
    tx.classes.findUnique.mockResolvedValue({
      active: true,
      asset_code: 'CQ-01',
      minimum_age: 10,
    });
    tx.users.findUnique.mockResolvedValue({
      birthday: new Date('2000-01-01T00:00:00.000Z'),
    });
    tx.ecclesiastical_years.findMany.mockResolvedValue([
      {
        year_id: 2026,
        start_date: new Date('2026-01-01T00:00:00.000Z'),
        end_date: new Date('2026-12-31T00:00:00.000Z'),
        active: true,
      },
    ]);
    tx.certificate_bulk_import_items.findMany.mockResolvedValue([]);
    tx.enrollments.findMany.mockResolvedValue([]);
    tx.investiture_authorization_people.findMany.mockResolvedValue([]);
    tx.investiture_authorization_people.updateMany.mockResolvedValue({
      count: 0,
    });
  });

  const rejected = {
    item_id: 'item-1',
    status: 'REJECTED',
    item_type: 'HONOR',
    honor_id: 12,
    class_id: null,
    completed_at: new Date('2026-04-12T00:00:00.000Z'),
    instructor_user_id: null,
    instructor_name: 'Pastor Viejo',
    revision: 1,
  };

  const eventPayload = () =>
    tx.certificate_bulk_import_item_events.create.mock.calls[0][0].data.payload;

  beforeEach(() => {
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-1',
      status: 'NEEDS_CORRECTION',
    });
    tx.certificate_bulk_import_items.findFirst.mockResolvedValue(rejected);
  });

  it('stores the values before the change, only for changed fields', async () => {
    tx.honors.findUnique.mockImplementation(
      async ({ where }: { where: { honor_id: number } }) =>
        where.honor_id === 12
          ? { active: true, name: 'Nudos' }
          : { active: true, name: 'Primeros Auxilios' },
    );
    tx.certificate_bulk_import_items.update.mockResolvedValue({
      ...rejected,
      status: 'RESUBMITTED',
      honor_id: 13,
      completed_at: new Date('2026-05-01T00:00:00.000Z'),
    });

    await service.resubmitItem('user-1', 'batch-1', 'item-1', {
      item_type: CertificateBulkImportItemType.HONOR,
      honor_id: 13,
      completed_at: '2026-05-01',
      mark_as_ready: true,
    });

    expect(eventPayload()).toEqual({
      changed_fields: ['honor_id', 'completed_at'],
      previous: { honor_name: 'Nudos', completed_at: '2026-04-12' },
    });
  });

  it('keeps previous empty when nothing audited changed', async () => {
    tx.certificate_bulk_import_items.update.mockResolvedValue({
      ...rejected,
      status: 'RESUBMITTED',
    });

    await service.resubmitItem('user-1', 'batch-1', 'item-1', {
      item_type: CertificateBulkImportItemType.HONOR,
      honor_id: 12,
      completed_at: '2026-04-12',
      mark_as_ready: true,
    });

    expect(eventPayload()).toEqual({ changed_fields: [], previous: {} });
  });

  it('names the previous instructor when it changed', async () => {
    tx.certificate_bulk_import_items.update.mockResolvedValue({
      ...rejected,
      status: 'RESUBMITTED',
      instructor_name: 'Pastor Nuevo',
    });

    await service.resubmitItem('user-1', 'batch-1', 'item-1', {
      item_type: CertificateBulkImportItemType.HONOR,
      honor_id: 12,
      completed_at: '2026-04-12',
      instructor_name: 'Pastor Nuevo',
      mark_as_ready: true,
    });

    expect(eventPayload()).toEqual({
      changed_fields: ['instructor_name'],
      previous: { instructor_name: 'Pastor Viejo' },
    });
  });
});
