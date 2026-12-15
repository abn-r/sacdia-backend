import { OmitType, PartialType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsUUID,
  Min,
} from 'class-validator';
import { coordinator_assignment_type } from '@prisma/client';

export class CreateCoordinatorAssignmentDto {
  @IsUUID()
  user_id!: string;

  @IsEnum(coordinator_assignment_type)
  assignment_type!: coordinator_assignment_type;

  @IsOptional()
  @Transform(({ value }) => (value === undefined ? value : Number(value)))
  @IsInt()
  @Min(1)
  zone_id?: number;

  @IsOptional()
  @Transform(({ value }) => (value === undefined ? value : Number(value)))
  @IsInt()
  @Min(1)
  club_type_id?: number;

  @IsOptional()
  @Transform(({ value }) => (value === undefined ? value : Number(value)))
  @IsInt()
  @Min(1)
  club_section_id?: number;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @IsDateString()
  start_date?: string;

  @IsOptional()
  @IsDateString()
  end_date?: string;
}

export class UpdateCoordinatorAssignmentDto extends PartialType(
  OmitType(CreateCoordinatorAssignmentDto, ['end_date'] as const),
) {
  /** `null` clears the end date; omitted keeps it. */
  @IsOptional()
  @IsDateString()
  end_date?: string | null;
}

export class EndCoordinatorAssignmentDto {
  @IsOptional()
  @IsDateString()
  end_date?: string;
}

export class ReplaceCoordinatorAssignmentDto {
  @IsUUID()
  user_id!: string;

  @IsOptional()
  @IsDateString()
  start_date?: string;
}
