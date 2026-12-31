import { InsuranceCoverageService } from './insurance-coverage.service';
import { applicationClientStub } from '../common/reference-data/reference-memory.testing';
import { photoStorageStub } from '../common/testing/member-photo-storage.testing';

const delegates = () => ({
  insurance_cycle_configs: {
    findMany: jest.fn().mockResolvedValue([{ insurance_cycle_config_id: 1 }]),
  },
  field_payment_order_lines: { findMany: jest.fn().mockResolvedValue([]) },
});

describe('InsuranceCoverageService reference reads', () => {
  it('remembers the cycles of a year but reads them live in a transaction', async () => {
    const app = delegates();
    const tx = delegates();
    const prisma = applicationClientStub(app);
    const service = new InsuranceCoverageService(
      prisma,
      photoStorageStub() as never,
    );

    await service.findLiveOrderLines(prisma, 2026, ['u']);
    await service.findLiveOrderLines(prisma, 2026, ['u']);
    await service.findLiveOrderLines(tx as never, 2026, ['u']);
    await service.findLiveOrderLines(tx as never, 2026, ['u']);

    expect(app.insurance_cycle_configs.findMany).toHaveBeenCalledTimes(1);
    expect(tx.insurance_cycle_configs.findMany).toHaveBeenCalledTimes(2);
  });
});
