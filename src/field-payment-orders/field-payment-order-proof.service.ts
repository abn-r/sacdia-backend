import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import 'multer';
import {
  AppBadRequestException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import {
  FILE_STORAGE_SERVICE,
  StorageBucketAlias,
} from '../common/services/file-storage.service';
import type { FileStorageService } from '../common/services/file-storage.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  assertTransition,
  FieldPaymentOrderStatus,
  isOrderDue,
} from './state-machine';
import { extensionFromMime, ProofMime } from './proof-file-validation.pipe';
import { decodeMultipartFileName } from '../common/utils/multipart-file-name';

export const PROOF_BUCKET = StorageBucketAlias.EVIDENCE_FILES;
export const PROOF_SIGNED_URL_TTL_SECONDS = 900; // 15 min, same as materials

export interface ProofActor {
  userId: string;
}

/**
 * Proof lifecycle for field payment orders:
 * - upload: allowed from ISSUED | PROOF_REJECTED → PROOF_SUBMITTED (same folio)
 * - signed read: short-lived download URL for the latest proof
 *
 * Scope/permission checks live in FieldPaymentOrdersService; this service
 * assumes the caller already authorized the actor against the order.
 */
@Injectable()
export class FieldPaymentOrderProofService {
  private readonly logger = new Logger(FieldPaymentOrderProofService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(FILE_STORAGE_SERVICE)
    private readonly fileStorage: FileStorageService,
  ) {}

  async upload(
    order: {
      field_payment_order_id: string;
      local_field_id: number;
      status: FieldPaymentOrderStatus;
    },
    file: Express.Multer.File,
    actor: ProofActor,
  ) {
    assertTransition(order.status, 'PROOF_SUBMITTED');

    const mime = file.mimetype as ProofMime;
    const key = `field-payment-orders/lf-${order.local_field_id}/order-${order.field_payment_order_id}/${randomUUID()}.${extensionFromMime(mime)}`;

    const uploaded = await this.fileStorage.upload(
      PROOF_BUCKET,
      key,
      file.buffer,
      { contentType: mime, overwrite: false },
    );

    const now = new Date();
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Close the "expires vs. re-uploads" race: the order must still be
        // uploadable and not past its deadline at write time. P2025 when not.
        const updated = await tx.field_payment_orders.update({
          where: {
            field_payment_order_id: order.field_payment_order_id,
            status: { in: ['ISSUED', 'PROOF_REJECTED'] },
            expires_at: { gte: now },
          },
          data: { status: 'PROOF_SUBMITTED', proof_submitted_at: now },
        });
        const proof = await tx.field_payment_order_proofs.create({
          data: {
            field_payment_order_id: order.field_payment_order_id,
            r2_key: uploaded.key,
            file_name:
              decodeMultipartFileName(file.originalname) ??
              `proof.${extensionFromMime(mime)}`,
            mime_type: mime,
            size_bytes: file.size,
            status: 'SUBMITTED',
            uploaded_by_id: actor.userId,
          },
        });
        return { proof, order: updated };
      });
    } catch (error) {
      await this.fileStorage
        .deleteMany(PROOF_BUCKET, [uploaded.key])
        .catch((deleteError) =>
          this.logger.warn(
            'Failed to cleanup payment order proof after DB error',
            deleteError,
          ),
        );
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2025'
      ) {
        // The conditional update matched nothing: tell "lapsed" apart from
        // "no longer accepts proof" (concurrent upload or cancellation).
        const current = await this.prisma.field_payment_orders.findUnique({
          where: { field_payment_order_id: order.field_payment_order_id },
          select: { status: true, expires_at: true },
        });
        if (!current) {
          throw new AppNotFoundException(
            ErrorCode.FIELD_PAYMENT_ORDER_NOT_FOUND,
          );
        }
        if (current.status === 'EXPIRED' || isOrderDue(current, now)) {
          throw new AppBadRequestException(
            ErrorCode.FIELD_PAYMENT_ORDER_EXPIRED,
          );
        }
        assertTransition(current.status, 'PROOF_SUBMITTED');
        // Status is uploadable yet the update missed (e.g. deadline passed
        // between our check and the write): treat as lapsed.
        throw new AppBadRequestException(ErrorCode.FIELD_PAYMENT_ORDER_EXPIRED);
      }
      throw error;
    }
  }

  async getSignedDownload(orderId: string) {
    const proof = await this.prisma.field_payment_order_proofs.findFirst({
      where: { field_payment_order_id: orderId },
      orderBy: { created_at: 'desc' },
    });
    if (!proof) {
      throw new AppNotFoundException(
        ErrorCode.FIELD_PAYMENT_ORDER_PROOF_NOT_FOUND,
      );
    }
    const url = await this.fileStorage.getSignedDownloadUrl(
      PROOF_BUCKET,
      proof.r2_key,
      { expiresInSeconds: PROOF_SIGNED_URL_TTL_SECONDS },
    );
    return {
      url,
      expires_in: PROOF_SIGNED_URL_TTL_SECONDS,
      file_name: proof.file_name,
      mime_type: proof.mime_type,
      status: proof.status,
      uploaded_by_id: proof.uploaded_by_id,
      created_at: proof.created_at,
    };
  }
}
