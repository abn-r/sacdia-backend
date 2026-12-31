import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional } from 'class-validator';

/** Optional body of `POST .../membership-requests/:assignmentId/approve`. */
export class ApproveRequestDto {
  @ApiPropertyOptional({
    description:
      'The approver confirms the age the requester declared (shown as `declared_age` in the pending list). Required (true) when the list item has `age_confirmation_required: true`; otherwise ignored. Without it the approval is 409 MR_DECLARED_AGE_CONFIRMATION_REQUIRED.',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  declared_age_confirmed?: boolean;
}
