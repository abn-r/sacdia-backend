import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Min } from 'class-validator';

export class YearEndOverviewQueryDto {
  @ApiPropertyOptional({
    description:
      'Año eclesiástico a mostrar. Por defecto: el año que terminó y aún no cierra, o el que cubre hoy.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  ecclesiastical_year_id?: number;
}
