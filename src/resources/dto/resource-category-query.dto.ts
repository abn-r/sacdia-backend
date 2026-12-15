import { IsBoolean, IsOptional } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';

const toBoolean = ({ value }: { value: unknown }) =>
  value === 'true' || value === true;

export class ResourceCategoryQueryDto {
  @ApiPropertyOptional({
    description:
      'Incluye las categorías desactivadas (solo para quien tiene resource_categories:update; se ignora para los demás)',
  })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  includeInactive?: boolean;

  @ApiPropertyOptional({
    description:
      'Añade resource_count (recursos activos de cada categoría); no usa la caché',
  })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  with_counts?: boolean;
}
