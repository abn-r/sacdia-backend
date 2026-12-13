import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
} from 'class-validator';

export class ListInventoryQueryDto {
  /**
   * Local field to list. The handler reads it to scope the listing (required
   * for unscoped admins, inside the territory for union/division actors).
   * Declared here so the global `forbidNonWhitelisted` pipe does not reject it.
   */
  @ApiPropertyOptional({
    description: 'Local field to list (admins and territorial roles)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  local_field_id?: number;

  @ApiPropertyOptional({ description: 'Filter by category UUID' })
  @IsOptional()
  @IsUUID()
  cat?: string;

  @ApiPropertyOptional({
    description:
      'Stock bucket: agotado = 0, pocas = 1..5, disponible = more than 5',
    enum: ['agotado', 'pocas', 'disponible'],
  })
  @IsOptional()
  @IsIn(['agotado', 'pocas', 'disponible'])
  stock?: 'agotado' | 'pocas' | 'disponible';

  @ApiPropertyOptional({ description: 'Filter by program (club type id)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  club_type_id?: number;

  @ApiPropertyOptional({
    description: 'Active filter (default all)',
    enum: ['true', 'false', 'all'],
    default: 'all',
  })
  @IsOptional()
  @IsIn(['true', 'false', 'all'])
  active?: 'true' | 'false' | 'all';

  @ApiPropertyOptional({
    description:
      'title (default) or catalog (category order, then agotado, pocas, rest, then title)',
    enum: ['title', 'catalog'],
  })
  @IsOptional()
  @IsIn(['title', 'catalog'])
  sort?: 'title' | 'catalog';

  @ApiPropertyOptional({ description: 'Free-text search on title or SKU' })
  @IsOptional()
  @IsString()
  q?: string;

  @ApiPropertyOptional({ description: 'Page number (1-indexed)', default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({
    description:
      'Page size (max 100, or 500 when the reach is one local field)',
    default: 20,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  pageSize?: number = 20;
}
