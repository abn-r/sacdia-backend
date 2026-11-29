import { createHash } from 'node:crypto';
import {
  REGISTRATION_AGE_BLOCK_TTL_MS,
  RegistrationAgeBlockService,
} from './registration-age-block.service';

describe('RegistrationAgeBlockService', () => {
  const store = new Map<string, unknown>();
  const cache = {
    get: jest.fn((k: string) => Promise.resolve(store.get(k))),
    set: jest.fn((k: string, v: unknown) => {
      store.set(k, v);
      return Promise.resolve();
    }),
  };
  let service: RegistrationAgeBlockService;
  const keyFor = (email: string) =>
    `auth:reg-age-block:v1:${createHash('sha256').update(email).digest('hex')}`;

  beforeEach(() => {
    store.clear();
    jest.clearAllMocks();
    service = new RegistrationAgeBlockService(cache as never);
  });

  it('has a 24 h TTL', () => {
    expect(REGISTRATION_AGE_BLOCK_TTL_MS).toBe(24 * 60 * 60 * 1000);
  });

  it('blocks on a hashed, case-folded key and never stores the raw email', async () => {
    await service.block('  Ana@Example.COM ');
    expect(cache.set).toHaveBeenCalledWith(
      keyFor('ana@example.com'),
      1,
      REGISTRATION_AGE_BLOCK_TTL_MS,
    );
    expect(cache.set.mock.calls[0][0]).not.toContain('ana');
    expect(await service.isBlocked('ANA@example.com')).toBe(true);
    expect(await service.isBlocked('other@example.com')).toBe(false);
  });

  it.each([null, undefined, '', '   '])('ignores empty email %p', async (e) => {
    await service.block(e);
    expect(cache.set).not.toHaveBeenCalled();
    expect(await service.isBlocked(e)).toBe(false);
    expect(cache.get).not.toHaveBeenCalled();
  });

  it('fails open when the cache throws', async () => {
    cache.get.mockRejectedValueOnce(new Error('redis down'));
    cache.set.mockRejectedValueOnce(new Error('redis down'));
    await expect(service.isBlocked('a@b.com')).resolves.toBe(false);
    await expect(service.block('a@b.com')).resolves.toBeUndefined();
  });
});
