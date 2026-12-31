import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Min } from 'class-validator';

export const INSTITUTIONAL_REQUEST_SORTS = ['oldest', 'newest'] as const;
export type InstitutionalRequestSort =
  (typeof INSTITUTIONAL_REQUEST_SORTS)[number];

export class ListInstitutionalCertificateRequestsQueryDto {
  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 50,
    default: 20,
    description: 'Values above 50 are clamped to 50.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number;

  @ApiPropertyOptional({
    enum: ['PENDING_REVIEW', 'APPROVED', 'REJECTED'],
    description: 'Omit for every status (the «Todas» tab).',
  })
  @IsOptional()
  @IsString()
  status?: string;

  @ApiPropertyOptional({ description: 'Institutional class id (GM-02/GM-03).' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  class_id?: number;

  @ApiPropertyOptional({
    description:
      'Applicant local field (users.local_field_id, else the batch).',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  local_field_id?: number;

  @ApiPropertyOptional({ description: 'Applicant name search.' })
  @IsOptional()
  @IsString()
  q?: string;

  @ApiPropertyOptional({
    enum: INSTITUTIONAL_REQUEST_SORTS,
    description:
      'By submission date. Default: oldest with status=PENDING_REVIEW, newest otherwise.',
  })
  @IsOptional()
  @IsIn(INSTITUTIONAL_REQUEST_SORTS)
  sort?: InstitutionalRequestSort;
}
