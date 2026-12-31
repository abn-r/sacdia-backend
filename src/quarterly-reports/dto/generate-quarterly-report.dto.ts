import { IsInt, Max, Min } from 'class-validator';
import { INT4_MAX } from '../../common/constants/int4.constants';
import { ApiProperty } from '@nestjs/swagger';

export class GenerateQuarterlyReportDto {
  @ApiProperty({
    description: 'ID de la sección del club',
    example: 12,
    minimum: 1,
  })
  @IsInt()
  @Min(1)
  @Max(INT4_MAX)
  club_section_id!: number;

  @ApiProperty({
    description: 'ID del año eclesiástico del trimestre',
    example: 1,
    minimum: 1,
  })
  @IsInt()
  @Min(1)
  @Max(INT4_MAX)
  ecclesiastical_year_id!: number;

  @ApiProperty({
    description:
      'Trimestre del año eclesiástico (1 a 4): T1 son los 3 meses desde su fecha de inicio',
    example: 3,
    minimum: 1,
    maximum: 4,
  })
  @IsInt()
  @Min(1)
  @Max(4)
  quarter!: number;
}
