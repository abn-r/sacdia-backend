import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsDateString,
  IsInt,
  IsNumber,
  Min,
  ValidateNested,
} from 'class-validator';

export class InsuranceAnnualPriceDto {
  @ApiProperty({ example: 3 })
  @IsInt()
  @Min(1)
  declare club_type_id: number;

  @ApiProperty({ example: 125.5 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  declare unit_cost: number;
}

/** Body of `PUT /insurance/annual-config`. */
export class UpsertInsuranceAnnualConfigDto {
  @ApiProperty({ example: '2026-03-31', format: 'date' })
  @IsDateString()
  declare purchase_deadline: string;

  @ApiProperty({ type: [InsuranceAnnualPriceDto] })
  @IsArray()
  @ArrayMaxSize(50)
  @ArrayUnique((price: InsuranceAnnualPriceDto) => price.club_type_id)
  @ValidateNested({ each: true })
  @Type(() => InsuranceAnnualPriceDto)
  declare prices: InsuranceAnnualPriceDto[];
}

export type InsuranceAnnualConfigView = {
  local_field: { local_field_id: number; name: string };
  year: {
    ecclesiastical_year_id: number;
    label: string;
    start_date: string;
    end_date: string;
  } | null;
  purchase_deadline: string | null;
  deadline_locked: boolean;
  timezone: string;
  club_types: Array<{
    club_type_id: number;
    club_type_name: string;
    clubs_count: number;
    insurance_cycle_config_id: number | null;
    unit_cost: string | null;
    paid_people_count: number;
  }>;
  has_payment_instructions: boolean;
  multiple_products: boolean;
};
