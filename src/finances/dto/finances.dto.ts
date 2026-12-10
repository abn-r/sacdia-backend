import {
  IsInt,
  IsOptional,
  IsString,
  IsIn,
  IsDateString,
  Min,
  Max,
} from 'class-validator';
import { MaxLengthIfString } from '../../common/validation/max-length-if-string.decorator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';

export class CreateFinanceDto {
  @ApiProperty({ description: 'Año del movimiento' })
  @IsInt()
  declare year: number;

  @ApiProperty({ description: 'Mes del movimiento (1-12)' })
  @IsInt()
  @Min(1)
  @Max(12)
  declare month: number;

  @ApiProperty({ description: 'Monto del movimiento (en centavos)' })
  @IsInt()
  declare amount: number;

  @ApiPropertyOptional({ description: 'Descripción del movimiento' })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiProperty({
    description: 'Tipo de club (1=Aventureros, 2=Conquistadores, 3=GM)',
  })
  @IsInt()
  declare club_type_id: number;

  @ApiProperty({ description: 'ID de la categoría financiera' })
  @IsInt()
  declare finance_category_id: number;

  @ApiProperty({ description: 'Fecha del movimiento' })
  @IsDateString()
  declare finance_date: string;

  @ApiProperty({
    description: 'ID de la sección del club (FK a club_sections)',
  })
  @IsInt()
  declare club_section_id: number;

  @ApiPropertyOptional({
    description:
      'Justificación para movimiento en período cerrado (solo admin)',
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @MaxLengthIfString(500)
  post_closing_note?: string;
}

export class UpdateFinanceDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  amount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  finance_category_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  finance_date?: string;

  @ApiPropertyOptional({
    description:
      'Justificación para movimiento en período cerrado (solo admin)',
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @MaxLengthIfString(500)
  post_closing_note?: string;
}

export class FinanceFiltersDto {
  @ApiPropertyOptional({ description: 'Filtrar por año' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  year?: number;

  @ApiPropertyOptional({ description: 'Filtrar por mes (1-12)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  month?: number;

  @ApiPropertyOptional({ description: 'Filtrar por tipo de club' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  clubTypeId?: number;

  @ApiPropertyOptional({ description: 'Filtrar por categoría' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  categoryId?: number;

  @ApiPropertyOptional({ description: 'Filtrar por sección del club' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  clubSectionId?: number;

  @ApiPropertyOptional({
    description: 'Tipo de movimiento',
    enum: ['income', 'expense'],
  })
  @IsOptional()
  @IsIn(['income', 'expense'])
  type?: 'income' | 'expense';

  @ApiPropertyOptional({
    description: 'Búsqueda por descripción o nombre de categoría',
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @MaxLengthIfString(200)
  search?: string;

  @ApiPropertyOptional({
    description:
      'changed: activos con historial tras el cierre; deleted: eliminados tras el cierre',
    enum: ['changed', 'deleted'],
  })
  @IsOptional()
  @IsIn(['changed', 'deleted'])
  postClosing?: 'changed' | 'deleted';
}

/**
 * Query of `GET /clubs/:clubId/finances`. Keeps every name the app and the
 * panel already send (`year`, `month`, `clubTypeId`, `categoryId`,
 * `club_section_id`, `page`, `limit`) with the same number conversion. `page`
 * and `limit` carry no range on purpose: the route always tolerated `page=0`
 * and capped `limit` at 100 instead of rejecting it.
 */
export class FinanceListQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  year?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  month?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  clubTypeId?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  categoryId?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  club_section_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  page?: number;

  @ApiPropertyOptional({ description: 'Máximo 100 (se recorta)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  limit?: number;

  @ApiPropertyOptional({ enum: ['income', 'expense'] })
  @IsOptional()
  @IsIn(['income', 'expense'])
  type?: 'income' | 'expense';

  @ApiPropertyOptional({
    description: 'Descripción o nombre de categoría (máx. 200)',
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @MaxLengthIfString(200)
  search?: string;

  @ApiPropertyOptional({
    description:
      'changed: activos con historial tras el cierre; deleted: eliminados tras el cierre',
    enum: ['changed', 'deleted'],
  })
  @IsOptional()
  @IsIn(['changed', 'deleted'])
  post_closing?: 'changed' | 'deleted';
}
