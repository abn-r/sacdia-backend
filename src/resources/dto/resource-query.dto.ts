import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';

export const RESOURCE_SORTS = ['recent', 'name', 'size'] as const;
export type ResourceSort = (typeof RESOURCE_SORTS)[number];

export class ResourceQueryDto {
  @ApiPropertyOptional({
    description: 'Filtrar por tipo de recurso',
    enum: ['document', 'audio', 'image', 'video_link', 'text'],
  })
  @IsOptional()
  @IsString()
  @IsIn(['document', 'audio', 'image', 'video_link', 'text'])
  resource_type?: string;

  @ApiPropertyOptional({ description: 'Filtrar por ID de categoría' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  resource_category_id?: number;

  @ApiPropertyOptional({ description: 'Filtrar por ID de tipo de club' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  club_type_id?: number;

  @ApiPropertyOptional({
    description: 'Filtrar por nivel de alcance',
    enum: ['system', 'division', 'union', 'local_field'],
  })
  @IsOptional()
  @IsString()
  @IsIn(['system', 'division', 'union', 'local_field'])
  scope_level?: string;

  @ApiPropertyOptional({
    description: 'Filtrar por ID del ámbito (división, unión o campo local)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  scope_id?: number;

  @ApiPropertyOptional({ description: 'Número de página', default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({
    description: 'Resultados por página',
    default: 20,
    maximum: 100,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @ApiPropertyOptional({ description: 'Buscar por título del recurso' })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({
    description:
      'Orden: recent (más recientes; en Eliminados, por fecha de borrado), name (título A–Z), size (más pesados primero)',
    enum: RESOURCE_SORTS,
    default: 'recent',
  })
  @IsOptional()
  @IsIn(RESOURCE_SORTS)
  sort?: ResourceSort;

  @ApiPropertyOptional({
    description:
      'true = solo recursos para todos los clubes (sin tipo de club)',
  })
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  no_club_type?: boolean;
}
