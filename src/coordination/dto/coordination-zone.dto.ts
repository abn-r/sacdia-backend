import { OmitType, PartialType } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Min,
  MinLength,
} from 'class-validator';
import { MaxLengthIfString } from '../../common/validation/max-length-if-string.decorator';

export class CreateCoordinationZoneDto {
  @IsString()
  @MinLength(2)
  @MaxLengthIfString(100)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLengthIfString(500)
  description?: string;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  /** Districts the new zone starts with (created in the same transaction). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsInt({ each: true })
  @Min(1, { each: true })
  district_ids?: number[];
}

export class UpdateCoordinationZoneDto extends PartialType(
  OmitType(CreateCoordinationZoneDto, ['district_ids'] as const),
) {}

export class PutZoneDistrictsDto {
  @IsArray()
  @ArrayMaxSize(500)
  @IsInt({ each: true })
  @Min(1, { each: true })
  district_ids!: number[];
}

export class AssignDistrictToZoneDto {
  @IsBoolean()
  @IsOptional()
  active?: boolean;
}
