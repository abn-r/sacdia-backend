import { ApiPropertyOptional, ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Matches, Max, Min } from 'class-validator';
import { REPORT_SCOPE_PATTERN } from '../../reports/report-territory-scope';

export class MomCoverageQueryDto {
  @ApiProperty({ minimum: 2020, maximum: 2100 })
  @Type(() => Number)
  @IsInt()
  @Min(2020)
  @Max(2100)
  declare year: number;

  @ApiProperty({ minimum: 1, maximum: 12 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  declare month: number;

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

export class MomSectionsQueryDto extends MomCoverageQueryDto {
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

export class MomHistoryQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 36, default: 12 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(36)
  limit?: number;
}
