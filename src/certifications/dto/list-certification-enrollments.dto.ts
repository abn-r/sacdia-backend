import { ApiPropertyOptional } from '@nestjs/swagger';
import { certification_enrollment_status_enum } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  ENROLLMENT_SITUATIONS,
  type EnrollmentSituation,
} from '../domain/certification-enrollment-situation';

export class ListCertificationEnrollmentsDto {
  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ minimum: 1, maximum: 500, default: 500 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number = 500;

  @ApiPropertyOptional({
    description:
      'Busca por nombre, apellidos, club o sección (sin acentos ni mayúsculas, por palabras)',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ enum: certification_enrollment_status_enum })
  @IsOptional()
  @IsEnum(certification_enrollment_status_enum)
  status?: certification_enrollment_status_enum;

  @ApiPropertyOptional({
    description: 'Campo local; debe caer dentro del alcance del actor',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  local_field_id?: number;

  @ApiPropertyOptional({ enum: ENROLLMENT_SITUATIONS })
  @IsOptional()
  @IsIn(ENROLLMENT_SITUATIONS)
  situation?: EnrollmentSituation;
}

export class RequirementStatsQueryDto {
  @ApiPropertyOptional({
    description: 'Campo local; debe caer dentro del alcance del actor',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  local_field_id?: number;
}
