import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  Matches,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { REPORT_SCOPE_PATTERN } from '../report-territory-scope';

const KINDS = ['monthly', 'quarterly', 'annual'] as const;

export class ReportsDeliveryQueryDto {
  @ApiProperty({ enum: KINDS })
  @IsIn(KINDS)
  declare kind: 'monthly' | 'quarterly' | 'annual';

  @ApiPropertyOptional({
    minimum: 2020,
    maximum: 2100,
    description: 'Calendar year of the month (kind=monthly)',
  })
  @ValidateIf((dto: ReportsDeliveryQueryDto) => dto.kind === 'monthly')
  @Type(() => Number)
  @IsInt()
  @Min(2020)
  @Max(2100)
  year?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 12, description: 'kind=monthly' })
  @ValidateIf((dto: ReportsDeliveryQueryDto) => dto.kind === 'monthly')
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  month?: number;

  @ApiPropertyOptional({
    description:
      'kind=quarterly|annual. Without it: the year covering today, else the last that ended.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  ecclesiastical_year_id?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 4,
    description:
      'kind=quarterly; counted from the start of the ecclesiastical year',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(4)
  quarter?: number;

  @ApiPropertyOptional({
    description:
      'Territory inside the actor scope: division:ID, union:ID, local_field:ID or club:ID',
    example: 'union:20',
  })
  @IsOptional()
  @Matches(REPORT_SCOPE_PATTERN)
  scope?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  club_type_id?: number;
}

export class ReportsDeliverySectionsQueryDto extends ReportsDeliveryQueryDto {
  @ApiPropertyOptional({ enum: ['all', 'attention'], default: 'all' })
  @IsOptional()
  @IsIn(['all', 'attention'])
  view?: 'all' | 'attention';

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class PeriodicSectionQueryDto {
  @ApiProperty({ enum: ['quarterly', 'annual'] })
  @IsIn(['quarterly', 'annual'])
  declare kind: 'quarterly' | 'annual';

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  ecclesiastical_year_id?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 4 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(4)
  quarter?: number;
}

export class GenerateMissingPeriodicDto {
  @ApiProperty({ enum: ['quarterly', 'annual'] })
  @IsIn(['quarterly', 'annual'])
  declare kind: 'quarterly' | 'annual';

  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  declare ecclesiastical_year_id: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 4,
    description: 'kind=quarterly',
  })
  @ValidateIf((dto: GenerateMissingPeriodicDto) => dto.kind === 'quarterly')
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(4)
  quarter?: number;

  @ApiPropertyOptional({ example: 'local_field:3' })
  @IsOptional()
  @Matches(REPORT_SCOPE_PATTERN)
  scope?: string;
}

export class ClubDeliveryQueryDto {
  @ApiPropertyOptional({
    description:
      'Only this ecclesiastical year. Without it: every started year with an enrollment of the club.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  ecclesiastical_year_id?: number;
}
