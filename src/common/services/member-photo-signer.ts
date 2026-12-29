import type { FileStorageService } from './file-storage.service';

type PhotoSigner = Pick<FileStorageService, 'getSignedDownloadUrl'>;

/**
 * Signs each stored photo once however many rows of one response repeat it.
 * Build one per response: the URLs expire.
 */
export function signingOncePerPhoto(storage: PhotoSigner): PhotoSigner {
  const urls = new Map<string, Promise<string>>();
  return {
    getSignedDownloadUrl: (bucket, value, options) => {
      let url = urls.get(value);
      if (!url) {
        url = storage.getSignedDownloadUrl(bucket, value, options);
        urls.set(value, url);
      }
      return url;
    },
  };
}
