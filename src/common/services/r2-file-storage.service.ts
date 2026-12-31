import { Injectable, Logger } from '@nestjs/common';
import { AppInternalServerErrorException } from '../errors/app.exception';
import { ErrorCode } from '../errors/error-codes';
import { ConfigService } from '@nestjs/config';
import type { S3Client } from '@aws-sdk/client-s3';
import { lazyModule } from '../utils/lazy-module';
import {
  FileStorageService,
  SignedUploadResult,
  SignedUploadUrlOptions,
  SignedUrlOptions,
  StorageBucketAlias,
  StoredObjectInfo,
  UploadFileOptions,
  UploadedFileResult,
} from './file-storage.service';

// The AWS SDK (client-s3 + presigner + smithy) costs ~16 MiB RSS on load and is
// only needed on the first storage operation, so it is required lazily.
const loadS3 = lazyModule(
  () => require('@aws-sdk/client-s3') as typeof import('@aws-sdk/client-s3'),
);
const loadPresigner = lazyModule(
  () =>
    require('@aws-sdk/s3-request-presigner') as typeof import('@aws-sdk/s3-request-presigner'),
);

/**
 * Public catalog assets, served through the CDN. Member photos stay out on
 * purpose: they must not outlive their deletion in a shared cache.
 */
const CDN_CACHED_ALIASES: ReadonlySet<StorageBucketAlias> = new Set([
  StorageBucketAlias.HONORS_IMAGES,
  StorageBucketAlias.HONORS_PDF,
  StorageBucketAlias.CLASSES_DOCUMENTS,
  StorageBucketAlias.ACHIEVEMENTS_BADGES,
]);

/** The key is never reused, so its content cannot change. */
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
/** The key can be overwritten (badges), so caches must check back soon. */
const OVERWRITABLE_CACHE_CONTROL = 'public, max-age=3600';

type R2BucketConfig = {
  bucket: string;
  publicBaseUrl: string;
  keyPrefix: string;
  isPublic: boolean;
};

@Injectable()
export class R2FileStorageService implements FileStorageService {
  private readonly logger = new Logger(R2FileStorageService.name);
  private static readonly DEFAULT_SIGNED_URL_EXPIRATION_SECONDS = 300;
  private s3Client: S3Client | null = null;

  constructor(private readonly configService: ConfigService) {}

  async upload(
    bucketAlias: StorageBucketAlias,
    key: string,
    buffer: Buffer,
    options: UploadFileOptions,
  ): Promise<UploadedFileResult> {
    const config = this.getBucketConfig(bucketAlias);
    const normalizedKey = this.normalizeKey(key);
    const objectKey = this.toObjectKey(config.keyPrefix, normalizedKey);
    const overwrite = options.overwrite ?? false;
    const cacheControl = this.resolveCacheControl(bucketAlias, overwrite);

    if (!overwrite) {
      await this.assertKeyDoesNotExist(config.bucket, objectKey);
    }

    try {
      await this.getClient().send(
        new (loadS3().PutObjectCommand)({
          Bucket: config.bucket,
          Key: objectKey,
          Body: buffer,
          ContentType: options.contentType,
          ...(cacheControl ? { CacheControl: cacheControl } : {}),
        }),
      );
    } catch (error) {
      this.logger.error(
        `Error uploading object to R2 bucket=${config.bucket} key=${objectKey}`,
        error instanceof Error ? error.stack : String(error),
      );
      throw new AppInternalServerErrorException(ErrorCode.R2_UPLOAD_FAILED);
    }

    return {
      key: objectKey,
      // objectKey already includes the keyPrefix. buildPublicUrl will detect
      // whether the prefix is already embedded in publicBaseUrl (embedded-prefix
      // pattern) and avoid doubling it, or prepend it when the base URL is bare.
      url: this.buildPublicUrl(
        config.publicBaseUrl,
        objectKey,
        config.keyPrefix,
      ),
    };
  }

  /**
   * Lists every object under `relativePrefix` (relative to the bucket's key
   * prefix). Returned keys are full object keys, ready for `deleteMany`. Only
   * for maintenance scripts; not part of FileStorageService.
   */
  async listObjects(
    bucketAlias: StorageBucketAlias,
    relativePrefix: string,
  ): Promise<{ key: string; lastModified: Date | null; size: number }[]> {
    const config = this.getBucketConfig(bucketAlias);
    const prefix = this.toObjectKey(config.keyPrefix, relativePrefix);
    const objects: { key: string; lastModified: Date | null; size: number }[] =
      [];
    let continuationToken: string | undefined;
    do {
      const response = await this.getClient().send(
        new (loadS3().ListObjectsV2Command)({
          Bucket: config.bucket,
          Prefix: prefix,
          ContinuationToken: continuationToken,
        }),
      );
      for (const item of response.Contents ?? []) {
        if (!item.Key) continue;
        objects.push({
          key: item.Key,
          lastModified: item.LastModified ?? null,
          size: item.Size ?? 0,
        });
      }
      continuationToken = response.IsTruncated
        ? response.NextContinuationToken
        : undefined;
    } while (continuationToken);
    return objects;
  }

  async deleteMany(
    bucketAlias: StorageBucketAlias,
    keys: string[],
  ): Promise<void> {
    const { bucket } = this.getBucketConfig(bucketAlias);
    const normalizedKeys = [
      ...new Set(keys.map((key) => this.normalizeKey(key))),
    ];

    if (normalizedKeys.length === 0) return;

    try {
      const response = await this.getClient().send(
        new (loadS3().DeleteObjectsCommand)({
          Bucket: bucket,
          Delete: {
            Objects: normalizedKeys.map((key) => ({ Key: key })),
            Quiet: true,
          },
        }),
      );

      if (response.Errors && response.Errors.length > 0) {
        this.logger.error(
          `R2 partial delete failure in bucket=${bucket}: ${response.Errors.map(
            (item) => `${item.Key || 'unknown'} (${item.Code || 'unknown'})`,
          ).join(', ')}`,
        );
        throw new AppInternalServerErrorException(ErrorCode.R2_DELETE_FAILED);
      }
    } catch (error) {
      if (error instanceof AppInternalServerErrorException) throw error;
      this.logger.error(
        `Error deleting objects from R2 bucket=${bucket}`,
        error instanceof Error ? error.stack : String(error),
      );
      throw new AppInternalServerErrorException(ErrorCode.R2_DELETE_FAILED);
    }
  }

  extractKeyFromPublicUrl(
    bucketAlias: StorageBucketAlias,
    publicUrl: string,
  ): string | null {
    if (!publicUrl) return null;

    const { publicBaseUrl, keyPrefix } = this.getBucketConfig(bucketAlias);
    const normalizedBase = this.normalizeBaseUrl(publicBaseUrl);
    const normalizedPublicUrl = this.normalizeUrl(publicUrl);
    const prefix = `${normalizedBase}/`;

    if (!normalizedPublicUrl.startsWith(prefix)) {
      return null;
    }

    const encodedRelativeKey = normalizedPublicUrl.slice(prefix.length);
    if (!encodedRelativeKey) return null;
    const relativeKey = decodeURIComponent(encodedRelativeKey);

    // relativeKey is the path segment extracted directly from the URL.
    // For a correctly-stored URL it already includes the keyPrefix
    // (e.g. "user-profiles/photo-abc.jpeg"). toObjectKey would double-prepend
    // the prefix in that case, so we guard with hasKeyPrefix first.
    if (this.hasKeyPrefix(keyPrefix, relativeKey)) {
      return this.normalizeKey(relativeKey);
    }

    return this.toObjectKey(keyPrefix, relativeKey);
  }

  isOwnedReference(bucketAlias: StorageBucketAlias, value: string): boolean {
    const input = typeof value === 'string' ? value.trim() : '';
    if (!input || input.length > 2048) return false;

    const config = this.getBucketConfig(bucketAlias);

    if (this.looksLikeUrl(input)) {
      const parsed = this.parseUrl(input);
      if (!parsed || parsed.username || parsed.password) return false;
      const host = parsed.hostname.toLowerCase();

      let publicHost: string | null;
      try {
        publicHost = new URL(config.publicBaseUrl).hostname.toLowerCase();
      } catch {
        publicHost = null;
      }
      if (publicHost && host === publicHost) {
        return this.extractKeyFromPublicUrl(bucketAlias, input) !== null;
      }

      const accountId = this.configService.get<string>('R2_ACCOUNT_ID');
      if (
        accountId &&
        host === `${accountId}.r2.cloudflarestorage.com`.toLowerCase()
      ) {
        const path = this.safeDecode(parsed.pathname).replace(/^\/+/, '');
        const bucketPrefix = `${config.bucket}/`;
        if (!path.startsWith(bucketPrefix)) return false;
        const key = path.slice(bucketPrefix.length);
        return (
          key.length > 0 &&
          this.isSafeKey(key) &&
          this.hasKeyPrefix(config.keyPrefix, key)
        );
      }
      return false;
    }

    const key = this.normalizeKey(input);
    if (!this.isSafeKey(key)) return false;
    const hasPrefix = config.keyPrefix.trim().replace(/^\/+|\/+$/g, '') !== '';
    // Unprefixed buckets store bare file names: require an extension so free
    // text is not mistaken for a key.
    return hasPrefix
      ? this.hasKeyPrefix(config.keyPrefix, key)
      : /\.[A-Za-z0-9]{2,5}$/.test(key);
  }

  private isSafeKey(key: string): boolean {
    return (
      key.length > 0 &&
      !key.split('/').some((segment) => segment === '..' || segment === '.') &&
      /^[\p{L}\p{N}_\-./ %()+,=@]+$/u.test(key)
    );
  }

  private safeDecode(value: string): string {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }

  async getSignedDownloadUrl(
    bucketAlias: StorageBucketAlias,
    keyOrPublicUrl: string,
    options?: SignedUrlOptions,
  ): Promise<string> {
    if (!keyOrPublicUrl?.trim()) {
      return keyOrPublicUrl;
    }

    const config = this.getBucketConfig(bucketAlias);
    const objectKey = this.resolveObjectKey(bucketAlias, keyOrPublicUrl);

    if (!objectKey) {
      return keyOrPublicUrl;
    }

    if (config.isPublic) {
      // objectKey carries the full key with prefix. buildPublicUrl handles the
      // embedded-vs-bare publicBaseUrl distinction automatically.
      return this.buildPublicUrl(
        config.publicBaseUrl,
        objectKey,
        config.keyPrefix,
      );
    }

    const expiresIn = this.resolveSignedUrlExpiration(
      options?.expiresInSeconds,
    );
    try {
      return await loadPresigner().getSignedUrl(
        this.getClient(),
        new (loadS3().GetObjectCommand)({
          Bucket: config.bucket,
          Key: objectKey,
        }),
        { expiresIn },
      );
    } catch (error) {
      this.logger.error(
        `Error generating signed URL for R2 bucket=${config.bucket} key=${objectKey}`,
        error instanceof Error ? error.stack : String(error),
      );
      throw new AppInternalServerErrorException(ErrorCode.R2_SIGNED_URL_FAILED);
    }
  }

  async getSignedUploadUrl(
    bucketAlias: StorageBucketAlias,
    key: string,
    options: SignedUploadUrlOptions,
  ): Promise<SignedUploadResult> {
    const config = this.getBucketConfig(bucketAlias);
    const normalizedKey = this.normalizeKey(key);
    const objectKey = this.toObjectKey(config.keyPrefix, normalizedKey);
    const expiresIn = this.resolveSignedUrlExpiration(options.expiresInSeconds);

    try {
      const url = await loadPresigner().getSignedUrl(
        this.getClient(),
        new (loadS3().PutObjectCommand)({
          Bucket: config.bucket,
          Key: objectKey,
          ContentType: options.contentType,
          ...(options.contentLength != null && {
            ContentLength: options.contentLength,
          }),
        }),
        { expiresIn },
      );

      return { url, key: objectKey, expiresInSeconds: expiresIn };
    } catch (error) {
      this.logger.error(
        `Error generating signed PUT URL for R2 bucket=${config.bucket} key=${objectKey}`,
        error instanceof Error ? error.stack : String(error),
      );
      throw new AppInternalServerErrorException(ErrorCode.R2_SIGNED_URL_FAILED);
    }
  }

  async getObjectPrefix(
    bucketAlias: StorageBucketAlias,
    key: string,
    byteCount: number,
  ): Promise<Buffer | null> {
    const config = this.getBucketConfig(bucketAlias);
    const normalizedKey = this.normalizeKey(key);
    const objectKey = this.hasKeyPrefix(config.keyPrefix, normalizedKey)
      ? normalizedKey
      : this.toObjectKey(config.keyPrefix, normalizedKey);
    const length = Math.max(1, Math.min(Math.floor(byteCount), 256));

    try {
      const response = await this.getClient().send(
        new (loadS3().GetObjectCommand)({
          Bucket: config.bucket,
          Key: objectKey,
          Range: `bytes=0-${length - 1}`,
        }),
      );
      if (!response.Body) {
        return null;
      }
      const bytes = await response.Body.transformToByteArray();
      return Buffer.from(bytes);
    } catch (error) {
      if (this.isNotFoundError(error)) return null;
      this.logger.error(
        `Error range-reading R2 bucket=${config.bucket} key=${objectKey}`,
        error instanceof Error ? error.stack : String(error),
      );
      throw new AppInternalServerErrorException(ErrorCode.R2_VALIDATION_FAILED);
    }
  }

  async getObject(
    bucketAlias: StorageBucketAlias,
    key: string,
    maxBytes: number,
  ): Promise<Buffer | null> {
    const config = this.getBucketConfig(bucketAlias);
    const normalizedKey = this.normalizeKey(key);
    const objectKey = this.hasKeyPrefix(config.keyPrefix, normalizedKey)
      ? normalizedKey
      : this.toObjectKey(config.keyPrefix, normalizedKey);
    const ceiling = Math.max(1, Math.floor(maxBytes));

    try {
      const response = await this.getClient().send(
        new (loadS3().GetObjectCommand)({
          Bucket: config.bucket,
          Key: objectKey,
        }),
      );
      if (!response.Body) {
        return null;
      }
      const declared = response.ContentLength ?? 0;
      if (declared > ceiling) {
        throw new AppInternalServerErrorException(
          ErrorCode.R2_VALIDATION_FAILED,
        );
      }
      const bytes = await response.Body.transformToByteArray();
      if (bytes.byteLength > ceiling) {
        throw new AppInternalServerErrorException(
          ErrorCode.R2_VALIDATION_FAILED,
        );
      }
      return Buffer.from(bytes);
    } catch (error) {
      if (error instanceof AppInternalServerErrorException) {
        throw error;
      }
      if (this.isNotFoundError(error)) return null;
      this.logger.error(
        `Error reading R2 bucket=${config.bucket}`,
        error instanceof Error ? error.stack : String(error),
      );
      throw new AppInternalServerErrorException(ErrorCode.R2_VALIDATION_FAILED);
    }
  }

  async copyObject(
    bucketAlias: StorageBucketAlias,
    sourceKey: string,
    destinationKey: string,
  ): Promise<{ key: string }> {
    const config = this.getBucketConfig(bucketAlias);
    const source = this.resolveStoredKey(config, sourceKey);
    const destination = this.resolveStoredKey(config, destinationKey);

    try {
      await this.getClient().send(
        new (loadS3().CopyObjectCommand)({
          Bucket: config.bucket,
          CopySource: `${config.bucket}/${source
            .split('/')
            .map((segment) => encodeURIComponent(segment))
            .join('/')}`,
          Key: destination,
        }),
      );
    } catch (error) {
      this.logger.error(
        `Error copying R2 object bucket=${config.bucket}`,
        error instanceof Error ? error.stack : String(error),
      );
      throw new AppInternalServerErrorException(ErrorCode.R2_UPLOAD_FAILED);
    }

    return { key: destination };
  }

  async getObjectInfo(
    bucketAlias: StorageBucketAlias,
    key: string,
  ): Promise<StoredObjectInfo | null> {
    const config = this.getBucketConfig(bucketAlias);
    const normalizedKey = this.normalizeKey(key);
    const objectKey = this.hasKeyPrefix(config.keyPrefix, normalizedKey)
      ? normalizedKey
      : this.toObjectKey(config.keyPrefix, normalizedKey);

    try {
      const response = await this.getClient().send(
        new (loadS3().HeadObjectCommand)({
          Bucket: config.bucket,
          Key: objectKey,
        }),
      );
      return {
        size: response.ContentLength ?? 0,
        contentType: response.ContentType ?? null,
      };
    } catch (error) {
      if (this.isNotFoundError(error)) return null;
      this.logger.error(
        `Error HEAD-checking R2 bucket=${config.bucket} key=${objectKey}`,
        error instanceof Error ? error.stack : String(error),
      );
      throw new AppInternalServerErrorException(ErrorCode.R2_VALIDATION_FAILED);
    }
  }

  /**
   * Resolve a stored object key to its public CDN URL synchronously.
   * Only valid for buckets configured with isPublic: true (e.g. ACHIEVEMENTS_BADGES).
   * Throws InternalServerErrorException if called on a private bucket.
   */
  resolvePublicUrl(bucketAlias: StorageBucketAlias, key: string): string {
    const config = this.getBucketConfig(bucketAlias);
    if (!config.isPublic) {
      throw new AppInternalServerErrorException(ErrorCode.R2_VALIDATION_FAILED);
    }
    // Normalize the incoming key and ensure it carries the bucket prefix.
    // - If the key already starts with the prefix (full object key), use it as-is.
    // - If it is a bare filename (no prefix), prepend the prefix via toObjectKey.
    // We must NOT use toRelativeKey here — that was Bug #1 (stripped the prefix).
    const normalized = this.normalizeKey(key);
    const objectKey = this.hasKeyPrefix(config.keyPrefix, normalized)
      ? normalized
      : this.toObjectKey(config.keyPrefix, normalized);
    return this.buildPublicUrl(
      config.publicBaseUrl,
      objectKey,
      config.keyPrefix,
    );
  }

  /**
   * Build the CDN public URL for an object stored in R2.
   *
   * ENV INCONSISTENCY (2026-04):
   *   Some buckets embed the keyPrefix as a path segment in publicBaseUrl
   *   (e.g. HONORS_IMAGES → "https://pub.r2.dev/honors", prefix = "honors").
   *   Others expose a bare domain and rely on the prefix being prepended here
   *   (e.g. USER_PROFILES → "https://pub-xxx.r2.dev", prefix = "user-profiles").
   *
   *   When the prefix is already embedded in publicBaseUrl we must NOT inject it
   *   again — doing so produces double-prefix paths like ".../honors/honors/img.png".
   *   When it is NOT embedded we must prepend it so the full object key appears in
   *   the URL (Bug #1 regression: omitting it broke prefixed buckets).
   *
   *   Future cleanup: standardise all R2_PUBLIC_URL_* vars to bare domain form so
   *   the service always controls the full path.
   *
   * @param publicBaseUrl  Configured public base URL for the bucket.
   * @param objectKey      Full R2 object key — already includes the keyPrefix
   *                       (e.g. "user-profiles/photo.jpg", "honors/badge.png").
   * @param keyPrefix      The bucket's keyPrefix as configured.
   */
  private buildPublicUrl(
    publicBaseUrl: string,
    objectKey: string,
    keyPrefix: string,
  ): string {
    const normalizedBase = this.normalizeBaseUrl(publicBaseUrl);
    const normalizedPrefix = keyPrefix.trim().replace(/^\/+|\/+$/g, '');

    // Determine which key segment to append after the base URL.
    // If the prefix is already embedded in publicBaseUrl (e.g. ".../honors"),
    // we strip the prefix from objectKey so it isn't duplicated.
    // Otherwise we use objectKey as-is (it already carries the prefix).
    let pathKey: string;
    if (
      normalizedPrefix &&
      this.isKeyPrefixInPublicBaseUrl(normalizedBase, normalizedPrefix)
    ) {
      pathKey = this.toRelativeKey(normalizedPrefix, objectKey);
    } else {
      pathKey = objectKey;
    }

    const normalizedKey = this.normalizeKey(pathKey)
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    return `${normalizedBase}/${normalizedKey}`;
  }

  /**
   * Returns true when the keyPrefix is already embedded as the last path
   * segment of publicBaseUrl (or part of its path).
   *
   * Examples:
   *   isKeyPrefixInPublicBaseUrl("https://pub.r2.dev/honors", "honors") → true
   *   isKeyPrefixInPublicBaseUrl("https://pub.r2.dev/secure-documents/activities", "activities") → true
   *   isKeyPrefixInPublicBaseUrl("https://pub-xxx.r2.dev", "user-profiles") → false
   *   isKeyPrefixInPublicBaseUrl("https://pub.r2.dev", "") → false
   */
  private isKeyPrefixInPublicBaseUrl(
    publicBaseUrl: string,
    keyPrefix: string,
  ): boolean {
    const normalizedPrefix = keyPrefix.trim().replace(/^\/+|\/+$/g, '');
    if (!normalizedPrefix) return false;
    try {
      const url = new URL(publicBaseUrl);
      const basePath = url.pathname.trim().replace(/^\/+|\/+$/g, '');
      if (!basePath) return false;
      // Match if the basePath IS the prefix, ends with /prefix, or starts with prefix/
      return (
        basePath === normalizedPrefix ||
        basePath.endsWith(`/${normalizedPrefix}`) ||
        basePath.startsWith(`${normalizedPrefix}/`)
      );
    } catch {
      return false;
    }
  }

  private resolveCacheControl(
    bucketAlias: StorageBucketAlias,
    overwrite: boolean,
  ): string | undefined {
    if (!CDN_CACHED_ALIASES.has(bucketAlias)) return undefined;
    return overwrite ? OVERWRITABLE_CACHE_CONTROL : IMMUTABLE_CACHE_CONTROL;
  }

  private async assertKeyDoesNotExist(bucket: string, key: string) {
    try {
      await this.getClient().send(
        new (loadS3().HeadObjectCommand)({
          Bucket: bucket,
          Key: key,
        }),
      );
      throw new AppInternalServerErrorException(ErrorCode.R2_UPLOAD_FAILED);
    } catch (error) {
      if (
        error instanceof AppInternalServerErrorException ||
        this.isNotFoundError(error)
      ) {
        if (this.isNotFoundError(error)) return;
        throw error;
      }

      this.logger.error(
        `Error checking object existence in R2 bucket=${bucket} key=${key}`,
        error instanceof Error ? error.stack : String(error),
      );
      throw new AppInternalServerErrorException(ErrorCode.R2_VALIDATION_FAILED);
    }
  }

  private isNotFoundError(error: unknown) {
    if (!error || typeof error !== 'object') return false;

    const maybeError = error as {
      name?: string;
      $metadata?: { httpStatusCode?: number };
    };
    return (
      maybeError.name === 'NotFound' ||
      maybeError.$metadata?.httpStatusCode === 404
    );
  }

  private getClient() {
    if (this.s3Client) {
      return this.s3Client;
    }

    const accountId = this.getRequiredEnv('R2_ACCOUNT_ID');
    const accessKeyId = this.getRequiredEnv('R2_ACCESS_KEY_ID');
    const secretAccessKey = this.getRequiredEnv('R2_SECRET_ACCESS_KEY');
    const region = this.configService.get<string>('R2_REGION') || 'auto';

    this.s3Client = new (loadS3().S3Client)({
      region,
      endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId,
        secretAccessKey,
      },
      forcePathStyle: true,
    });

    return this.s3Client;
  }

  private getBucketConfig(bucketAlias: StorageBucketAlias): R2BucketConfig {
    switch (bucketAlias) {
      case StorageBucketAlias.USER_PROFILES:
        return {
          bucket: this.getRequiredEnv('R2_BUCKET_USER_PROFILES'),
          publicBaseUrl: this.getRequiredEnv('R2_PUBLIC_URL_USER_PROFILES'),
          keyPrefix: this.getOptionalEnv('R2_KEY_PREFIX_USER_PROFILES'),
          isPublic: false,
        };
      case StorageBucketAlias.HONORS_IMAGES:
        return {
          bucket: this.getRequiredEnv('R2_BUCKET_HONORS_IMAGES'),
          publicBaseUrl: this.getRequiredEnv('R2_PUBLIC_URL_HONORS_IMAGES'),
          keyPrefix: this.getOptionalEnv('R2_KEY_PREFIX_HONORS_IMAGES'),
          isPublic: true,
        };
      case StorageBucketAlias.HONORS_PDF:
        return {
          bucket: this.getRequiredEnv('R2_BUCKET_HONORS_PDF'),
          publicBaseUrl: this.getRequiredEnv('R2_PUBLIC_URL_HONORS_PDF'),
          keyPrefix: this.getOptionalEnv('R2_KEY_PREFIX_HONORS_PDF'),
          isPublic: true,
        };
      case StorageBucketAlias.USERS_HONORS:
        return {
          bucket: this.getRequiredEnv('R2_BUCKET_USERS_HONORS'),
          publicBaseUrl: this.getRequiredEnv('R2_PUBLIC_URL_USERS_HONORS'),
          keyPrefix: this.getOptionalEnv('R2_KEY_PREFIX_USERS_HONORS'),
          isPublic: false,
        };
      case StorageBucketAlias.USERS_HONORS_CERT:
        return {
          bucket: this.getRequiredEnv('R2_BUCKET_USERS_HONORS_CERT'),
          publicBaseUrl: this.getRequiredEnv('R2_PUBLIC_URL_USERS_HONORS_CERT'),
          keyPrefix: this.getOptionalEnv('R2_KEY_PREFIX_USERS_HONORS_CERT'),
          isPublic: false,
        };
      case StorageBucketAlias.CLASSES_DOCUMENTS:
        return {
          bucket: this.getRequiredEnv('R2_BUCKET_CLASSES_DOCUMENTS'),
          publicBaseUrl: this.getRequiredEnv('R2_PUBLIC_URL_CLASSES_DOCUMENTS'),
          keyPrefix: this.getOptionalEnv('R2_KEY_PREFIX_CLASSES_DOCUMENTS'),
          isPublic: true,
        };
      case StorageBucketAlias.ACTIVITIES_IMAGES:
        return {
          bucket: this.getRequiredEnv('R2_BUCKET_ACTIVITIES_IMAGES'),
          publicBaseUrl: this.getRequiredEnv('R2_PUBLIC_URL_ACTIVITIES_IMAGES'),
          keyPrefix: this.getOptionalEnv('R2_KEY_PREFIX_ACTIVITIES_IMAGES'),
          isPublic: false,
        };
      case StorageBucketAlias.EVIDENCE_FILES:
        return {
          bucket: this.getRequiredEnv('R2_BUCKET_EVIDENCE_FILES'),
          publicBaseUrl: this.getRequiredEnv('R2_PUBLIC_URL_EVIDENCE_FILES'),
          keyPrefix: this.getOptionalEnv('R2_KEY_PREFIX_EVIDENCE_FILES'),
          isPublic: false,
        };
      case StorageBucketAlias.INSURANCE_EVIDENCE:
        return {
          bucket: this.getRequiredEnv('R2_BUCKET_INSURANCE_EVIDENCE'),
          publicBaseUrl: this.getRequiredEnv(
            'R2_PUBLIC_URL_INSURANCE_EVIDENCE',
          ),
          keyPrefix: this.getOptionalEnv('R2_KEY_PREFIX_INSURANCE_EVIDENCE'),
          isPublic: false,
        };
      case StorageBucketAlias.CLASS_EVIDENCE:
        return {
          bucket: this.getRequiredEnv('R2_BUCKET_EVIDENCE_FILES'),
          publicBaseUrl: this.getRequiredEnv('R2_PUBLIC_URL_EVIDENCE_FILES'),
          keyPrefix: this.getOptionalEnv(
            'R2_KEY_PREFIX_CLASS_EVIDENCE',
            'class-evidence',
          ),
          isPublic: false,
        };
      case StorageBucketAlias.RESOURCES_FILES:
        return {
          bucket: this.getRequiredEnv('R2_BUCKET_RESOURCES_FILES'),
          publicBaseUrl: this.getRequiredEnv('R2_PUBLIC_URL_RESOURCES_FILES'),
          keyPrefix: this.getOptionalEnv(
            'R2_KEY_PREFIX_RESOURCES_FILES',
            'resources',
          ),
          isPublic: false,
        };
      case StorageBucketAlias.ACHIEVEMENTS_BADGES:
        return {
          bucket: this.getRequiredEnv('R2_BUCKET_ACHIEVEMENTS_BADGES'),
          publicBaseUrl: this.getRequiredEnv(
            'R2_PUBLIC_URL_ACHIEVEMENTS_BADGES',
          ),
          keyPrefix: this.getOptionalEnv(
            'R2_KEY_PREFIX_ACHIEVEMENTS_BADGES',
            'achievements/badges',
          ),
          isPublic: true,
        };
      case StorageBucketAlias.DATA_EXPORTS:
        return {
          bucket: this.getRequiredEnv('R2_BUCKET_DATA_EXPORTS'),
          publicBaseUrl: this.getRequiredEnv('R2_PUBLIC_URL_DATA_EXPORTS'),
          keyPrefix: this.getOptionalEnv(
            'R2_KEY_PREFIX_DATA_EXPORTS',
            'data-exports',
          ),
          isPublic: false,
        };
      case StorageBucketAlias.MONTHLY_REPORTS:
        return {
          bucket: this.getRequiredEnv('R2_BUCKET_MONTHLY_REPORTS'),
          publicBaseUrl: this.getRequiredEnv('R2_PUBLIC_URL_MONTHLY_REPORTS'),
          keyPrefix: this.getOptionalEnv(
            'R2_KEY_PREFIX_MONTHLY_REPORTS',
            'monthly-reports',
          ),
          isPublic: false,
        };
      case StorageBucketAlias.MATERIALES_COMPROBANTES:
        return {
          bucket: this.getRequiredEnv('R2_BUCKET_MATERIALES_COMPROBANTES'),
          publicBaseUrl: this.getRequiredEnv(
            'R2_PUBLIC_URL_MATERIALES_COMPROBANTES',
          ),
          keyPrefix: this.getOptionalEnv(
            'R2_KEY_PREFIX_MATERIALES_COMPROBANTES',
            'materiales/comprobantes',
          ),
          isPublic: false,
        };
      case StorageBucketAlias.CAMPOREE_PAYMENT_VOUCHERS:
        return {
          bucket: this.getRequiredEnv('R2_BUCKET_CAMPOREE_PAYMENT_VOUCHERS'),
          publicBaseUrl: this.getRequiredEnv(
            'R2_PUBLIC_URL_CAMPOREE_PAYMENT_VOUCHERS',
          ),
          keyPrefix: this.getOptionalEnv(
            'R2_KEY_PREFIX_CAMPOREE_PAYMENT_VOUCHERS',
            'camporee-payments',
          ),
          isPublic: false,
        };
      case StorageBucketAlias.CERTIFICATION_EVIDENCE:
        return {
          bucket: this.getRequiredEnv('R2_BUCKET_CERTIFICATION_EVIDENCE'),
          publicBaseUrl: this.getRequiredEnv(
            'R2_PUBLIC_URL_CERTIFICATION_EVIDENCE',
          ),
          keyPrefix: this.getOptionalEnv(
            'R2_KEY_PREFIX_CERTIFICATION_EVIDENCE',
            'certifications/evidence',
          ),
          isPublic: false,
        };
      case StorageBucketAlias.CERTIFICATE_IMPORTS:
        return {
          bucket: this.getRequiredEnv('R2_BUCKET_CERTIFICATE_IMPORTS'),
          publicBaseUrl: this.getRequiredEnv(
            'R2_PUBLIC_URL_CERTIFICATE_IMPORTS',
          ),
          keyPrefix: this.getOptionalEnv(
            'R2_KEY_PREFIX_CERTIFICATE_IMPORTS',
            'certificate-imports',
          ),
          isPublic: false,
        };
      case StorageBucketAlias.CAMPOREE_EVENT_ATTACHMENTS:
        return {
          bucket:
            this.getOptionalEnv('R2_BUCKET_CAMPOREE_EVENT_ATTACHMENTS') ||
            this.getRequiredEnv('R2_BUCKET_RESOURCES_FILES'),
          publicBaseUrl:
            this.getOptionalEnv('R2_PUBLIC_URL_CAMPOREE_EVENT_ATTACHMENTS') ||
            this.getRequiredEnv('R2_PUBLIC_URL_RESOURCES_FILES'),
          keyPrefix: this.getOptionalEnv(
            'R2_KEY_PREFIX_CAMPOREE_EVENT_ATTACHMENTS',
            'camporee-events',
          ),
          isPublic: false,
        };
      case StorageBucketAlias.GUARDIANSHIP_EVIDENCE:
        return {
          bucket: this.getRequiredEnv('R2_BUCKET_GUARDIANSHIP_EVIDENCE'),
          // PRIVATE bucket: nothing is ever served from a public URL, so the
          // public base URL is optional (only the bucket name is required).
          publicBaseUrl: this.getOptionalEnv(
            'R2_PUBLIC_URL_GUARDIANSHIP_EVIDENCE',
          ),
          keyPrefix: this.getOptionalEnv(
            'R2_KEY_PREFIX_GUARDIANSHIP_EVIDENCE',
            'guardianships/consent',
          ),
          isPublic: false,
        };
      case StorageBucketAlias.AUDIT_ARCHIVE:
        return {
          bucket: this.getRequiredEnv('R2_BUCKET_AUDIT_ARCHIVE'),
          // PRIVATE bucket: never served from a public URL.
          publicBaseUrl: this.getOptionalEnv('R2_PUBLIC_URL_AUDIT_ARCHIVE'),
          keyPrefix: this.getOptionalEnv(
            'R2_KEY_PREFIX_AUDIT_ARCHIVE',
            'audit-logs/archive',
          ),
          isPublic: false,
        };
      default:
        throw new AppInternalServerErrorException(
          ErrorCode.R2_VALIDATION_FAILED,
          undefined,
          { reason: 'unknown_bucket_alias', bucketAlias },
        );
    }
  }

  private getRequiredEnv(name: string) {
    const value = this.configService.get<string>(name)?.trim();
    if (!value) {
      this.logger.error(
        `R2 config error: required env var "${name}" is missing or empty`,
      );
      throw new AppInternalServerErrorException(
        ErrorCode.R2_VALIDATION_FAILED,
        undefined,
        { reason: 'missing_env', envVar: name },
      );
    }
    return value;
  }

  private getOptionalEnv(name: string, defaultValue = '') {
    const value = this.configService.get<string>(name);
    if (value === undefined || value === null) {
      return defaultValue;
    }
    return value.trim();
  }

  private normalizeBaseUrl(baseUrl: string) {
    return baseUrl.replace(/\/+$/, '');
  }

  private resolveStoredKey(config: R2BucketConfig, key: string) {
    const normalized = this.normalizeKey(key);
    return this.hasKeyPrefix(config.keyPrefix, normalized)
      ? normalized
      : this.toObjectKey(config.keyPrefix, normalized);
  }

  private normalizeKey(key: string) {
    return key.trim().replace(/^\/+/, '');
  }

  private toObjectKey(prefix: string, relativeKey: string) {
    const normalizedPrefix = prefix.trim().replace(/^\/+|\/+$/g, '');
    const normalizedRelative = this.normalizeKey(relativeKey);
    if (!normalizedPrefix) return normalizedRelative;
    if (!normalizedRelative) return normalizedPrefix;
    return `${normalizedPrefix}/${normalizedRelative}`;
  }

  private normalizeUrl(rawUrl: string) {
    try {
      const parsed = new URL(rawUrl);
      return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
    } catch {
      return rawUrl.split('?')[0].split('#')[0].replace(/\/+$/, '');
    }
  }

  private resolveSignedUrlExpiration(expiresInSeconds?: number) {
    const fromArgs =
      typeof expiresInSeconds === 'number' ? Math.floor(expiresInSeconds) : NaN;
    if (Number.isFinite(fromArgs) && fromArgs > 0) {
      return fromArgs;
    }

    const fromEnv = Number(
      this.configService.get<string>('R2_SIGNED_URL_EXPIRES_SECONDS') ??
        R2FileStorageService.DEFAULT_SIGNED_URL_EXPIRATION_SECONDS,
    );

    if (!Number.isFinite(fromEnv) || fromEnv <= 0) {
      return R2FileStorageService.DEFAULT_SIGNED_URL_EXPIRATION_SECONDS;
    }

    return Math.floor(fromEnv);
  }

  private resolveObjectKey(
    bucketAlias: StorageBucketAlias,
    keyOrPublicUrl: string,
  ): string | null {
    const normalizedInput = keyOrPublicUrl.trim();
    if (!normalizedInput) return null;

    const fromConfiguredPublicUrl = this.extractKeyFromPublicUrl(
      bucketAlias,
      normalizedInput,
    );
    if (fromConfiguredPublicUrl) {
      return this.normalizeKey(fromConfiguredPublicUrl);
    }

    const config = this.getBucketConfig(bucketAlias);
    if (this.looksLikeUrl(normalizedInput)) {
      const parsedUrl = this.parseUrl(normalizedInput);
      if (!parsedUrl) return null;

      if (!this.isKnownR2UrlHost(parsedUrl, config.publicBaseUrl)) {
        return null;
      }

      const pathFromUrl = this.extractPathFromUrl(parsedUrl);
      if (!pathFromUrl) return null;

      const withoutBucketPrefix = pathFromUrl.startsWith(`${config.bucket}/`)
        ? pathFromUrl.slice(config.bucket.length + 1)
        : pathFromUrl;

      if (!withoutBucketPrefix) return null;

      if (this.hasKeyPrefix(config.keyPrefix, withoutBucketPrefix)) {
        return this.normalizeKey(withoutBucketPrefix);
      }

      const normalizedPrefix = config.keyPrefix
        .trim()
        .replace(/^\/+|\/+$/g, '');
      if (normalizedPrefix) {
        const nestedPrefixIndex = withoutBucketPrefix.indexOf(
          `${normalizedPrefix}/`,
        );
        if (nestedPrefixIndex >= 0) {
          return this.normalizeKey(
            withoutBucketPrefix.slice(nestedPrefixIndex),
          );
        }
      }

      return this.toObjectKey(config.keyPrefix, withoutBucketPrefix);
    }

    if (this.hasKeyPrefix(config.keyPrefix, normalizedInput)) {
      return this.normalizeKey(normalizedInput);
    }

    return this.toObjectKey(config.keyPrefix, normalizedInput);
  }

  private parseUrl(rawUrl: string): URL | null {
    try {
      return new URL(rawUrl);
    } catch {
      return null;
    }
  }

  private extractPathFromUrl(parsedUrl: URL): string | null {
    const normalizedPath = decodeURIComponent(parsedUrl.pathname).replace(
      /^\/+/,
      '',
    );
    return normalizedPath || null;
  }

  private isKnownR2UrlHost(parsedUrl: URL, configuredBaseUrl: string): boolean {
    const host = parsedUrl.hostname.toLowerCase();

    if (
      host.endsWith('.r2.cloudflarestorage.com') ||
      host.endsWith('.r2.dev')
    ) {
      return true;
    }

    try {
      const configuredHost = new URL(configuredBaseUrl).hostname.toLowerCase();
      return host === configuredHost;
    } catch {
      return false;
    }
  }

  private hasKeyPrefix(prefix: string, key: string): boolean {
    const normalizedPrefix = prefix.trim().replace(/^\/+|\/+$/g, '');
    const normalizedKey = this.normalizeKey(key);

    if (!normalizedPrefix) return true;
    return (
      normalizedKey === normalizedPrefix ||
      normalizedKey.startsWith(`${normalizedPrefix}/`)
    );
  }

  private toRelativeKey(prefix: string, objectKey: string): string {
    const normalizedPrefix = prefix.trim().replace(/^\/+|\/+$/g, '');
    const normalizedObjectKey = this.normalizeKey(objectKey);

    if (!normalizedPrefix) return normalizedObjectKey;
    if (normalizedObjectKey === normalizedPrefix) return '';
    if (normalizedObjectKey.startsWith(`${normalizedPrefix}/`)) {
      return normalizedObjectKey.slice(normalizedPrefix.length + 1);
    }

    return normalizedObjectKey;
  }

  private looksLikeUrl(value: string): boolean {
    return /^https?:\/\//i.test(value);
  }
}
