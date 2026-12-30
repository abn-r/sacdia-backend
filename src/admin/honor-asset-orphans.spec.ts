import {
  findOrphanHonorAssets,
  HONOR_ASSET_ORPHAN_MIN_AGE_MS,
  type StoredObject,
} from './honor-asset-orphans';

const now = new Date('2026-11-26T12:00:00.000Z');
const hoursAgo = (hours: number) =>
  new Date(now.getTime() - hours * 60 * 60 * 1000);
const object = (key: string, lastModified: Date | null): StoredObject => ({
  key,
  lastModified,
  size: 1024,
});

describe('findOrphanHonorAssets', () => {
  it('returns unreferenced uploads older than a day', () => {
    const old = object('honors/admin-uploads/a.png', hoursAgo(30));

    expect(findOrphanHonorAssets([old], [], now)).toEqual([old]);
  });

  it('keeps uploads an honor references', () => {
    const saved = object('honors/admin-uploads/b.png', hoursAgo(300));

    expect(
      findOrphanHonorAssets(
        [saved],
        [`https://pub-abc.r2.dev/${saved.key}`],
        now,
      ),
    ).toEqual([]);
  });

  it.each([
    'https://pub-abc.r2.dev/honors/admin-uploads/b.png',
    'https://cdn.example.org/honors/admin-uploads/b.png',
    'honors/admin-uploads/b.png',
  ])('recognizes a reference whatever its public domain: %s', (stored) => {
    const saved = object('honors/admin-uploads/b.png', hoursAgo(300));

    expect(findOrphanHonorAssets([saved], [null, stored], now)).toEqual([]);
  });

  it('never returns objects outside the admin uploads prefix', () => {
    const imported = object('honors/adventurers/e.png', hoursAgo(300));

    expect(findOrphanHonorAssets([imported], [], now)).toEqual([]);
  });

  it('keeps recent uploads, whose form may still be open', () => {
    const recent = object('honors/admin-uploads/c.png', hoursAgo(2));

    expect(findOrphanHonorAssets([recent], [], now)).toEqual([]);
  });

  it('keeps objects without a modification date', () => {
    expect(
      findOrphanHonorAssets(
        [object('honors/admin-uploads/d.png', null)],
        [],
        now,
      ),
    ).toEqual([]);
  });

  it('uses a one day minimum age by default', () => {
    expect(HONOR_ASSET_ORPHAN_MIN_AGE_MS).toBe(24 * 60 * 60 * 1000);
  });
});
