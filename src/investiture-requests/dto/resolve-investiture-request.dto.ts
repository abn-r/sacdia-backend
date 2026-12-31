import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsOptional,
  IsString,
  IsUUID,
  ValidateNested,
} from 'class-validator';
import { MaxLengthIfString } from '../../common/validation/max-length-if-string.decorator';
import {
  REVIEW_REASON_MAX,
  REVIEW_REASON_MIN,
  ReviewReason,
} from '../../common/validation/review-reason.decorator';

export class InvestitureInvestDecisionDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  person_id!: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLengthIfString(500)
  comment?: string;
}

export class InvestitureRejectDecisionDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  person_id!: string;

  @ApiProperty({ minLength: REVIEW_REASON_MIN, maxLength: REVIEW_REASON_MAX })
  @ReviewReason()
  reason!: string;
}

export class ResolveInvestitureRequestDto {
  @ApiPropertyOptional({ type: [InvestitureInvestDecisionDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => InvestitureInvestDecisionDto)
  invest?: InvestitureInvestDecisionDto[];

  @ApiPropertyOptional({ type: [InvestitureRejectDecisionDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => InvestitureRejectDecisionDto)
  reject?: InvestitureRejectDecisionDto[];
}
