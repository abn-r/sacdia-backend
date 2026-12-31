import type { Prisma } from '@prisma/client';

export type SectionReviewEvent =
  'submitted' | 'validated' | 'rejected' | 'confirmed' | 'reopened';

export type SectionReviewLevel = 'club' | 'local_field' | 'union';

type HistoryClient = Pick<
  Prisma.TransactionClient,
  'annual_folder_section_reviews'
>;

/**
 * Appends one event to the history of a section ("apartado") of a folder.
 * Always called inside the same transaction as the state change it records.
 */
export async function recordSectionReview(
  client: HistoryClient,
  entry: {
    folderId: string;
    sectionId: string;
    event: SectionReviewEvent;
    level: SectionReviewLevel;
    actorUserId: string | null;
    earnedPoints?: number | null;
    reason?: string | null;
  },
): Promise<void> {
  await client.annual_folder_section_reviews.create({
    data: {
      annual_folder_id: entry.folderId,
      section_id: entry.sectionId,
      event: entry.event,
      level: entry.level,
      actor_user_id: entry.actorUserId,
      earned_points: entry.earnedPoints ?? null,
      reason: entry.reason ? entry.reason.slice(0, 500) : null,
    },
  });
}
