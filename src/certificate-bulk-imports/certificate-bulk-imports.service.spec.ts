import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ErrorCode } from '../common/errors/error-codes';
import { CertificateBulkImportsService } from './certificate-bulk-imports.service';
import { CertificateBulkImportItemType } from './certificate-bulk-imports.types';

describe('CertificateBulkImportsService', () => {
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
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
    institutional_certificate_requests: {
      findFirst: jest.fn(),
      create: jest.fn(),
      updateMany: jest.fn(),
    },
    institutional_certificate_request_events: { create: jest.fn() },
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
    tx.certificate_bulk_import_files.findMany.mockReset();
    tx.certificate_bulk_import_files.updateMany.mockReset();
    tx.institutional_certificate_requests.findFirst.mockReset();
    tx.institutional_certificate_requests.create.mockReset();
    tx.institutional_certificate_requests.updateMany.mockReset();
    tx.institutional_certificate_request_events.create.mockReset();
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

  it('creates a draft batch for the owner and stores proof files', async () => {
    tx.certificate_bulk_import_batches.create.mockResolvedValue({
      batch_id: 'batch-1',
      status: 'DRAFT',
      user_id: 'user-1',
    });

    const result = await service.createDraft('user-1', {
      files: [
        {
          file_url: 'evidence/cert.jpg',
          file_name: 'cert.jpg',
          file_type: 'image/jpeg',
        },
      ],
    });

    expect(result).toMatchObject({ batch_id: 'batch-1', status: 'DRAFT' });
    expect(tx.certificate_bulk_import_batches.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          user_id: 'user-1',
          local_field_id: 7,
          files: {
            create: [
              expect.objectContaining({
                file_url: 'evidence/cert.jpg',
                uploaded_by_id: 'user-1',
              }),
            ],
          },
        }),
      }),
    );
  });

  it('rejects a draft file_url that is not a storage key or allowed https host', async () => {
    await expect(
      service.createDraft('user-1', {
        files: [
          {
            file_url: 'http://127.0.0.1/latest/meta-data',
            file_name: 'cert.jpg',
            file_type: 'image/jpeg',
          },
        ],
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.CERTIFICATE_IMPORT_FILE_URL_INVALID,
    });
    expect(prisma.users.findUnique).not.toHaveBeenCalled();
    expect(tx.certificate_bulk_import_batches.create).not.toHaveBeenCalled();
  });

  it('accepts an https file_url when the host is an R2 public URL', async () => {
    const previous = process.env.R2_PUBLIC_URL_EVIDENCE_FILES;
    process.env.R2_PUBLIC_URL_EVIDENCE_FILES = 'https://files.example';
    tx.certificate_bulk_import_batches.create.mockResolvedValue({
      batch_id: 'batch-1',
      status: 'DRAFT',
      user_id: 'user-1',
    });

    try {
      await service.createDraft('user-1', {
        files: [
          {
            file_url: 'https://files.example/evidence/cert.jpg',
            file_name: 'cert.jpg',
            file_type: 'image/jpeg',
          },
        ],
      });
    } finally {
      if (previous === undefined) {
        delete process.env.R2_PUBLIC_URL_EVIDENCE_FILES;
      } else {
        process.env.R2_PUBLIC_URL_EVIDENCE_FILES = previous;
      }
    }

    expect(tx.certificate_bulk_import_batches.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          files: {
            create: [
              expect.objectContaining({
                file_url: 'https://files.example/evidence/cert.jpg',
              }),
            ],
          },
        }),
      }),
    );
  });

  it('processes OCR and creates editable draft items', async () => {
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-1',
      status: 'DRAFT',
      files: [
        {
          file_url: 'evidence/cert.jpg',
          file_name: 'cert.jpg',
          file_type: 'image/jpeg',
          upload_status: 'CONFIRMED',
          object_key: 'batches/batch-1/sealed/cert.jpg',
          ocr_raw_text: 'Especialidad: Mayordomía',
        },
      ],
    });
    ocrProvider.extract.mockResolvedValue({
      rawText: 'Especialidad: Mayordomía',
      items: [
        {
          type: 'HONOR',
          detectedName: 'Mayordomía',
          completedAt: '2026-04-12',
          confidence: 0.7,
          fieldConfidence: { name: 0.7 },
        },
      ],
    });
    tx.certificate_bulk_import_items.createMany.mockResolvedValue({ count: 1 });
    tx.certificate_bulk_import_batches.update.mockResolvedValue({
      batch_id: 'batch-1',
      items: [{ detected_name: 'Mayordomía' }],
    });

    await service.runQueuedOcr('user-1', 'batch-1');

    expect(tx.certificate_bulk_import_items.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          batch_id: 'batch-1',
          item_type: 'HONOR',
          detected_name: 'Mayordomía',
          completed_at: new Date('2026-04-12T00:00:00.000Z'),
          status: 'NEEDS_REVIEW',
        }),
      ],
    });
  });

  it('does not run OCR when a stored file_url is not an allowed reference', async () => {
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-1',
      status: 'DRAFT',
      files: [
        {
          file_url: 'https://169.254.169.254/latest/meta-data',
          file_name: 'cert.jpg',
          file_type: 'image/jpeg',
        },
      ],
    });

    await expect(service.processOcr('user-1', 'batch-1')).rejects.toMatchObject(
      {
        code: ErrorCode.CERTIFICATE_IMPORT_FILE_URL_INVALID,
      },
    );
    expect(ocrProvider.extract).not.toHaveBeenCalled();
  });

  it('does not call the vendor on the request when Redis is absent', async () => {
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-1',
      status: 'DRAFT',
      files: [
        {
          file_url: 'evidence/cert.jpg',
          file_name: 'cert.jpg',
          file_type: 'image/jpeg',
          upload_status: 'CONFIRMED',
          object_key: 'batches/batch-1/sealed/cert.jpg',
          active: true,
        },
      ],
    });

    await expect(service.processOcr('user-1', 'batch-1')).rejects.toThrow(
      'CERTIFICATE_IMPORT_OCR_UNAVAILABLE',
    );
    expect(ocrProvider.extract).not.toHaveBeenCalled();
    expect(
      tx.certificate_bulk_import_item_events.create,
    ).not.toHaveBeenCalled();
  });

  it('enqueues the read and leaves extraction to the worker', async () => {
    const queue = {
      add: jest.fn().mockResolvedValue({ id: 'job-1' }),
      getJob: jest.fn().mockResolvedValue(undefined),
    };
    const queued = new CertificateBulkImportsService(
      prisma as never,
      ocrProvider,
      queue,
      instructors as never,
    );
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-1',
      status: 'DRAFT',
      files: [
        {
          file_url: 'evidence/cert.jpg',
          file_name: 'cert.jpg',
          file_type: 'image/jpeg',
          upload_status: 'CONFIRMED',
          object_key: 'batches/batch-1/sealed/cert.jpg',
          active: true,
        },
      ],
    });

    await queued.processOcr('user-1', 'batch-1');

    expect(queue.add).toHaveBeenCalledWith(
      'read',
      { userId: 'user-1', batchId: 'batch-1' },
      expect.objectContaining({
        jobId: 'certificate-ocr-batch-1',
        attempts: 2,
      }),
    );
    expect(JSON.stringify(queue.add.mock.calls[0])).not.toContain(
      'sealed/cert.jpg',
    );
    expect(ocrProvider.extract).not.toHaveBeenCalled();
    expect(tx.certificate_bulk_import_item_events.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'OCR_QUEUED' }),
      }),
    );
  });

  it.each([
    'CERTIFICATE_IMPORT_STORAGE_UNAVAILABLE',
    'CERTIFICATE_IMPORT_OCR_QUOTA',
    'CERTIFICATE_IMPORT_OCR_UNAVAILABLE',
    'CERTIFICATE_IMPORT_OCR_FAILED',
    'CERTIFICATE_IMPORT_PDF_TOO_MANY_PAGES',
    'CERTIFICATE_IMPORT_PDF_INVALID',
    'CERTIFICATE_IMPORT_PDF_ENCRYPTED',
  ])(
    'does not record a successful read when provider fails with %s',
    async (code) => {
      tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
        batch_id: 'batch-1',
        user_id: 'user-1',
        status: 'DRAFT',
        files: [
          {
            file_url: 'evidence/cert.jpg',
            file_name: 'cert.jpg',
            file_type: 'image/jpeg',
            upload_status: 'CONFIRMED',
            object_key: 'batches/batch-1/sealed/cert.jpg',
            active: true,
          },
        ],
      });
      tx.certificate_bulk_import_items.findMany.mockResolvedValue([
        {
          item_id: 'kept',
          status: 'READY',
          honor_id: 12,
          class_id: null,
        },
      ]);
      ocrProvider.extract.mockRejectedValue(new BadRequestException(code));

      await expect(service.runQueuedOcr('user-1', 'batch-1')).rejects.toThrow(
        code,
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(
        tx.certificate_bulk_import_items.updateMany,
      ).not.toHaveBeenCalled();
      expect(
        tx.certificate_bulk_import_item_events.create,
      ).not.toHaveBeenCalled();
    },
  );

  it('does not replace a row a person already corrected', async () => {
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-1',
      status: 'DRAFT',
      files: [
        {
          file_url: 'evidence/cert.jpg',
          file_name: 'cert.jpg',
          file_type: 'image/jpeg',
          upload_status: 'CONFIRMED',
          object_key: 'batches/batch-1/sealed/cert.jpg',
          active: true,
        },
      ],
    });
    tx.certificate_bulk_import_items.findMany.mockResolvedValue([
      {
        item_id: 'kept',
        status: 'READY',
        honor_id: 12,
        class_id: null,
      },
      {
        item_id: 'draft',
        status: 'NEEDS_REVIEW',
        honor_id: null,
        class_id: null,
      },
    ]);
    ocrProvider.extract.mockResolvedValue({ rawText: '', items: [] });
    tx.certificate_bulk_import_batches.update.mockResolvedValue({
      batch_id: 'batch-1',
    });

    await service.runQueuedOcr('user-1', 'batch-1');

    expect(tx.certificate_bulk_import_items.updateMany).toHaveBeenCalledWith({
      where: { item_id: { in: ['draft'] } },
      data: { active: false },
    });
    expect(ocrProvider.extract).toHaveBeenCalledWith([
      expect.objectContaining({
        objectKey: 'batches/batch-1/sealed/cert.jpg',
      }),
    ]);
  });

  it('passes the sealed file id and confirmed_at into extraction', async () => {
    const confirmedAt = new Date('2026-10-02T15:04:05.006Z');
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-1',
      status: 'DRAFT',
      files: [
        {
          file_id: '11111111-1111-4111-8111-111111111111',
          file_url: 'evidence/cert.jpg',
          file_name: 'cert.jpg',
          file_type: 'image/jpeg',
          upload_status: 'CONFIRMED',
          object_key: 'batches/batch-1/sealed/cert.jpg',
          confirmed_at: confirmedAt,
          active: true,
        },
      ],
    });
    ocrProvider.extract.mockResolvedValue({ rawText: '', items: [] });
    tx.certificate_bulk_import_batches.update.mockResolvedValue({
      batch_id: 'batch-1',
    });

    await service.runQueuedOcr('user-1', 'batch-1');

    expect(ocrProvider.extract).toHaveBeenCalledWith([
      expect.objectContaining({
        fileId: '11111111-1111-4111-8111-111111111111',
        confirmedAt,
      }),
    ]);
    const payload = JSON.stringify(ocrProvider.extract.mock.calls[0][0]);
    expect(payload).not.toContain('user-1');
  });

  it('rejects another owner before storage or HTTP extraction', async () => {
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue(null);

    await expect(service.runQueuedOcr('user-2', 'batch-1')).rejects.toThrow(
      NotFoundException,
    );
    expect(ocrProvider.extract).not.toHaveBeenCalled();
  });

  it('moves an item to READY when required fields are corrected', async () => {
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-1',
      status: 'DRAFT',
    });
    tx.certificate_bulk_import_items.findFirst.mockResolvedValue({
      item_id: 'item-1',
      status: 'NEEDS_REVIEW',
    });
    tx.certificate_bulk_import_items.update.mockResolvedValue({
      item_id: 'item-1',
      status: 'READY',
    });

    await service.updateItem('user-1', 'batch-1', 'item-1', {
      item_type: CertificateBulkImportItemType.HONOR,
      honor_id: 12,
      completed_at: '2026-04-12',
      mark_as_ready: true,
    });

    expect(tx.certificate_bulk_import_items.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'READY' }),
      }),
    );
  });

  it('does not mark a 2025 Amigo row ready when historical age is below 10', async () => {
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-2016',
      status: 'DRAFT',
    });
    tx.certificate_bulk_import_items.findFirst.mockResolvedValue({
      item_id: 'item-1',
      status: 'NEEDS_REVIEW',
      item_type: CertificateBulkImportItemType.CLASS,
      class_id: 1,
    });
    tx.users.findUnique.mockResolvedValue({
      birthday: new Date('2016-01-01T00:00:00.000Z'),
    });
    tx.classes.findUnique.mockResolvedValue({
      active: true,
      asset_code: 'CQ-01',
      minimum_age: 10,
    });
    tx.ecclesiastical_years.findMany.mockResolvedValue([
      {
        year_id: 2025,
        start_date: new Date('2025-01-01T00:00:00.000Z'),
        end_date: new Date('2025-12-31T00:00:00.000Z'),
      },
    ]);

    await expect(
      service.updateItem('user-2016', 'batch-1', 'item-1', {
        item_type: CertificateBulkImportItemType.CLASS,
        class_id: 1,
        completed_at: '2025-06-01',
        mark_as_ready: true,
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.CERTIFICATE_IMPORT_AGE_BELOW_MINIMUM,
    });
    expect(tx.certificate_bulk_import_items.update).not.toHaveBeenCalled();
  });

  it.each([undefined, false])(
    'returns a READY Amigo row to review when the edited date fails historical age (mark_as_ready=%s)',
    async (markAsReady) => {
      tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
        batch_id: 'batch-1',
        user_id: 'user-2016',
        status: 'DRAFT',
      });
      tx.certificate_bulk_import_items.findFirst.mockResolvedValue({
        item_id: 'item-1',
        status: 'READY',
        revision: 0,
        item_type: CertificateBulkImportItemType.CLASS,
        class_id: 1,
        completed_at: new Date('2026-03-01T00:00:00.000Z'),
      });
      tx.users.findUnique.mockResolvedValue({
        birthday: new Date('2016-01-01T00:00:00.000Z'),
      });
      tx.classes.findUnique.mockResolvedValue({
        active: true,
        asset_code: 'CQ-01',
        minimum_age: 10,
      });
      tx.ecclesiastical_years.findMany.mockResolvedValue([
        {
          year_id: 2025,
          start_date: new Date('2025-01-01T00:00:00.000Z'),
          end_date: new Date('2025-12-31T00:00:00.000Z'),
        },
      ]);

      await service.updateItem('user-2016', 'batch-1', 'item-1', {
        item_type: CertificateBulkImportItemType.CLASS,
        class_id: 1,
        completed_at: '2025-06-01',
        expected_revision: 0,
        ...(markAsReady === false ? { mark_as_ready: false } : {}),
      });

      expect(tx.users.findUnique).toHaveBeenCalled();
      expect(tx.certificate_bulk_import_items.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'NEEDS_REVIEW' }),
        }),
      );
    },
  );

  it('does not submit or resubmit that Amigo row', async () => {
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-2016',
      status: 'DRAFT',
      revision: 1,
    });
    tx.users.findUnique.mockResolvedValue({
      birthday: new Date('2016-01-01T00:00:00.000Z'),
    });
    tx.classes.findUnique.mockResolvedValue({
      active: true,
      asset_code: 'CQ-01',
      minimum_age: 10,
    });
    tx.ecclesiastical_years.findMany.mockResolvedValue([
      {
        year_id: 2025,
        start_date: new Date('2025-01-01T00:00:00.000Z'),
        end_date: new Date('2025-12-31T00:00:00.000Z'),
      },
    ]);
    tx.certificate_bulk_import_items.findMany.mockImplementation(
      async (args: {
        where?: { status?: { in?: string[] }; item_type?: string };
      }) => {
        if (args.where?.status?.in) {
          return [
            {
              class_id: 1,
              completed_at: new Date('2025-06-01T00:00:00.000Z'),
            },
          ];
        }
        if (args.where?.item_type === CertificateBulkImportItemType.CLASS) {
          return [{ item_id: 'item-1', class: { asset_code: 'CQ-01' } }];
        }
        return [];
      },
    );

    await expect(service.submit('user-2016', 'batch-1')).rejects.toMatchObject({
      code: ErrorCode.CERTIFICATE_IMPORT_AGE_BELOW_MINIMUM,
    });
    expect(tx.certificate_bulk_import_items.updateMany).not.toHaveBeenCalled();

    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-2016',
      status: 'NEEDS_CORRECTION',
    });
    tx.certificate_bulk_import_items.findFirst.mockResolvedValue({
      item_id: 'item-1',
      status: 'REJECTED',
      item_type: CertificateBulkImportItemType.CLASS,
      class_id: 1,
    });
    await expect(
      service.resubmitItem('user-2016', 'batch-1', 'item-1', {
        item_type: CertificateBulkImportItemType.CLASS,
        class_id: 1,
        completed_at: '2025-06-01',
        mark_as_ready: true,
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.CERTIFICATE_IMPORT_AGE_BELOW_MINIMUM,
    });
    expect(tx.certificate_bulk_import_items.update).not.toHaveBeenCalled();
  });

  it('does not submit a batch while active items are incomplete', async () => {
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-1',
      status: 'DRAFT',
    });
    tx.certificate_bulk_import_items.findMany.mockResolvedValue([
      { item_id: 'item-1', status: 'NEEDS_REVIEW' },
    ]);

    await expect(service.submit('user-1', 'batch-1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('submits ready items and moves the batch to SUBMITTED', async () => {
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-1',
      status: 'DRAFT',
    });
    tx.certificate_bulk_import_items.findMany.mockResolvedValue([]);
    tx.certificate_bulk_import_items.updateMany.mockResolvedValue({ count: 2 });
    tx.certificate_bulk_import_batches.update.mockResolvedValue({
      batch_id: 'batch-1',
      status: 'SUBMITTED',
    });

    await expect(service.submit('user-1', 'batch-1')).resolves.toMatchObject({
      status: 'SUBMITTED',
    });
    expect(tx.certificate_bulk_import_items.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'SUBMITTED' } }),
    );
  });

  it('asks for active items only when it returns the submitted batch', async () => {
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-1',
      status: 'DRAFT',
    });
    tx.certificate_bulk_import_items.findMany.mockResolvedValue([]);
    tx.certificate_bulk_import_items.updateMany.mockResolvedValue({ count: 2 });
    tx.certificate_bulk_import_batches.update.mockResolvedValue({
      batch_id: 'batch-1',
      status: 'SUBMITTED',
      items: [],
    });

    await service.submit('user-1', 'batch-1');

    // Los ítems quitados quedan con active=false: la respuesta no los incluye.
    expect(tx.certificate_bulk_import_batches.update).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          items: expect.objectContaining({ where: { active: true } }),
        }),
      }),
    );
  });

  it('resubmits a rejected item after correction', async () => {
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-1',
      status: 'NEEDS_CORRECTION',
    });
    tx.certificate_bulk_import_items.findFirst.mockResolvedValue({
      item_id: 'item-1',
      status: 'REJECTED',
    });
    tx.certificate_bulk_import_items.update.mockResolvedValue({
      item_id: 'item-1',
      status: 'RESUBMITTED',
    });

    await expect(
      service.resubmitItem('user-1', 'batch-1', 'item-1', {
        item_type: CertificateBulkImportItemType.CLASS,
        class_id: 4,
        completed_at: '2026-04-12',
        mark_as_ready: true,
      }),
    ).resolves.toMatchObject({ status: 'RESUBMITTED' });
  });

  it('keeps a stored honor when a later patch only marks the row ready', async () => {
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-1',
      status: 'DRAFT',
      revision: 2,
    });
    tx.certificate_bulk_import_items.findFirst.mockResolvedValue({
      item_id: 'item-1',
      status: 'NEEDS_REVIEW',
      item_type: 'HONOR',
      honor_id: 12,
      class_id: null,
      completed_at: new Date('2026-04-12T00:00:00.000Z'),
      revision: 1,
    });
    tx.certificate_bulk_import_items.update.mockResolvedValue({
      item_id: 'item-1',
      status: 'READY',
    });

    await service.updateItem('user-1', 'batch-1', 'item-1', {
      mark_as_ready: true,
      expected_revision: 1,
    });

    expect(tx.certificate_bulk_import_items.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'READY', revision: 2 }),
      }),
    );
    expect(tx.honors.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { honor_id: 12 } }),
    );
  });

  it('rejects a future certificate date and a stale revision', async () => {
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-1',
      status: 'DRAFT',
      revision: 0,
    });
    tx.certificate_bulk_import_items.findFirst.mockResolvedValue({
      item_id: 'item-1',
      status: 'NEEDS_REVIEW',
      item_type: 'HONOR',
      honor_id: 12,
      completed_at: null,
      revision: 3,
    });

    await expect(
      service.updateItem('user-1', 'batch-1', 'item-1', {
        completed_at: '2999-01-01',
        expected_revision: 3,
      }),
    ).rejects.toThrow('CERTIFICATE_IMPORT_DATE_IN_FUTURE');

    await expect(
      service.updateItem('user-1', 'batch-1', 'item-1', {
        mark_as_ready: true,
        expected_revision: 1,
      }),
    ).rejects.toThrow('CERTIFICATE_IMPORT_REVISION_CONFLICT');
    expect(tx.certificate_bulk_import_items.update).not.toHaveBeenCalled();
  });

  it('does not submit a draft without a sealed file', async () => {
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-1',
      status: 'DRAFT',
      revision: 0,
    });
    tx.certificate_bulk_import_files.count.mockResolvedValue(0);

    await expect(service.submit('user-1', 'batch-1')).rejects.toThrow(
      'CERTIFICATE_IMPORT_FILE_NOT_CONFIRMED',
    );
    expect(tx.certificate_bulk_import_items.updateMany).not.toHaveBeenCalled();
  });

  describe('D1 institutional rows are submitted with the batch', () => {
    const GM_DATE = new Date('2026-04-12T00:00:00.000Z');

    const institutionalRow = (overrides: Record<string, unknown> = {}) => ({
      item_id: 'item-gm',
      class_id: 9,
      completed_at: GM_DATE,
      source_file_id: null,
      ocr_confidence: null,
      class: { asset_code: 'GM-02' },
      ...overrides,
    });
    const commonRow = () => ({
      item_id: 'item-cq',
      class_id: 4,
      completed_at: GM_DATE,
      source_file_id: null,
      ocr_confidence: null,
      class: { asset_code: 'CQ-01' },
    });

    function arrange(
      classItems: Array<Record<string, unknown>>,
      activeCount = classItems.length,
    ) {
      tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
        batch_id: 'batch-1',
        user_id: 'user-1',
        status: 'DRAFT',
        revision: 0,
      });
      tx.certificate_bulk_import_items.count.mockResolvedValue(activeCount);
      tx.certificate_bulk_import_items.findMany.mockImplementation(
        async (args: {
          where?: { status?: { in?: string[] }; item_type?: string };
        }) => {
          if (args.where?.status?.in) {
            return classItems.map((item) => ({
              item_id: item.item_id,
              class_id: item.class_id,
              completed_at: item.completed_at,
            }));
          }
          if (args.where?.item_type === CertificateBulkImportItemType.CLASS) {
            return classItems;
          }
          return [];
        },
      );
      tx.certificate_bulk_import_items.updateMany.mockResolvedValue({
        count: classItems.length,
      });
      tx.certificate_bulk_import_files.findMany.mockResolvedValue([
        { file_id: 'file-1' },
        { file_id: 'file-2' },
      ]);
      tx.certificate_bulk_import_files.updateMany.mockResolvedValue({
        count: 2,
      });
      tx.institutional_certificate_requests.findFirst.mockResolvedValue(null);
      tx.institutional_certificate_requests.create.mockResolvedValue({
        request_id: 'request-new',
      });
      tx.institutional_certificate_requests.updateMany.mockResolvedValue({
        count: 1,
      });
      tx.institutional_certificate_request_events.create.mockResolvedValue({});
      tx.certificate_bulk_import_batches.update.mockResolvedValue({
        batch_id: 'batch-1',
        status: 'SUBMITTED',
        items: [],
        events: [],
      });
    }

    it('no longer throws INSTITUTIONAL_REVIEW_REQUIRED for a batch with only GM-02/GM-03 rows', async () => {
      arrange([institutionalRow()]);

      await expect(service.submit('user-1', 'batch-1')).resolves.toMatchObject({
        status: 'SUBMITTED',
      });
      expect(tx.certificate_bulk_import_items.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.not.objectContaining({ item_id: expect.anything() }),
          data: { status: 'SUBMITTED' },
        }),
      );
    });

    it('creates the request with the owner, row link, file, dates and a REQUEST_SUBMITTED event', async () => {
      arrange([institutionalRow()]);

      await service.submit('user-1', 'batch-1');

      expect(tx.institutional_certificate_requests.create).toHaveBeenCalledWith(
        {
          data: {
            user_id: 'user-1',
            class_id: 9,
            file_id: 'file-1',
            batch_id: 'batch-1',
            item_id: 'item-gm',
            source: 'MANUAL',
            completed_at: GM_DATE,
            ecclesiastical_year_id: 2026,
            predecessor_request_id: undefined,
          },
          select: { request_id: true },
        },
      );
      expect(
        tx.institutional_certificate_request_events.create,
      ).toHaveBeenCalledWith({
        data: {
          request_id: 'request-new',
          action: 'REQUEST_SUBMITTED',
          performed_by_id: 'user-1',
          revision: 0,
        },
      });
    });

    it('uses the OCR source file and source OCR when the row came from the reader', async () => {
      arrange([
        institutionalRow({ source_file_id: 'file-2', ocr_confidence: 0.9 }),
      ]);

      await service.submit('user-1', 'batch-1');

      expect(tx.institutional_certificate_requests.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ file_id: 'file-2', source: 'OCR' }),
        }),
      );
    });

    it('falls back to the first confirmed file when the source file is not confirmed', async () => {
      arrange([institutionalRow({ source_file_id: 'file-gone' })]);

      await service.submit('user-1', 'batch-1');

      expect(tx.institutional_certificate_requests.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ file_id: 'file-1', source: 'OCR' }),
        }),
      );
    });

    it('flips the files to INSTITUTIONAL only when every active row is institutional', async () => {
      arrange([institutionalRow()]);
      await service.submit('user-1', 'batch-1');
      expect(tx.certificate_bulk_import_files.updateMany).toHaveBeenCalledWith({
        where: { batch_id: 'batch-1', active: true },
        data: { jurisdiction: 'INSTITUTIONAL' },
      });
    });

    it('keeps the file with Campo Local in a mixed batch and only requests the GM row', async () => {
      arrange([commonRow(), institutionalRow()]);

      await service.submit('user-1', 'batch-1');

      expect(
        tx.institutional_certificate_requests.create,
      ).toHaveBeenCalledTimes(1);
      expect(tx.institutional_certificate_requests.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ item_id: 'item-gm' }),
        }),
      );
      expect(
        tx.certificate_bulk_import_files.updateMany,
      ).not.toHaveBeenCalled();
    });

    it('does not flip the files when a non-institutional active row is not a class row', async () => {
      arrange([institutionalRow()], 2);

      await service.submit('user-1', 'batch-1');

      expect(
        tx.certificate_bulk_import_files.updateMany,
      ).not.toHaveBeenCalled();
    });

    it('does not create requests for batches without institutional rows', async () => {
      arrange([commonRow()]);

      await service.submit('user-1', 'batch-1');

      expect(
        tx.institutional_certificate_requests.create,
      ).not.toHaveBeenCalled();
      expect(tx.certificate_bulk_import_files.findMany).not.toHaveBeenCalled();
    });

    it('chains the request to the last rejected request of the same row', async () => {
      arrange([institutionalRow()]);
      tx.institutional_certificate_requests.findFirst.mockImplementation(
        async (args: { where: { status?: unknown } }) =>
          args.where.status === 'REJECTED'
            ? { request_id: 'request-old' }
            : null,
      );

      await service.submit('user-1', 'batch-1');

      expect(
        tx.institutional_certificate_requests.findFirst,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { item_id: 'item-gm', status: 'REJECTED', active: true },
          orderBy: { created_at: 'desc' },
        }),
      );
      expect(tx.institutional_certificate_requests.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            predecessor_request_id: 'request-old',
          }),
        }),
      );
    });

    it('requires every institutional row to be READY or RESUBMITTED', async () => {
      arrange([institutionalRow()]);
      tx.certificate_bulk_import_items.findMany.mockImplementation(
        async (args: { where?: { status?: { notIn?: string[] } } }) =>
          args.where?.status?.notIn
            ? [{ item_id: 'item-gm', status: 'NEEDS_REVIEW' }]
            : [institutionalRow()],
      );

      await expect(service.submit('user-1', 'batch-1')).rejects.toThrow(
        'CERTIFICATE_IMPORT_ITEMS_INCOMPLETE',
      );
      expect(
        tx.institutional_certificate_requests.create,
      ).not.toHaveBeenCalled();
    });

    it('applies the age check to institutional rows and creates nothing when it fails', async () => {
      arrange([institutionalRow()]);
      tx.users.findUnique.mockResolvedValue({
        birthday: new Date('2020-01-01T00:00:00.000Z'),
      });
      tx.classes.findUnique.mockResolvedValue({
        active: false,
        asset_code: 'GM-02',
        minimum_age: 16,
      });

      await expect(service.submit('user-1', 'batch-1')).rejects.toMatchObject({
        code: ErrorCode.CERTIFICATE_IMPORT_AGE_BELOW_MINIMUM,
      });
      expect(
        tx.institutional_certificate_requests.create,
      ).not.toHaveBeenCalled();
      expect(tx.certificate_bulk_import_batches.update).not.toHaveBeenCalled();
    });

    it('applies the same-year live authorization check to institutional rows', async () => {
      arrange([institutionalRow()]);
      tx.enrollments.findMany.mockResolvedValue([
        {
          enrollment_id: 15,
          ecclesiastical_year_id: 2026,
          record_kind: 'OPERATIONAL',
        },
      ]);
      tx.investiture_authorization_people.findMany.mockResolvedValue([
        {
          person_id: 'person-1',
          enrollment_id: 15,
          request: { ecclesiastical_year_id: 2026 },
          enrollment: {
            ecclesiastical_year_id: 2026,
            record_kind: 'OPERATIONAL',
          },
        },
      ]);

      await expect(service.submit('user-1', 'batch-1')).rejects.toMatchObject({
        code: 'CERTIFICATE_IMPORT_AUTHORIZATION_PENDING',
      });
      expect(
        tx.institutional_certificate_requests.create,
      ).not.toHaveBeenCalled();
    });

    it('rejects a duplicate open request of another row and links an unlinked pending one', async () => {
      arrange([institutionalRow()]);
      tx.institutional_certificate_requests.findFirst.mockResolvedValue({
        request_id: 'request-other',
        item_id: 'item-other',
        status: 'PENDING_REVIEW',
      });
      await expect(service.submit('user-1', 'batch-1')).rejects.toThrow(
        'CERTIFICATE_IMPORT_INSTITUTIONAL_DUPLICATE',
      );

      arrange([institutionalRow()]);
      tx.institutional_certificate_requests.findFirst.mockResolvedValue({
        request_id: 'request-legacy',
        item_id: null,
        status: 'PENDING_REVIEW',
      });
      await service.submit('user-1', 'batch-1');
      expect(
        tx.institutional_certificate_requests.updateMany,
      ).toHaveBeenCalledWith({
        where: { request_id: 'request-legacy' },
        data: { item_id: 'item-gm', batch_id: 'batch-1' },
      });
      expect(
        tx.institutional_certificate_requests.create,
      ).not.toHaveBeenCalled();
    });

    describe('resubmitItem', () => {
      function arrangeRejected(assetCode: string) {
        tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
          batch_id: 'batch-1',
          user_id: 'user-1',
          status: 'NEEDS_CORRECTION',
        });
        tx.certificate_bulk_import_items.findFirst.mockResolvedValue({
          item_id: 'item-gm',
          status: 'REJECTED',
          item_type: CertificateBulkImportItemType.CLASS,
          class_id: 9,
        });
        tx.certificate_bulk_import_items.update.mockResolvedValue({
          item_id: 'item-gm',
          status: 'RESUBMITTED',
          class_id: 9,
          completed_at: GM_DATE,
          source_file_id: null,
          ocr_confidence: null,
          class: { asset_code: assetCode },
        });
        tx.certificate_bulk_import_files.findMany.mockResolvedValue([
          { file_id: 'file-1' },
        ]);
        tx.institutional_certificate_requests.findFirst.mockImplementation(
          async (args: { where: { status?: unknown } }) =>
            args.where.status === 'REJECTED'
              ? { request_id: 'request-old' }
              : null,
        );
        tx.institutional_certificate_requests.create.mockResolvedValue({
          request_id: 'request-new',
        });
        tx.institutional_certificate_request_events.create.mockResolvedValue(
          {},
        );
      }
      const dto = {
        item_type: CertificateBulkImportItemType.CLASS,
        class_id: 9,
        completed_at: '2026-04-12',
        mark_as_ready: true,
      };

      it('creates the new request after the rejected one and leaves the row SUBMITTED', async () => {
        arrangeRejected('GM-02');

        await expect(
          service.resubmitItem('user-1', 'batch-1', 'item-gm', dto),
        ).resolves.toMatchObject({ status: 'SUBMITTED' });

        expect(
          tx.institutional_certificate_requests.create,
        ).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              user_id: 'user-1',
              item_id: 'item-gm',
              batch_id: 'batch-1',
              file_id: 'file-1',
              predecessor_request_id: 'request-old',
              ecclesiastical_year_id: 2026,
            }),
          }),
        );
        expect(
          tx.certificate_bulk_import_items.update,
        ).toHaveBeenLastCalledWith({
          where: { item_id: 'item-gm' },
          data: { status: 'SUBMITTED' },
        });
        expect(
          tx.institutional_certificate_request_events.create,
        ).toHaveBeenCalledWith({
          data: expect.objectContaining({ action: 'REQUEST_SUBMITTED' }),
        });
      });

      it('leaves an ordinary rejected row as RESUBMITTED with no request', async () => {
        arrangeRejected('CQ-01');

        await expect(
          service.resubmitItem('user-1', 'batch-1', 'item-gm', dto),
        ).resolves.toMatchObject({ status: 'RESUBMITTED' });
        expect(
          tx.institutional_certificate_requests.create,
        ).not.toHaveBeenCalled();
      });
    });
  });

  it('lists the owner drafts', async () => {
    tx.certificate_bulk_import_batches.findMany.mockResolvedValue([]);
    tx.certificate_bulk_import_batches.count.mockResolvedValue(0);

    await expect(service.listMine('user-1', 1, 20)).resolves.toMatchObject({
      total: 0,
      page: 1,
    });
    expect(tx.certificate_bulk_import_batches.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { user_id: 'user-1', active: true },
      }),
    );
  });

  it('throws not found when member does not own the batch', async () => {
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue(null);

    await expect(
      service.getBatch('user-1', 'batch-404'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  describe('ocr_state and OCR retry (D3)', () => {
    const confirmedBatch = (events: unknown[] = []) => ({
      batch_id: 'batch-1',
      user_id: 'user-1',
      status: 'DRAFT',
      files: [
        {
          file_url: 'evidence/cert.jpg',
          file_name: 'cert.jpg',
          file_type: 'image/jpeg',
          upload_status: 'CONFIRMED',
          object_key: 'batches/batch-1/sealed/cert.jpg',
          active: true,
        },
      ],
      items: [],
      events,
    });
    const queuedEvent = (ageMs: number) => ({
      action: 'OCR_QUEUED',
      created_at: new Date(Date.now() - ageMs),
    });
    const processedEvent = (ageMs: number, itemCount: number) => ({
      action: 'OCR_PROCESSED',
      created_at: new Date(Date.now() - ageMs),
      payload: { item_count: itemCount },
    });
    const job = (state: string) => ({
      getState: jest.fn().mockResolvedValue(state),
      remove: jest.fn().mockResolvedValue(undefined),
    });
    const withQueue = (existing: ReturnType<typeof job> | undefined) => {
      const queue = {
        add: jest.fn().mockResolvedValue({ id: 'job-1' }),
        getJob: jest.fn().mockResolvedValue(existing),
      };
      return {
        queue,
        svc: new CertificateBulkImportsService(
          prisma as never,
          ocrProvider,
          queue,
          instructors as never,
        ),
      };
    };

    it.each([
      ['waiting', 'pending'],
      ['delayed', 'pending'],
      ['active', 'running'],
      ['failed', 'failed'],
    ])('getBatch maps a %s job to %s', async (jobState, expected) => {
      const { svc, queue } = withQueue(job(jobState));
      tx.certificate_bulk_import_batches.findFirst.mockResolvedValue(
        confirmedBatch([queuedEvent(1_000)]),
      );

      const result = await svc.getBatch('user-1', 'batch-1');

      expect(result.ocr_state).toBe(expected);
      expect(queue.getJob).toHaveBeenCalledWith('certificate-ocr-batch-1');
    });

    it('getBatch resolves done and empty from events without asking Redis', async () => {
      const { svc, queue } = withQueue(undefined);
      tx.certificate_bulk_import_batches.findFirst.mockResolvedValueOnce(
        confirmedBatch([queuedEvent(9_000), processedEvent(5_000, 2)]),
      );
      tx.certificate_bulk_import_batches.findFirst.mockResolvedValueOnce(
        confirmedBatch([queuedEvent(9_000), processedEvent(5_000, 0)]),
      );

      expect((await svc.getBatch('user-1', 'batch-1')).ocr_state).toBe('done');
      expect((await svc.getBatch('user-1', 'batch-1')).ocr_state).toBe('empty');
      expect(queue.getJob).not.toHaveBeenCalled();
    });

    it('getBatch is failed when the job aged out of Redis after 5 minutes', async () => {
      const { svc } = withQueue(undefined);
      tx.certificate_bulk_import_batches.findFirst.mockResolvedValue(
        confirmedBatch([queuedEvent(6 * 60_000)]),
      );

      expect((await svc.getBatch('user-1', 'batch-1')).ocr_state).toBe(
        'failed',
      );
    });

    it('getBatch returns ocr_state null when OCR was never requested', async () => {
      const { svc, queue } = withQueue(undefined);
      tx.certificate_bulk_import_batches.findFirst.mockResolvedValue(
        confirmedBatch([]),
      );

      const result = await svc.getBatch('user-1', 'batch-1');

      expect(result).toHaveProperty('ocr_state', null);
      expect(queue.getJob).not.toHaveBeenCalled();
    });

    it('getBatch returns null without Redis configured and no OCR request', async () => {
      tx.certificate_bulk_import_batches.findFirst.mockResolvedValue(
        confirmedBatch([]),
      );

      expect(await service.getBatch('user-1', 'batch-1')).toHaveProperty(
        'ocr_state',
        null,
      );
    });

    it('getBatch survives a BullMQ failure: omits ocr_state and logs without content', async () => {
      const { svc, queue } = withQueue(undefined);
      queue.getJob.mockRejectedValue(
        new Error('ECONNREFUSED redis://:secret@host:6379'),
      );
      const warn = jest
        .spyOn((svc as any).logger, 'warn')
        .mockImplementation(() => undefined);
      tx.certificate_bulk_import_batches.findFirst.mockResolvedValue(
        confirmedBatch([queuedEvent(1_000)]),
      );

      const result = await svc.getBatch('user-1', 'batch-1');

      expect(result.batch_id).toBe('batch-1');
      expect(result).not.toHaveProperty('ocr_state');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).not.toContain('secret');
    });

    it('createDraft answers ocr_state null without asking Redis', async () => {
      const { svc, queue } = withQueue(undefined);
      tx.certificate_bulk_import_batches.create.mockResolvedValue({
        batch_id: 'batch-1',
        files: [],
        items: [],
        events: [],
      });

      const result = await svc.createDraft('user-1', {});

      expect(result).toHaveProperty('ocr_state', null);
      expect(queue.getJob).not.toHaveBeenCalled();
    });

    it('processOcr answers with the derived state of the fresh read', async () => {
      const { svc, queue } = withQueue(undefined);
      queue.getJob
        .mockResolvedValueOnce(undefined)
        .mockResolvedValue(job('waiting'));
      tx.certificate_bulk_import_batches.findFirst.mockResolvedValue(
        confirmedBatch([queuedEvent(10)]),
      );

      const result = await svc.processOcr('user-1', 'batch-1');

      expect(result.ocr_state).toBe('pending');
    });

    it('retry after a failure removes the failed job, then enqueues with the same jobId', async () => {
      const failed = job('failed');
      const { svc, queue } = withQueue(failed);
      tx.certificate_bulk_import_batches.findFirst.mockResolvedValue(
        confirmedBatch([queuedEvent(10 * 60_000)]),
      );
      const order: string[] = [];
      failed.remove.mockImplementation(async () => void order.push('remove'));
      queue.add.mockImplementation(async () => void order.push('add'));

      await svc.processOcr('user-1', 'batch-1');

      expect(failed.remove).toHaveBeenCalledTimes(1);
      expect(queue.add).toHaveBeenCalledWith(
        'read',
        { userId: 'user-1', batchId: 'batch-1' },
        expect.objectContaining({ jobId: 'certificate-ocr-batch-1' }),
      );
      expect(order).toEqual(['remove', 'add']);
      expect(
        tx.certificate_bulk_import_item_events.create,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ action: 'OCR_QUEUED' }),
        }),
      );
    });

    it.each(['waiting', 'delayed', 'active'])(
      'is idempotent while the job is %s: no remove, no add, no new OCR_QUEUED',
      async (state) => {
        const live = job(state);
        const { svc, queue } = withQueue(live);
        tx.certificate_bulk_import_batches.findFirst.mockResolvedValue(
          confirmedBatch([queuedEvent(1_000)]),
        );

        const result = await svc.processOcr('user-1', 'batch-1');

        expect(live.remove).not.toHaveBeenCalled();
        expect(queue.add).not.toHaveBeenCalled();
        expect(
          tx.certificate_bulk_import_item_events.create,
        ).not.toHaveBeenCalled();
        expect(result.batch_id).toBe('batch-1');
      },
    );

    it('records OCR_QUEUED before add(), so a worker finishing inside add() ends done, not pending', async () => {
      const { svc, queue } = withQueue(undefined);
      const stored: Array<{
        action: string;
        created_at: Date;
        payload?: unknown;
      }> = [];
      let clock = Date.now();
      tx.certificate_bulk_import_item_events.create.mockImplementation(
        async ({ data }: any) => {
          stored.push({
            action: data.action,
            created_at: new Date(++clock),
            payload: data.payload,
          });
          return { event_id: `event-${stored.length}` };
        },
      );
      const order: string[] = [];
      queue.add.mockImplementation(async () => {
        order.push(`add(events=${stored.map((e) => e.action).join(',')})`);
        // instant worker: OCR_PROCESSED lands before add() returns
        stored.push({
          action: 'OCR_PROCESSED',
          created_at: new Date(++clock),
          payload: { item_count: 0 },
        });
        return { id: 'job-1' };
      });
      tx.certificate_bulk_import_batches.findFirst.mockImplementation(
        async () => ({ ...confirmedBatch(), events: [...stored] }),
      );

      const result = await svc.processOcr('user-1', 'batch-1');

      expect(order).toEqual(['add(events=OCR_QUEUED)']);
      expect(result.ocr_state).toBe('empty');
      expect(
        tx.certificate_bulk_import_item_events.deleteMany,
      ).not.toHaveBeenCalled();
    });

    it('retry after a failure orders remove, OCR_QUEUED, add', async () => {
      const failed = job('failed');
      const { svc, queue } = withQueue(failed);
      const order: string[] = [];
      failed.remove.mockImplementation(async () => void order.push('remove'));
      tx.certificate_bulk_import_item_events.create.mockImplementation(
        async ({ data }: any) => {
          order.push(data.action);
          return { event_id: 'event-1' };
        },
      );
      queue.add.mockImplementation(async () => void order.push('add'));
      tx.certificate_bulk_import_batches.findFirst.mockResolvedValue(
        confirmedBatch(),
      );

      await svc.processOcr('user-1', 'batch-1');

      expect(order).toEqual(['remove', 'OCR_QUEUED', 'add']);
    });

    it('compensates the OCR_QUEUED event and answers 400 when add() fails', async () => {
      const { svc, queue } = withQueue(undefined);
      tx.certificate_bulk_import_item_events.create.mockResolvedValue({
        event_id: 'event-9',
      });
      queue.add.mockRejectedValue(new Error('ECONNREFUSED redis://:secret@h'));
      tx.certificate_bulk_import_batches.findFirst.mockResolvedValue(
        confirmedBatch(),
      );

      await expect(svc.processOcr('user-1', 'batch-1')).rejects.toThrow(
        'CERTIFICATE_IMPORT_OCR_UNAVAILABLE',
      );
      expect(
        tx.certificate_bulk_import_item_events.deleteMany,
      ).toHaveBeenCalledWith({ where: { event_id: 'event-9' } });
    });

    it('still answers 400 when the compensation itself fails', async () => {
      const { svc, queue } = withQueue(undefined);
      tx.certificate_bulk_import_item_events.create.mockResolvedValue({
        event_id: 'event-9',
      });
      tx.certificate_bulk_import_item_events.deleteMany.mockRejectedValue(
        new Error('db down'),
      );
      queue.add.mockRejectedValue(new Error('boom'));
      tx.certificate_bulk_import_batches.findFirst.mockResolvedValue(
        confirmedBatch(),
      );

      await expect(svc.processOcr('user-1', 'batch-1')).rejects.toThrow(
        'CERTIFICATE_IMPORT_OCR_UNAVAILABLE',
      );
    });

    it('compensates the event and returns the batch when add() reports a duplicate job id', async () => {
      const { svc, queue } = withQueue(undefined);
      tx.certificate_bulk_import_item_events.create.mockResolvedValue({
        event_id: 'event-9',
      });
      queue.add.mockRejectedValue(new Error('Job already exists'));
      tx.certificate_bulk_import_batches.findFirst.mockResolvedValue(
        confirmedBatch(),
      );

      const result = await svc.processOcr('user-1', 'batch-1');

      expect(result.batch_id).toBe('batch-1');
      expect(
        tx.certificate_bulk_import_item_events.deleteMany,
      ).toHaveBeenCalledWith({ where: { event_id: 'event-9' } });
    });

    it('getBatch exposes ocr_error_code from the failure event', async () => {
      const { svc, queue } = withQueue(undefined);
      tx.certificate_bulk_import_batches.findFirst.mockResolvedValue(
        confirmedBatch([
          queuedEvent(9_000),
          {
            action: 'OCR_FAILED',
            created_at: new Date(Date.now() - 5_000),
            payload: { error_code: 'CERTIFICATE_IMPORT_OCR_QUOTA' },
          },
        ]),
      );

      const result = await svc.getBatch('user-1', 'batch-1');

      expect(result).toMatchObject({
        ocr_state: 'failed',
        ocr_error_code: 'CERTIFICATE_IMPORT_OCR_QUOTA',
      });
      expect(queue.getJob).not.toHaveBeenCalled();
    });

    it.each([
      [
        'CERTIFICATE_IMPORT_PDF_TOO_MANY_PAGES',
        'CERTIFICATE_IMPORT_PDF_TOO_MANY_PAGES',
      ],
      ['SOMETHING_NEW', 'CERTIFICATE_IMPORT_OCR_FAILED'],
      ['boom redis://:secret@host', 'CERTIFICATE_IMPORT_OCR_FAILED'],
    ])('recordOcrFailure(%s) stores only %s', async (input, stored) => {
      await service.recordOcrFailure('user-1', 'batch-1', input);

      expect(
        tx.certificate_bulk_import_item_events.create,
      ).toHaveBeenCalledWith({
        data: expect.objectContaining({
          batch_id: 'batch-1',
          action: 'OCR_FAILED',
          payload: { error_code: stored },
        }),
      });
      expect(
        JSON.stringify(
          tx.certificate_bulk_import_item_events.create.mock.calls,
        ),
      ).not.toContain('secret');
    });

    it('does not remove anything when no job exists', async () => {
      const { svc, queue } = withQueue(undefined);
      tx.certificate_bulk_import_batches.findFirst.mockResolvedValue(
        confirmedBatch(),
      );

      await svc.processOcr('user-1', 'batch-1');

      expect(queue.add).toHaveBeenCalledTimes(1);
    });

    it('still reports the OCR as unavailable when Redis fails while enqueuing', async () => {
      const { svc, queue } = withQueue(undefined);
      queue.getJob.mockRejectedValue(new Error('ECONNREFUSED'));
      tx.certificate_bulk_import_batches.findFirst.mockResolvedValue(
        confirmedBatch(),
      );

      await expect(svc.processOcr('user-1', 'batch-1')).rejects.toThrow(
        'CERTIFICATE_IMPORT_OCR_UNAVAILABLE',
      );
    });
  });

  describe('JSON-safe batch responses (BigInt size_bytes)', () => {
    // Prisma returns certificate_bulk_import_files.size_bytes as bigint and
    // Express res.json cannot serialize it. Every member response that
    // carries a file row must survive JSON.stringify.
    const presignedFile = () => ({
      file_id: 'file-1',
      batch_id: 'batch-1',
      file_url: 'batches/batch-1/staging/file-1.pdf',
      file_name: 'cert.pdf',
      file_type: 'application/pdf',
      uploaded_by_id: 'user-1',
      ocr_raw_text: null,
      active: true,
      uploaded_at: new Date('2026-10-01T00:00:00.000Z'),
      upload_status: 'PENDING_UPLOAD',
      staging_key: 'batches/batch-1/staging/file-1.pdf',
      object_key: null,
      size_bytes: BigInt(2_048_576),
      confirmed_at: null,
      jurisdiction: 'CAMPO_LOCAL',
    });
    const batchWithFile = () => ({
      batch_id: 'batch-1',
      user_id: 'user-1',
      status: 'DRAFT',
      revision: 0,
      files: [presignedFile()],
      items: [],
      events: [],
    });

    function expectJsonSafeFile(result: { files: Array<Record<string, any>> }) {
      const json = JSON.parse(JSON.stringify(result));
      expect(json.files).toHaveLength(1);
      expect(json.files[0]).toMatchObject({
        file_id: 'file-1',
        batch_id: 'batch-1',
        file_url: 'batches/batch-1/staging/file-1.pdf',
        file_name: 'cert.pdf',
        file_type: 'application/pdf',
        upload_status: 'PENDING_UPLOAD',
        size_bytes: 2_048_576,
        jurisdiction: 'CAMPO_LOCAL',
      });
      expect(json.files[0]).not.toHaveProperty('staging_key');
    }

    it('getBatch serializes a presigned file size as a number', async () => {
      tx.certificate_bulk_import_batches.findFirst.mockResolvedValue(
        batchWithFile(),
      );

      const result = await service.getBatch('user-1', 'batch-1');

      expectJsonSafeFile(result);
    });

    it('createDraft serializes file sizes as numbers', async () => {
      tx.certificate_bulk_import_batches.create.mockResolvedValue(
        batchWithFile(),
      );

      const result = await service.createDraft('user-1', {});

      expectJsonSafeFile(result);
    });

    it('submit serializes file sizes as numbers', async () => {
      tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
        batch_id: 'batch-1',
        user_id: 'user-1',
        status: 'DRAFT',
      });
      tx.certificate_bulk_import_items.findMany.mockResolvedValue([]);
      tx.certificate_bulk_import_items.updateMany.mockResolvedValue({
        count: 1,
      });
      tx.certificate_bulk_import_batches.update.mockResolvedValue({
        ...batchWithFile(),
        status: 'SUBMITTED',
      });

      const result = await service.submit('user-1', 'batch-1');

      expectJsonSafeFile(result);
    });

    it('processOcr serializes file sizes as numbers when it returns the batch', async () => {
      const queue = {
        add: jest.fn().mockResolvedValue({ id: 'job-1' }),
        getJob: jest.fn().mockResolvedValue(undefined),
      };
      const queued = new CertificateBulkImportsService(
        prisma as never,
        ocrProvider,
        queue,
        instructors as never,
      );
      tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
        ...batchWithFile(),
        files: [
          {
            ...presignedFile(),
            upload_status: 'CONFIRMED',
            object_key: 'batches/batch-1/sealed/file-1.pdf',
          },
        ],
      });

      const result = await queued.processOcr('user-1', 'batch-1');

      const json = JSON.parse(JSON.stringify(result));
      expect(json.files[0].size_bytes).toBe(2_048_576);
      expect(json.files[0]).not.toHaveProperty('staging_key');
    });

    it('keeps the file size null when the row has none', async () => {
      tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
        ...batchWithFile(),
        files: [{ ...presignedFile(), size_bytes: null }],
      });

      const result = await service.getBatch('user-1', 'batch-1');

      expect(JSON.parse(JSON.stringify(result)).files[0].size_bytes).toBeNull();
    });
  });

  function sameYearPending() {
    tx.enrollments.findMany.mockResolvedValue([
      {
        enrollment_id: 40,
        ecclesiastical_year_id: 2026,
        record_kind: 'OPERATIONAL',
      },
    ]);
    tx.investiture_authorization_people.findMany.mockResolvedValue([
      {
        person_id: 'person-pedro',
        enrollment_id: 40,
        request: { ecclesiastical_year_id: 2026 },
        enrollment: {
          ecclesiastical_year_id: 2026,
          record_kind: 'OPERATIONAL',
        },
      },
    ]);
  }

  it('C1-H1 warns when the certificate year is the request year of a multi-year enrollment', async () => {
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-1',
      status: 'DRAFT',
      revision: 0,
    });
    tx.certificate_bulk_import_items.findFirst.mockResolvedValue({
      item_id: 'item-1',
      status: 'NEEDS_REVIEW',
      revision: 0,
      item_type: CertificateBulkImportItemType.CLASS,
      class_id: 4,
    });
    tx.ecclesiastical_years.findMany.mockResolvedValue([
      {
        year_id: 2026,
        start_date: new Date('2026-01-01T00:00:00.000Z'),
        end_date: new Date('2026-12-31T00:00:00.000Z'),
        active: true,
      },
    ]);
    tx.enrollments.findMany.mockResolvedValue([
      {
        enrollment_id: 40,
        ecclesiastical_year_id: 2025,
        record_kind: 'OPERATIONAL',
      },
    ]);
    tx.investiture_authorization_people.findMany.mockResolvedValue([
      {
        person_id: 'person-pedro',
        enrollment_id: 40,
        request: { ecclesiastical_year_id: 2026 },
        enrollment: {
          ecclesiastical_year_id: 2025,
          record_kind: 'OPERATIONAL',
        },
      },
    ]);

    await expect(
      service.updateItem('user-1', 'batch-1', 'item-1', {
        item_type: CertificateBulkImportItemType.CLASS,
        class_id: 4,
        completed_at: '2026-04-12',
        mark_as_ready: true,
        expected_revision: 0,
      }),
    ).rejects.toMatchObject({
      code: 'CERTIFICATE_IMPORT_AUTHORIZATION_PENDING',
    });
  });

  it('C-1 warns before marking a same-year certificate ready', async () => {
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-1',
      status: 'DRAFT',
      revision: 0,
    });
    tx.certificate_bulk_import_items.findFirst.mockResolvedValue({
      item_id: 'item-1',
      status: 'NEEDS_REVIEW',
      revision: 0,
      item_type: CertificateBulkImportItemType.CLASS,
      class_id: 4,
    });
    sameYearPending();

    await expect(
      service.updateItem('user-1', 'batch-1', 'item-1', {
        item_type: CertificateBulkImportItemType.CLASS,
        class_id: 4,
        completed_at: '2026-04-12',
        mark_as_ready: true,
        expected_revision: 0,
      }),
    ).rejects.toMatchObject({
      code: 'CERTIFICATE_IMPORT_AUTHORIZATION_PENDING',
    });
    expect(tx.certificate_bulk_import_items.update).not.toHaveBeenCalled();
  });

  it('C-1 warns before submitting a same-year certificate', async () => {
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-1',
      status: 'DRAFT',
      revision: 1,
    });
    tx.certificate_bulk_import_items.findMany.mockImplementation(
      async (args: {
        where?: { status?: { in?: string[] }; item_type?: string };
      }) => {
        if (args.where?.status?.in) {
          return [
            {
              class_id: 4,
              completed_at: new Date('2026-04-12T00:00:00.000Z'),
            },
          ];
        }
        if (args.where?.item_type === CertificateBulkImportItemType.CLASS) {
          return [{ item_id: 'item-1', class: { asset_code: 'CQ-01' } }];
        }
        return [];
      },
    );
    sameYearPending();

    await expect(service.submit('user-1', 'batch-1')).rejects.toMatchObject({
      code: 'CERTIFICATE_IMPORT_AUTHORIZATION_PENDING',
    });
    expect(tx.certificate_bulk_import_items.updateMany).not.toHaveBeenCalled();
  });

  it('C-1 warns before resubmitting a same-year certificate', async () => {
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-1',
      status: 'NEEDS_CORRECTION',
    });
    tx.certificate_bulk_import_items.findFirst.mockResolvedValue({
      item_id: 'item-1',
      status: 'REJECTED',
      item_type: CertificateBulkImportItemType.CLASS,
      class_id: 4,
    });
    sameYearPending();

    await expect(
      service.resubmitItem('user-1', 'batch-1', 'item-1', {
        item_type: CertificateBulkImportItemType.CLASS,
        class_id: 4,
        completed_at: '2026-04-12',
        mark_as_ready: true,
      }),
    ).rejects.toMatchObject({
      code: 'CERTIFICATE_IMPORT_AUTHORIZATION_PENDING',
    });
    expect(tx.certificate_bulk_import_items.update).not.toHaveBeenCalled();
  });

  it('BC-9 keeps a valid ready item and sends an invalid age to review', async () => {
    tx.certificate_bulk_import_batches.create.mockResolvedValue({
      batch_id: 'batch-1',
      status: 'DRAFT',
      user_id: 'user-1',
    });
    tx.certificate_bulk_import_items.findMany.mockResolvedValue([
      {
        item_id: 'item-valid',
        item_type: 'CLASS',
        class_id: 4,
        completed_at: new Date('2026-06-01T00:00:00.000Z'),
        status: 'READY',
      },
    ]);
    await service.createDraft('user-1', {
      items: [
        {
          item_type: CertificateBulkImportItemType.CLASS,
          class_id: 4,
          completed_at: '2026-06-01',
          mark_as_ready: true,
        },
      ],
    });
    expect(tx.certificate_bulk_import_items.update).not.toHaveBeenCalled();

    tx.certificate_bulk_import_items.update.mockClear();
    tx.users.findUnique.mockResolvedValue({
      birthday: new Date('2018-01-01T00:00:00.000Z'),
    });
    tx.certificate_bulk_import_items.findMany.mockResolvedValue([
      {
        item_id: 'item-young',
        item_type: 'CLASS',
        class_id: 4,
        completed_at: new Date('2026-06-01T00:00:00.000Z'),
        status: 'READY',
      },
    ]);
    await service.createDraft('user-1', {
      items: [
        {
          item_type: CertificateBulkImportItemType.CLASS,
          class_id: 4,
          completed_at: '2026-06-01',
          mark_as_ready: true,
        },
      ],
    });
    expect(tx.certificate_bulk_import_items.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { item_id: 'item-young' },
        data: expect.objectContaining({ status: 'NEEDS_REVIEW' }),
      }),
    );
  });

  it('BCR-9 sends a ready item with a future completed_at to review on draft creation', async () => {
    tx.certificate_bulk_import_batches.create.mockResolvedValue({
      batch_id: 'batch-1',
      status: 'DRAFT',
      user_id: 'user-1',
    });
    const future = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000);
    tx.certificate_bulk_import_items.findMany.mockResolvedValue([
      {
        item_id: 'item-future',
        item_type: 'CLASS',
        class_id: 4,
        completed_at: future,
        status: 'READY',
      },
    ]);

    await service.createDraft('user-1', {
      items: [
        {
          item_type: CertificateBulkImportItemType.CLASS,
          class_id: 4,
          completed_at: future.toISOString().slice(0, 10),
          mark_as_ready: true,
        },
      ],
    });

    expect(tx.certificate_bulk_import_items.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { item_id: 'item-future' },
        data: expect.objectContaining({
          status: 'NEEDS_REVIEW',
          rejection_reason: 'CERTIFICATE_IMPORT_DATE_IN_FUTURE',
        }),
      }),
    );
  });

  it('BCR-9 sends an added ready item with a future completed_at to review', async () => {
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-1',
      status: 'DRAFT',
      revision: 0,
    });
    tx.certificate_bulk_import_items.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        item_id: 'item-new',
        ...data,
      }),
    );
    const future = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

    const item = await service.addItem('user-1', 'batch-1', {
      item_type: CertificateBulkImportItemType.CLASS,
      class_id: 4,
      completed_at: future,
      mark_as_ready: true,
    });

    expect(item).toMatchObject({
      status: 'NEEDS_REVIEW',
      rejection_reason: 'CERTIFICATE_IMPORT_DATE_IN_FUTURE',
    });
  });

  it('BCR33-N3 sends a ready item with an invalid catalog to review on draft creation instead of failing the batch', async () => {
    tx.certificate_bulk_import_batches.create.mockResolvedValue({
      batch_id: 'batch-1',
      status: 'DRAFT',
      user_id: 'user-1',
    });
    tx.honors.findUnique.mockResolvedValue({ active: false });
    tx.certificate_bulk_import_items.findMany.mockResolvedValue([
      {
        item_id: 'item-honor',
        item_type: 'HONOR',
        honor_id: 99,
        completed_at: new Date('2026-06-01T00:00:00.000Z'),
        status: 'READY',
      },
    ]);

    await expect(
      service.createDraft('user-1', {
        items: [
          {
            item_type: CertificateBulkImportItemType.HONOR,
            honor_id: 99,
            completed_at: '2026-06-01',
            mark_as_ready: true,
          },
        ],
      }),
    ).resolves.toBeDefined();

    expect(tx.certificate_bulk_import_items.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { item_id: 'item-honor' },
        data: expect.objectContaining({
          status: 'NEEDS_REVIEW',
          rejection_reason: 'CERTIFICATE_IMPORT_CATALOG_NOT_FOUND',
        }),
      }),
    );
  });

  it('BCR33-N3 adds a ready item with an unknown class as NEEDS_REVIEW with the catalog code', async () => {
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-1',
      status: 'DRAFT',
      revision: 0,
    });
    tx.classes.findUnique.mockResolvedValue(null);
    tx.certificate_bulk_import_items.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        item_id: 'item-new',
        ...data,
      }),
    );

    const item = await service.addItem('user-1', 'batch-1', {
      item_type: CertificateBulkImportItemType.CLASS,
      class_id: 404,
      completed_at: '2026-06-01',
      mark_as_ready: true,
    });

    expect(item).toMatchObject({
      status: 'NEEDS_REVIEW',
      rejection_reason: 'CERTIFICATE_IMPORT_CATALOG_NOT_FOUND',
    });
  });

  it('BCR33-N5 documents that a future date is born NEEDS_REVIEW on creation but is a 400 on updateItem', async () => {
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-1',
      status: 'DRAFT',
      revision: 0,
    });
    tx.certificate_bulk_import_items.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        item_id: 'item-new',
        ...data,
      }),
    );
    const future = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

    const created = await service.addItem('user-1', 'batch-1', {
      item_type: CertificateBulkImportItemType.CLASS,
      class_id: 4,
      completed_at: future,
      mark_as_ready: false,
    });
    expect(created).toMatchObject({
      status: 'NEEDS_REVIEW',
      rejection_reason: 'CERTIFICATE_IMPORT_DATE_IN_FUTURE',
    });

    tx.certificate_bulk_import_items.findFirst.mockResolvedValue({
      item_id: 'item-1',
      batch_id: 'batch-1',
      item_type: 'CLASS',
      class_id: 4,
      completed_at: new Date('2026-06-01T00:00:00.000Z'),
      status: 'NEEDS_REVIEW',
      revision: 0,
    });
    await expect(
      service.updateItem('user-1', 'batch-1', 'item-1', {
        completed_at: future,
        mark_as_ready: false,
      }),
    ).rejects.toThrow('CERTIFICATE_IMPORT_DATE_IN_FUTURE');
  });

  it('BCR33-N3 keeps updateItem mark_as_ready returning 400 for an invalid catalog', async () => {
    tx.certificate_bulk_import_batches.findFirst.mockResolvedValue({
      batch_id: 'batch-1',
      user_id: 'user-1',
      status: 'DRAFT',
      revision: 0,
    });
    tx.certificate_bulk_import_items.findFirst.mockResolvedValue({
      item_id: 'item-1',
      batch_id: 'batch-1',
      item_type: 'HONOR',
      honor_id: 99,
      detected_name: 'Nudos',
      completed_at: new Date('2026-06-01T00:00:00.000Z'),
      status: 'NEEDS_REVIEW',
      revision: 0,
    });
    tx.honors.findUnique.mockResolvedValue({ active: false });

    await expect(
      service.updateItem('user-1', 'batch-1', 'item-1', {
        item_type: CertificateBulkImportItemType.HONOR,
        honor_id: 99,
        completed_at: '2026-06-01',
        mark_as_ready: true,
      }),
    ).rejects.toMatchObject({
      message: 'CERTIFICATE_IMPORT_CATALOG_NOT_FOUND',
    });
    expect(tx.certificate_bulk_import_items.update).not.toHaveBeenCalled();
  });

  it('BCR-9 keeps a ready item with a past completed_at as READY on creation', async () => {
    tx.certificate_bulk_import_batches.create.mockResolvedValue({
      batch_id: 'batch-1',
      status: 'DRAFT',
      user_id: 'user-1',
    });
    tx.certificate_bulk_import_items.findMany.mockResolvedValue([
      {
        item_id: 'item-past',
        item_type: 'CLASS',
        class_id: 4,
        completed_at: new Date('2026-06-01T00:00:00.000Z'),
        status: 'READY',
      },
    ]);

    await service.createDraft('user-1', {
      items: [
        {
          item_type: CertificateBulkImportItemType.CLASS,
          class_id: 4,
          completed_at: '2026-06-01',
          mark_as_ready: true,
        },
      ],
    });

    expect(tx.certificate_bulk_import_items.update).not.toHaveBeenCalled();
  });
});
