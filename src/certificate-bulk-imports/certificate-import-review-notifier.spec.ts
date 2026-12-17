import { CertificateImportReviewNotifier } from './certificate-import-review-notifier';

const batch = (...statuses: string[]) => ({
  user_id: 'member-1',
  items: statuses.map((status) => ({ status })),
});

describe('CertificateImportReviewNotifier', () => {
  const prisma = {
    certificate_bulk_import_batches: { findFirst: jest.fn() },
  };
  const notifications = { notifySafe: jest.fn() };
  let notifier: CertificateImportReviewNotifier;

  beforeEach(() => {
    jest.resetAllMocks();
    notifications.notifySafe.mockResolvedValue(undefined);
    notifier = new CertificateImportReviewNotifier(
      prisma as never,
      notifications as never,
    );
  });

  const data = (action: string) => ({
    type: 'certificate_import',
    entity_id: 'b-1',
    action,
    route: '/certificate-import/b-1/status',
  });

  it('sends one summary when nothing is left to decide', async () => {
    prisma.certificate_bulk_import_batches.findFirst.mockResolvedValue(
      batch('APPROVED', 'APPROVED', 'REJECTED'),
    );
    await notifier.afterDecision('b-1', 'approved');
    expect(notifications.notifySafe).toHaveBeenCalledWith(
      'member-1',
      'Revisamos tus certificados',
      '2 aprobados y 1 para corregir.',
      data('batch_reviewed'),
      'certificate-imports:reviewed',
    );
  });

  it('omits the part that is 0 and uses the singular', async () => {
    prisma.certificate_bulk_import_batches.findFirst.mockResolvedValue(
      batch('APPROVED'),
    );
    await notifier.afterDecision('b-1', 'approved');
    expect(notifications.notifySafe.mock.calls[0][2]).toBe('1 aprobado.');

    prisma.certificate_bulk_import_batches.findFirst.mockResolvedValue(
      batch('REJECTED', 'REJECTED'),
    );
    await notifier.afterDecision('b-1', 'rejected', { title: 'X' });
    expect(notifications.notifySafe.mock.calls[1][2]).toBe('2 para corregir.');
  });

  it('a summary wins over the item notice when the last open row is rejected', async () => {
    prisma.certificate_bulk_import_batches.findFirst.mockResolvedValue(
      batch('APPROVED', 'REJECTED'),
    );
    await notifier.afterDecision('b-1', 'rejected', {
      title: 'Nudos',
      reason: 'Ilegible',
    });
    expect(notifications.notifySafe).toHaveBeenCalledTimes(1);
    expect(notifications.notifySafe.mock.calls[0][1]).toBe(
      'Revisamos tus certificados',
    );
  });

  it('sends the item notice on reject while rows remain open', async () => {
    prisma.certificate_bulk_import_batches.findFirst.mockResolvedValue(
      batch('SUBMITTED', 'REJECTED'),
    );
    await notifier.afterDecision('b-1', 'rejected', {
      title: 'Nudos',
      reason: 'Fecha ilegible',
    });
    expect(notifications.notifySafe).toHaveBeenCalledWith(
      'member-1',
      'Un certificado necesita corrección',
      'Nudos: Fecha ilegible',
      data('item_rejected'),
      'certificate-imports:reviewed',
    );
  });

  it('sends nothing on approve while rows remain open', async () => {
    prisma.certificate_bulk_import_batches.findFirst.mockResolvedValue(
      batch('APPROVED', 'RESUBMITTED'),
    );
    await notifier.afterDecision('b-1', 'approved');
    expect(notifications.notifySafe).not.toHaveBeenCalled();
  });

  it('an open institutional row (any active item) keeps the summary back', async () => {
    // GM-02/GM-03 rows are active items of the batch: they count as open.
    prisma.certificate_bulk_import_batches.findFirst.mockResolvedValue(
      batch('APPROVED', 'SUBMITTED'),
    );
    await notifier.afterDecision('b-1', 'approved');
    expect(notifications.notifySafe).not.toHaveBeenCalled();
    expect(
      prisma.certificate_bulk_import_batches.findFirst,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          items: { where: { active: true }, select: { status: true } },
        }),
      }),
    );
  });

  it('never throws', async () => {
    prisma.certificate_bulk_import_batches.findFirst.mockRejectedValue(
      new Error('db down'),
    );
    await expect(
      notifier.afterDecision('b-1', 'approved'),
    ).resolves.toBeUndefined();

    prisma.certificate_bulk_import_batches.findFirst.mockResolvedValue(
      batch('APPROVED'),
    );
    notifications.notifySafe.mockRejectedValue(new Error('push down'));
    await expect(
      notifier.afterDecision('b-1', 'approved'),
    ).resolves.toBeUndefined();
  });

  it('ignores a missing batch', async () => {
    prisma.certificate_bulk_import_batches.findFirst.mockResolvedValue(null);
    await notifier.afterDecision('b-1', 'approved');
    expect(notifications.notifySafe).not.toHaveBeenCalled();
  });
});
