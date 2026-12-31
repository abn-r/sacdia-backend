import { AdminCertificateBulkImportsService } from './admin-certificate-bulk-imports.service';

const t = (iso: string) => new Date(iso);

describe('AdminCertificateBulkImportsService detail and decisions', () => {
  const prisma = {
    users: { findUnique: jest.fn() },
    users_pr: { findMany: jest.fn() },
    club_role_assignments: { findMany: jest.fn() },
    certificate_bulk_import_batches: {
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    certificate_bulk_import_items: {
      findFirst: jest.fn(),
      updateMany: jest.fn(),
    },
    certificate_bulk_import_item_events: { create: jest.fn() },
    users_honors: { findMany: jest.fn() },
    $transaction: jest.fn(),
  };
  const application = { approveItem: jest.fn(), resolveBatchStatus: jest.fn() };
  const yearResolver = { blockersForItems: jest.fn() };
  const notifier = { afterDecision: jest.fn() };
  let service: AdminCertificateBulkImportsService;

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.$transaction.mockImplementation(
      async (callback: (client: typeof prisma) => unknown) => callback(prisma),
    );
    prisma.users.findUnique.mockResolvedValue({
      local_field_id: null,
      users_roles: [{ roles: { role_name: 'super-admin' } }],
    });
    prisma.users_pr.findMany.mockResolvedValue([]);
    prisma.club_role_assignments.findMany.mockResolvedValue([]);
    prisma.users_honors.findMany.mockResolvedValue([]);
    yearResolver.blockersForItems.mockResolvedValue(new Map());
    service = new AdminCertificateBulkImportsService(
      prisma as never,
      application as never,
      yearResolver as never,
      null,
      notifier as never,
    );
  });

  describe('getDetail additions', () => {
    const reviewer = {
      user_id: 'r-1',
      name: 'Rosa',
      paternal_last_name: 'Paz',
    };
    const found = () => ({
      batch_id: 'b-1',
      user_id: 'u-1',
      local_field_id: 1,
      local_field: { local_field_id: 1, name: 'Campo Valle Alto' },
      files: [],
      items: [
        {
          item_id: 'i-1',
          item_type: 'HONOR',
          status: 'APPROVED',
          honor_id: 1,
          reviewed_by: reviewer,
          class: null,
          honor: null,
        },
        {
          item_id: 'i-2',
          item_type: 'HONOR',
          status: 'RESUBMITTED',
          honor_id: 2,
          reviewed_by: null,
          class: null,
          honor: null,
        },
        {
          item_id: 'i-3',
          item_type: 'CLASS',
          status: 'SUBMITTED',
          class_id: 9,
          reviewed_by: null,
          honor: null,
          class: { class_id: 9, asset_code: 'GM-02', name: 'GM' },
        },
        {
          item_id: 'i-4',
          item_type: 'CLASS',
          status: 'SUBMITTED',
          class_id: 10,
          reviewed_by: null,
          honor: null,
          class: { class_id: 10, asset_code: 'GM-03', name: 'GM' },
        },
      ],
      events: [
        {
          item_id: 'i-1',
          action: 'ITEM_APPROVED',
          comment: 'Primera',
          payload: null,
          created_at: t('2026-12-01T10:00:00Z'),
          performed_by: reviewer,
        },
        {
          item_id: 'i-1',
          action: 'ITEM_APPROVED',
          comment: 'Aprobado, bien hecho',
          payload: null,
          created_at: t('2026-12-02T10:00:00Z'),
          performed_by: reviewer,
        },
        {
          item_id: 'i-2',
          action: 'ITEM_REJECTED',
          comment: 'Fecha ilegible',
          payload: null,
          created_at: t('2026-12-03T10:00:00Z'),
          performed_by: reviewer,
        },
        {
          item_id: 'i-2',
          action: 'ITEM_RESUBMITTED',
          comment: null,
          payload: {
            changed_fields: ['completed_at'],
            previous: { completed_at: '2026-01-01' },
          },
          created_at: t('2026-12-04T10:00:00Z'),
          performed_by: null,
        },
        {
          item_id: 'i-3',
          action: 'ITEM_REJECTED',
          comment: 'institucional',
          payload: null,
          created_at: t('2026-12-04T11:00:00Z'),
          performed_by: reviewer,
        },
      ],
    });

    it('adds local_field, member_club, institutional_item_count, people and decision history', async () => {
      prisma.certificate_bulk_import_batches.findFirst.mockResolvedValue(
        found(),
      );
      prisma.club_role_assignments.findMany.mockResolvedValue([
        {
          assignment_id: 'a-1',
          user_id: 'u-1',
          club_section_id: 3,
          club_sections: {
            club_type_id: 2,
            club_types: { club_type_id: 2, name: 'Conquistadores' },
            clubs: { club_id: 1, name: 'Club Orión' },
          },
        },
      ]);

      const detail: any = await service.getDetail('r-1', 'b-1');

      expect(detail.local_field).toEqual({
        local_field_id: 1,
        name: 'Campo Valle Alto',
      });
      expect(detail.member_club).toMatchObject({
        club_name: 'Club Orión',
        club_section_id: 3,
      });
      expect(detail.institutional_item_count).toBe(2);
      expect(detail.items.map((i: any) => i.item_id)).toEqual(['i-1', 'i-2']);
      expect(detail.events[0].performed_by).toEqual({
        user_id: 'r-1',
        name: 'Rosa Paz',
      });
      expect(detail.events[3].performed_by).toBeNull();
      // events of hidden institutional rows stay hidden
      expect(detail.events.map((e: any) => e.item_id)).not.toContain('i-3');

      const [approved, resubmitted] = detail.items;
      expect(approved.reviewed_by).toEqual({
        user_id: 'r-1',
        name: 'Rosa Paz',
      });
      expect(approved.approval_comment).toBe('Aprobado, bien hecho');
      expect(approved.last_correction).toBeNull();
      expect(resubmitted.reviewed_by).toBeNull();
      expect(resubmitted.approval_comment).toBeNull();
      expect(resubmitted.last_correction).toEqual({
        at: t('2026-12-04T10:00:00Z'),
        changed_fields: ['completed_at'],
        previous: { completed_at: '2026-01-01' },
        previous_reason: 'Fecha ilegible',
      });
    });

    it('old ITEM_RESUBMITTED events without previous give previous null', async () => {
      const batch = found();
      batch.events[3].payload = { changed_fields: ['completed_at'] } as never;
      prisma.certificate_bulk_import_batches.findFirst.mockResolvedValue(batch);

      const detail: any = await service.getDetail('r-1', 'b-1');

      expect(detail.items[1].last_correction.previous).toBeNull();
    });

    it('member_club is null when the member has no assignment', async () => {
      prisma.certificate_bulk_import_batches.findFirst.mockResolvedValue(
        found(),
      );
      const detail: any = await service.getDetail('r-1', 'b-1');
      expect(detail.member_club).toBeNull();
    });
  });

  describe('notifying the member', () => {
    it('approveItem calls the notifier after the application service succeeds', async () => {
      prisma.certificate_bulk_import_batches.findFirst.mockResolvedValue({
        batch_id: 'b-1',
        local_field_id: 1,
        items: [{ item_id: 'i-1', class: null }],
      });
      application.approveItem.mockResolvedValue({ item_id: 'i-1' });

      await service.approveItem('r-1', 'b-1', 'i-1', { comment: 'ok' });

      expect(notifier.afterDecision).toHaveBeenCalledWith('b-1', 'approved');
    });

    it('approveItem does not notify when the approval fails', async () => {
      prisma.certificate_bulk_import_batches.findFirst.mockResolvedValue({
        batch_id: 'b-1',
        local_field_id: 1,
        items: [{ item_id: 'i-1', class: null }],
      });
      application.approveItem.mockRejectedValue(new Error('blocked'));

      await expect(
        service.approveItem('r-1', 'b-1', 'i-1', {}),
      ).rejects.toThrow('blocked');
      expect(notifier.afterDecision).not.toHaveBeenCalled();
    });

    it('rejectItem notifies with title and reason once the transaction committed', async () => {
      prisma.certificate_bulk_import_batches.findFirst.mockResolvedValue({
        batch_id: 'b-1',
        local_field_id: 1,
      });
      prisma.certificate_bulk_import_items.findFirst.mockResolvedValue({
        item_id: 'i-1',
        honor: { name: 'Nudos' },
        class: null,
      });
      prisma.certificate_bulk_import_items.updateMany.mockResolvedValue({
        count: 1,
      });
      application.resolveBatchStatus.mockResolvedValue('NEEDS_CORRECTION');
      let committed = false;
      prisma.$transaction.mockImplementation(async (cb: any) => {
        const result = await cb(prisma);
        committed = true;
        return result;
      });
      notifier.afterDecision.mockImplementation(async () => {
        expect(committed).toBe(true);
      });

      const result = await service.rejectItem('r-1', 'b-1', 'i-1', {
        reason: 'Fecha ilegible',
      });

      expect(result).toMatchObject({ item_id: 'i-1', status: 'REJECTED' });
      expect(notifier.afterDecision).toHaveBeenCalledWith('b-1', 'rejected', {
        title: 'Nudos',
        reason: 'Fecha ilegible',
      });
    });

    it('rejectItem does not notify when the item is not reviewable', async () => {
      prisma.certificate_bulk_import_batches.findFirst.mockResolvedValue({
        batch_id: 'b-1',
        local_field_id: 1,
      });
      prisma.certificate_bulk_import_items.findFirst.mockResolvedValue(null);

      await expect(
        service.rejectItem('r-1', 'b-1', 'i-1', { reason: 'x' }),
      ).rejects.toThrow('CERTIFICATE_IMPORT_ITEM_NOT_FOUND');
      expect(notifier.afterDecision).not.toHaveBeenCalled();
    });
  });
});
