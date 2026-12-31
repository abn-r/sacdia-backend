import { annual_folder_section_status_enum, type Prisma } from '@prisma/client';
import { AppNotFoundException } from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';

/**
 * Recalculates and persists total_earned_points, total_max_points and
 * progress_percentage of a folder from its evaluation rows.
 *
 * Points rule (Carpetas de evidencias V1, D4): a section counts from the
 * moment the field validates it, so VALIDATED and PREAPPROVED_LF rows add up,
 * plus CLOSED_YEAR rows that kept the field's validation (`lf_approved_at`:
 * they were PREAPPROVED_LF when the year closed). REJECTED rows are zeroed, and
 * PENDING / SUBMITTED rows have no score yet (eager PENDING rows from T-B2-1).
 *
 * CRITICAL: call it inside a transaction and pass the tx client. Shared by the
 * evaluation flow, the rankings module and the year-end commit.
 */
export async function recalcAnnualFolderTotals(
  tx: Prisma.TransactionClient,
  folderId: string,
) {
  const evaluations = await tx.annual_folder_section_evaluations.findMany({
    where: {
      annual_folder_id: folderId,
      OR: [
        {
          status: {
            in: [
              annual_folder_section_status_enum.VALIDATED,
              annual_folder_section_status_enum.PREAPPROVED_LF,
            ],
          },
        },
        {
          status: annual_folder_section_status_enum.CLOSED_YEAR,
          lf_approved_at: { not: null },
        },
      ],
    },
    select: { earned_points: true },
  });

  const folder = await tx.annual_folders.findUnique({
    where: { annual_folder_id: folderId },
    select: { folder_template_id: true },
  });

  if (!folder) {
    throw new AppNotFoundException(ErrorCode.ANNUAL_FOLDER_NOT_FOUND, {
      id: folderId,
    });
  }

  const sections = await tx.folder_template_sections.findMany({
    where: { folder_template_id: folder.folder_template_id },
    select: { max_points: true },
  });

  const total_earned_points = evaluations.reduce(
    (sum, e) => sum + e.earned_points,
    0,
  );
  const total_max_points = sections.reduce((sum, s) => sum + s.max_points, 0);
  const progress_percentage =
    total_max_points > 0 ? (total_earned_points / total_max_points) * 100 : 0;

  await tx.annual_folders.update({
    where: { annual_folder_id: folderId },
    data: {
      total_earned_points,
      total_max_points,
      progress_percentage,
    },
  });

  return { total_earned_points, total_max_points, progress_percentage };
}
