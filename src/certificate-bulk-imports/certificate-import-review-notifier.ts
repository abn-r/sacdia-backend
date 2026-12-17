import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CertificateBulkImportItemStatus } from './certificate-bulk-imports.types';

export const CERTIFICATE_IMPORT_REVIEW_SOURCE = 'certificate-imports:reviewed';

const OPEN_STATUSES: string[] = [
  CertificateBulkImportItemStatus.SUBMITTED,
  CertificateBulkImportItemStatus.RESUBMITTED,
];

/**
 * Avisa al miembro cuando el revisor decide una fila de su carga. Se llama
 * después de que la decisión se confirmó; nunca lanza.
 */
@Injectable()
export class CertificateImportReviewNotifier {
  private readonly logger = new Logger(CertificateImportReviewNotifier.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * - Sin ninguna fila activa por decidir (incluidas las institucionales):
   *   un resumen «Revisamos tus certificados».
   * - Con filas abiertas y una devolución: aviso de esa fila.
   * - Con filas abiertas y una aprobación: nada.
   */
  async afterDecision(
    batchId: string,
    decision: 'approved' | 'rejected',
    item?: { title: string; reason?: string },
  ): Promise<void> {
    try {
      const batch = await this.prisma.certificate_bulk_import_batches.findFirst(
        {
          where: { batch_id: batchId, active: true },
          select: {
            user_id: true,
            items: { where: { active: true }, select: { status: true } },
          },
        },
      );
      if (!batch) return;

      const route = `/certificate-import/${batchId}/status`;
      const count = (status: string) =>
        batch.items.filter((row) => row.status === status).length;
      const open = batch.items.filter((row) =>
        OPEN_STATUSES.includes(row.status),
      ).length;

      if (open === 0) {
        const approved = count(CertificateBulkImportItemStatus.APPROVED);
        const rejected = count(CertificateBulkImportItemStatus.REJECTED);
        const parts: string[] = [];
        if (approved > 0) {
          parts.push(
            `${approved} ${approved === 1 ? 'aprobado' : 'aprobados'}`,
          );
        }
        if (rejected > 0) parts.push(`${rejected} para corregir`);
        if (parts.length === 0) return;
        await this.notifications.notifySafe(
          batch.user_id,
          'Revisamos tus certificados',
          `${parts.join(' y ')}.`,
          {
            type: 'certificate_import',
            entity_id: batchId,
            action: 'batch_reviewed',
            route,
          },
          CERTIFICATE_IMPORT_REVIEW_SOURCE,
        );
        return;
      }

      if (decision === 'rejected' && item) {
        await this.notifications.notifySafe(
          batch.user_id,
          'Un certificado necesita corrección',
          item.reason ? `${item.title}: ${item.reason}` : item.title,
          {
            type: 'certificate_import',
            entity_id: batchId,
            action: 'item_rejected',
            route,
          },
          CERTIFICATE_IMPORT_REVIEW_SOURCE,
        );
      }
    } catch (error: unknown) {
      this.logger.warn(
        `Notification failed for certificate import ${batchId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
