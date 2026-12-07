import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Min } from 'class-validator';
import { MaxLengthIfString } from '../../common/validation/max-length-if-string.decorator';
import {
  REVIEW_REASON_MAX,
  REVIEW_REASON_MIN,
  ReviewReason,
} from '../../common/validation/review-reason.decorator';

export class ApproveInstitutionalCertificateRequestDto {
  @ApiProperty({ minimum: 0 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  declare expected_revision: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLengthIfString(1000)
  comment?: string;
}

export class RejectInstitutionalCertificateRequestDto {
  @ApiProperty({ minimum: 0 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  declare expected_revision: number;

  @ApiProperty({ minLength: REVIEW_REASON_MIN, maxLength: REVIEW_REASON_MAX })
  @ReviewReason()
  declare reason: string;
}
