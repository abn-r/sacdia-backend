export const FILE_STORAGE_SERVICE = 'FILE_STORAGE_SERVICE';

export enum StorageBucketAlias {
  USER_PROFILES = 'USER_PROFILES',
  HONORS_IMAGES = 'HONORS_IMAGES',
  HONORS_PDF = 'HONORS_PDF',
  USERS_HONORS = 'USERS_HONORS',
  USERS_HONORS_CERT = 'USERS_HONORS_CERT',
  CLASSES_DOCUMENTS = 'CLASSES_DOCUMENTS',
  ACTIVITIES_IMAGES = 'ACTIVITIES_IMAGES',
  EVIDENCE_FILES = 'EVIDENCE_FILES',
  INSURANCE_EVIDENCE = 'INSURANCE_EVIDENCE',
  CLASS_EVIDENCE = 'CLASS_EVIDENCE',
  RESOURCES_FILES = 'RESOURCES_FILES',
  ACHIEVEMENTS_BADGES = 'ACHIEVEMENTS_BADGES',
  /**
   * Private bucket for GDPR data export JSON files.
   * Objects are served via presigned URLs (TTL 15 min) — never public.
   * Env vars: R2_BUCKET_DATA_EXPORTS, R2_PUBLIC_URL_DATA_EXPORTS (required).
   */
  DATA_EXPORTS = 'DATA_EXPORTS',
  /**
   * Private bucket for canonical monthly-report PDF artifacts.
   * Objects are overwritten at a deterministic key and served through signed
   * URLs only. Env vars: R2_BUCKET_MONTHLY_REPORTS,
   * R2_PUBLIC_URL_MONTHLY_REPORTS and R2_KEY_PREFIX_MONTHLY_REPORTS.
   */
  MONTHLY_REPORTS = 'MONTHLY_REPORTS',
  /**
   * Private bucket for materiales payment receipt files (comprobantes).
   * Objects are served via signed download URLs (TTL 15 min) — never public.
   * Key format: materiales/comprobantes/{folio}/{uuid}.{ext}
   * Env vars: R2_BUCKET_MATERIALES_COMPROBANTES, R2_PUBLIC_URL_MATERIALES_COMPROBANTES (required).
   * Optional: R2_KEY_PREFIX_MATERIALES_COMPROBANTES (default: 'materiales/comprobantes').
   */
  MATERIALES_COMPROBANTES = 'MATERIALES_COMPROBANTES',
  /**
   * Private bucket for camporee payment voucher files (image/PDF).
   * Objects are served via signed download URLs (TTL 15 min) — never public.
   * Key format: camporee-payments/{camporeeId}/{paymentId}/{uuid}.{ext}
   * Env vars: R2_BUCKET_CAMPOREE_PAYMENT_VOUCHERS, R2_PUBLIC_URL_CAMPOREE_PAYMENT_VOUCHERS (required).
   * Optional: R2_KEY_PREFIX_CAMPOREE_PAYMENT_VOUCHERS (default: 'camporee-payments').
   */
  CAMPOREE_PAYMENT_VOUCHERS = 'CAMPOREE_PAYMENT_VOUCHERS',
  /**
   * Private bucket for certification requirement and closeout evidence
   * (image/PDF). Objects are served via presigned URLs only — never public.
   * Key format: enrollment-{enrollmentId}/requirement-{sectionId}/component-{componentId}/{uuid}.{ext}
   *             enrollment-{enrollmentId}/closeout/{uuid}.{ext}
   * Env vars: R2_BUCKET_CERTIFICATION_EVIDENCE, R2_PUBLIC_URL_CERTIFICATION_EVIDENCE (required).
   * Optional: R2_KEY_PREFIX_CERTIFICATION_EVIDENCE (default: 'certifications/evidence').
   */
  CERTIFICATION_EVIDENCE = 'CERTIFICATION_EVIDENCE',
  /**
   * Private bucket for certificate-import proofs (image/PDF).
   * Objects are served only through signed download URLs.
   * Env vars: R2_BUCKET_CERTIFICATE_IMPORTS, R2_PUBLIC_URL_CERTIFICATE_IMPORTS.
   * Optional prefix: R2_KEY_PREFIX_CERTIFICATE_IMPORTS (default certificate-imports).
   */
  CERTIFICATE_IMPORTS = 'CERTIFICATE_IMPORTS',
  /**
   * PRIVATE bucket for signed parental-consent forms (image/PDF) of dependents.
   * Never public: objects are served only through signed URLs (TTL 900 s).
   * Key format: {prefix}/{guardianshipId}/{uuid}.{ext}
   * Env vars: R2_BUCKET_GUARDIANSHIP_EVIDENCE (required to use the endpoints).
   * Optional: R2_PUBLIC_URL_GUARDIANSHIP_EVIDENCE (never used to serve files),
   * R2_KEY_PREFIX_GUARDIANSHIP_EVIDENCE (default guardianships/consent).
   * Optional at boot: the evidence endpoints fail closed while the bucket is unset.
   */
  GUARDIANSHIP_EVIDENCE = 'GUARDIANSHIP_EVIDENCE',
  /**
   * PRIVATE attachments (image/PDF) of camporee events: rules, maps, forms.
   * Reuses the resources bucket, so no new infra is needed. Never public:
   * objects are served only through signed URLs (TTL 900 s).
   * Key format: {prefix}/{eventId}/{Date.now()}-{uuid}.{ext}
   * Optional env vars: R2_BUCKET_CAMPOREE_EVENT_ATTACHMENTS (falls back to
   * R2_BUCKET_RESOURCES_FILES), R2_PUBLIC_URL_CAMPOREE_EVENT_ATTACHMENTS
   * (falls back to R2_PUBLIC_URL_RESOURCES_FILES; never used to serve files),
   * R2_KEY_PREFIX_CAMPOREE_EVENT_ATTACHMENTS (default camporee-events).
   */
  CAMPOREE_EVENT_ATTACHMENTS = 'CAMPOREE_EVENT_ATTACHMENTS',
  /**
   * PRIVATE archive of audit_logs rows exported by the retention job
   * (NDJSON gzip, key audit-logs/archive/YYYY/MM/<run>-part-<n>.ndjson.gz).
   * Never public, never served by the API. Do NOT put a lifecycle/expiry rule
   * on it: it is the only copy of the purged rows.
   * Env vars: R2_BUCKET_AUDIT_ARCHIVE (required to use the retention job; the
   * job fails closed and deletes nothing without it). Optional:
   * R2_PUBLIC_URL_AUDIT_ARCHIVE (never used to serve files),
   * R2_KEY_PREFIX_AUDIT_ARCHIVE (default audit-logs/archive).
   */
  AUDIT_ARCHIVE = 'AUDIT_ARCHIVE',
}

export type UploadFileOptions = {
  contentType: string;
  overwrite?: boolean;
};

export type UploadedFileResult = {
  key: string;
  url: string;
};

export type SignedUrlOptions = {
  expiresInSeconds?: number;
};

export type SignedUploadUrlOptions = SignedUrlOptions & {
  contentType: string;
  contentLength?: number;
};

export type SignedUploadResult = {
  url: string;
  key: string;
  expiresInSeconds: number;
};

export type StoredObjectInfo = {
  size: number;
  contentType: string | null;
};

export interface FileStorageService {
  upload(
    bucketAlias: StorageBucketAlias,
    key: string,
    buffer: Buffer,
    options: UploadFileOptions,
  ): Promise<UploadedFileResult>;
  deleteMany(bucketAlias: StorageBucketAlias, keys: string[]): Promise<void>;
  extractKeyFromPublicUrl(
    bucketAlias: StorageBucketAlias,
    publicUrl: string,
  ): string | null;
  /**
   * True when `value` points into `bucketAlias`: a key under the bucket's key
   * prefix, the bucket's public URL, or a signed URL of this account's R2
   * endpoint for that bucket. Anything else (other hosts, other buckets,
   * free text) is false. Used to vet references sent by clients.
   */
  isOwnedReference(bucketAlias: StorageBucketAlias, value: string): boolean;
  getSignedDownloadUrl(
    bucketAlias: StorageBucketAlias,
    keyOrPublicUrl: string,
    options?: SignedUrlOptions,
  ): Promise<string>;
  /**
   * Generate a presigned PUT URL so the browser can upload directly to R2,
   * bypassing the Next.js Server Action and NestJS multipart body limits.
   */
  getSignedUploadUrl(
    bucketAlias: StorageBucketAlias,
    key: string,
    options: SignedUploadUrlOptions,
  ): Promise<SignedUploadResult>;
  /**
   * HEAD an object to confirm the client-side upload finished. Returns null
   * when the key is missing (caller treats as "upload incomplete").
   */
  getObjectInfo(
    bucketAlias: StorageBucketAlias,
    key: string,
  ): Promise<StoredObjectInfo | null>;
  /**
   * Read the first `byteCount` bytes (Range GET). Returns null when missing.
   * Used to verify magic bytes after a client-side presigned PUT.
   */
  getObjectPrefix(
    bucketAlias: StorageBucketAlias,
    key: string,
    byteCount: number,
  ): Promise<Buffer | null>;
  /**
   * Read a whole private object, refusing anything larger than `maxBytes`.
   * Returns null when the key is missing.
   */
  getObject(
    bucketAlias: StorageBucketAlias,
    key: string,
    maxBytes: number,
  ): Promise<Buffer | null>;
  /**
   * Server-side copy inside one bucket. Used to promote a staging upload
   * to a final key so a still-valid PUT URL cannot replace the sealed object.
   */
  copyObject(
    bucketAlias: StorageBucketAlias,
    sourceKey: string,
    destinationKey: string,
  ): Promise<{ key: string }>;
  /**
   * Resolve a stored key to its public CDN URL synchronously.
   * Only valid for public buckets (isPublic: true). Throws if the bucket is private.
   */
  resolvePublicUrl(bucketAlias: StorageBucketAlias, key: string): string;
}
