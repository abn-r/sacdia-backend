import { Logger } from '@nestjs/common';
import { StorageBucketAlias } from './file-storage.service';
import {
  MEMBER_PHOTO_URL_TTL_SECONDS,
  signMemberPhoto,
  withSignedPhoto,
} from './member-photo';

const STORED = 'https://photos.example.test/user-profiles/photo-u1.jpg';
const SIGNED = 'https://signed.example.test/photo-u1.jpg?sig=abc';

describe('member photo', () => {
  const storage = { getSignedDownloadUrl: jest.fn() };

  beforeEach(() => {
    storage.getSignedDownloadUrl.mockReset().mockResolvedValue(SIGNED);
  });

  afterEach(() => jest.restoreAllMocks());

  describe('signMemberPhoto', () => {
    it.each([null, undefined, ''])(
      'returns null for %p without calling storage',
      async (value) => {
        await expect(signMemberPhoto(storage, value)).resolves.toBeNull();
        expect(storage.getSignedDownloadUrl).not.toHaveBeenCalled();
      },
    );

    it('signs in the user profiles bucket for 15 minutes', async () => {
      await expect(signMemberPhoto(storage, STORED)).resolves.toBe(SIGNED);
      expect(MEMBER_PHOTO_URL_TTL_SECONDS).toBe(900);
      expect(storage.getSignedDownloadUrl).toHaveBeenCalledWith(
        StorageBucketAlias.USER_PROFILES,
        STORED,
        { expiresInSeconds: 900 },
      );
    });

    it('returns null and never logs the stored value when signing fails', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      storage.getSignedDownloadUrl.mockRejectedValue(new Error('R2 down'));

      await expect(signMemberPhoto(storage, STORED)).resolves.toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(STORED);
    });
  });

  describe('withSignedPhoto', () => {
    it.each([null, undefined])('passes %p through', async (user) => {
      await expect(withSignedPhoto(storage, user)).resolves.toBe(user);
      expect(storage.getSignedDownloadUrl).not.toHaveBeenCalled();
    });

    it('returns a signed copy and leaves its input untouched', async () => {
      const user = { user_id: 'u1', user_image: STORED };

      await expect(withSignedPhoto(storage, user)).resolves.toEqual({
        user_id: 'u1',
        user_image: SIGNED,
      });
      expect(user).toEqual({ user_id: 'u1', user_image: STORED });
    });
  });
});
