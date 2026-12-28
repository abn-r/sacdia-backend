import { NotificationCategorySettingsService } from './notification-category-settings.service';
import { NOTIFICATION_CATEGORIES } from './notification-categories.constants';
import { applicationClientStub } from '../common/reference-data/reference-memory.testing';

describe('NotificationCategorySettingsService memory', () => {
  const build = (transaction: jest.Mock) => {
    const findUnique = jest.fn().mockResolvedValue({ config_value: '{}' });
    const service = new NotificationCategorySettingsService(
      applicationClientStub({
        system_config: { findUnique },
        $transaction: transaction,
      }),
    );
    const update = () =>
      service.updateCategorySetting(NOTIFICATION_CATEGORIES[0], {
        mobileEnabled: false,
      });
    return { service, findUnique, update };
  };

  it('forgets the settings after a committed update', async () => {
    const { service, findUnique, update } = build(
      jest.fn((write: (tx: unknown) => Promise<unknown>) =>
        write({
          system_config: {
            findUnique: jest.fn().mockResolvedValue(null),
            upsert: jest.fn(),
          },
        }),
      ),
    );
    await service.getSettingsMap();
    await service.getSettingsMap();
    expect(findUnique).toHaveBeenCalledTimes(1);

    await update();
    await service.getSettingsMap();
    expect(findUnique).toHaveBeenCalledTimes(2);
  });

  it('keeps them when the update fails', async () => {
    const { service, findUnique, update } = build(
      jest.fn().mockRejectedValue(new Error('rolled back')),
    );
    await service.getSettingsMap();

    await expect(update()).rejects.toThrow('rolled back');
    await service.getSettingsMap();
    expect(findUnique).toHaveBeenCalledTimes(1);
  });
});
