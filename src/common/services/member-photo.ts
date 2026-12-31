import { Logger } from '@nestjs/common';
import {
  StorageBucketAlias,
  type FileStorageService,
} from './file-storage.service';

/**
 * Longer than the panel keeps a list in memory (5 min fresh + 10 min unused),
 * so a photo that scrolls into view late still loads.
 */
export const MEMBER_PHOTO_URL_TTL_SECONDS = 15 * 60;

const logger = new Logger('MemberPhoto');

type PhotoSigner = Pick<FileStorageService, 'getSignedDownloadUrl'>;

/**
 * Temporary URL for a stored `users.user_image`. The bucket is private, so the
 * stored value never opens on its own: every response must go through here.
 *
 * Photos hosted elsewhere (Google sign-in) come back unchanged. A signing
 * failure returns null, which clients draw as initials.
 */
export async function signMemberPhoto(
  storage: PhotoSigner,
  value: string | null | undefined,
): Promise<string | null> {
  if (!value) return null;
  try {
    return await storage.getSignedDownloadUrl(
      StorageBucketAlias.USER_PROFILES,
      value,
      { expiresInSeconds: MEMBER_PHOTO_URL_TTL_SECONDS },
    );
  } catch (error) {
    logger.warn(
      `Failed to sign member photo: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

/** Copy of a user row with `user_image` signed; null and undefined pass through. */
export async function withSignedPhoto<
  T extends { user_image?: string | null } | null | undefined,
>(storage: PhotoSigner, user: T): Promise<T> {
  if (!user) return user;
  return {
    ...user,
    user_image: await signMemberPhoto(storage, user.user_image),
  };
}
