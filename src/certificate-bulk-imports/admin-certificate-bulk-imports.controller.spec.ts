import { Test, TestingModule } from '@nestjs/testing';
import { AdminCertificateBulkImportsController } from './admin-certificate-bulk-imports.controller';
import { AdminCertificateBulkImportsService } from './admin-certificate-bulk-imports.service';
import { JwtAuthGuard, GlobalRolesGuard } from '../common/guards';

const service = {
  list: jest.fn(),
  getDetail: jest.fn(),
  approveItem: jest.fn(),
  rejectItem: jest.fn(),
};

const req = { user: { sub: 'reviewer-1' } } as any;

describe('AdminCertificateBulkImportsController', () => {
  let controller: AdminCertificateBulkImportsController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [AdminCertificateBulkImportsController],
      providers: [
        { provide: AdminCertificateBulkImportsService, useValue: service },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(GlobalRolesGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get(AdminCertificateBulkImportsController);
    jest.clearAllMocks();
  });

  it('lists batches of a tab for the authenticated reviewer', async () => {
    service.list.mockResolvedValue({ items: [], meta: {} });
    const query = { tab: 'member', page: 1, limit: 20 } as any;

    await controller.list(req, query);

    expect(service.list).toHaveBeenCalledWith('reviewer-1', query);
  });

  it('no longer routes the pending list nor batch-wide decisions', () => {
    expect((controller as any).listPending).toBeUndefined();
    expect((controller as any).approveBatch).toBeUndefined();
    expect((controller as any).rejectBatch).toBeUndefined();
    const paths = ['list', 'getDetail', 'approveItem', 'rejectItem'].map(
      (name) =>
        Reflect.getMetadata(
          'path',
          (AdminCertificateBulkImportsController.prototype as any)[name],
        ),
    );
    expect(paths).toEqual([
      '/',
      ':batchId',
      ':batchId/items/:itemId/approve',
      ':batchId/items/:itemId/reject',
    ]);
  });

  it('rejects an item with reason', async () => {
    service.rejectItem.mockResolvedValue({ status: 'REJECTED' });

    await controller.rejectItem(req, 'batch-1', 'item-1', {
      reason: 'ilegible',
    });

    expect(service.rejectItem).toHaveBeenCalledWith(
      'reviewer-1',
      'batch-1',
      'item-1',
      { reason: 'ilegible' },
    );
  });
});
