import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { REVIEW_QUEUE_SEARCH_MAX_LENGTH } from '../../common/review-queue/review-queue-filters';

/** Kinds of decisions listed by `GET /evidence-review/resolved`. */
export const RESOLVED_DECISION_KINDS = ['honor', 'class', 'proposal'] as const;
export type ResolvedDecisionKind = (typeof RESOLVED_DECISION_KINDS)[number];

/**
 * Filters of the review queues. Resolved by the database. `club_*` and
 * `local_field_id` match the member's active club assignment inside the
 * actor's scope.
 */
export class ReviewQueueFiltersDto {
  @ApiPropertyOptional({
    description:
      'Búsqueda (sin distinguir mayúsculas ni tildes) por nombre del miembro, nombre de la especialidad, clase o módulo.',
    maxLength: REVIEW_QUEUE_SEARCH_MAX_LENGTH,
    example: 'nudos',
  })
  @IsOptional()
  @IsString()
  @MaxLength(REVIEW_QUEUE_SEARCH_MAX_LENGTH)
  q?: string;

  @ApiPropertyOptional({ description: 'Campo local del club del miembro' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  local_field_id?: number;

  @ApiPropertyOptional({ description: 'Club del miembro' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  club_id?: number;

  @ApiPropertyOptional({
    description: 'Tipo de club (sección) del miembro',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  club_type_id?: number;
}

class PagedReviewQueueFiltersDto extends ReviewQueueFiltersDto {
  @ApiPropertyOptional({ minimum: 1, default: 1, description: 'Página' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 100,
    default: 20,
    description: 'Resultados por página',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class PendingEvidenceQueryDto extends PagedReviewQueueFiltersDto {
  @ApiPropertyOptional({
    enum: ['class', 'honor'],
    description:
      'Tipo de evidencia. Sin tipo, mezcla clases y especialidades (más antigua primero). Un valor desconocido devuelve una página vacía.',
  })
  @IsOptional()
  @IsString()
  type?: string;
}

export class ResolvedEvidenceQueryDto extends PagedReviewQueueFiltersDto {
  @ApiPropertyOptional({
    enum: RESOLVED_DECISION_KINDS,
    description:
      'Tipo de decisión: especialidad, requisito de clase o propuesta de instructor.',
  })
  @IsOptional()
  @IsIn(RESOLVED_DECISION_KINDS)
  type?: ResolvedDecisionKind;
}
