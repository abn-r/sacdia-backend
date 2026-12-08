import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';

export const REVIEW_QUEUE_VIEWS = [
  'review',
  'deliver',
  'awaiting_payment',
  'rejected',
  'closed',
] as const;

export type ReviewQueueView = (typeof REVIEW_QUEUE_VIEWS)[number];

export class ReviewQueueQueryDto {
  @ApiPropertyOptional({
    enum: REVIEW_QUEUE_VIEWS,
    default: 'review',
    description:
      'review=PROOF_SUBMITTED, deliver=PAID, awaiting_payment=ISSUED, rejected=PROOF_REJECTED, closed=DELIVERED|CANCELLED|EXPIRED',
  })
  @IsOptional()
  @IsIn(REVIEW_QUEUE_VIEWS)
  view?: ReviewQueueView;
}
