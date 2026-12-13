import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import type {
  PersonInsuranceStatus,
  PersonStatusCounts,
} from '../insurance-coverage.service';

const trimString = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** Query of `GET /insurance/coverage`. */
export class InsuranceCoverageQueryDto {
  @ApiPropertyOptional({
    description:
      'Narrows the view to one Local Field inside the actor territory',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  local_field_id?: number;
}

/** Query of `GET /insurance/coverage/people`. */
export class InsuranceCoveragePeopleQueryDto {
  @ApiProperty({ minLength: 2, maxLength: 100 })
  @Transform(trimString)
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  search!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  local_field_id?: number;
}

export type InsuranceCoverageYear = {
  ecclesiastical_year_id: number;
  label: string;
  start_date: string;
  end_date: string;
};

/** Counts of the territory views: status counts plus free coverages. */
export type InsuranceCoverageCounts = PersonStatusCounts & { free: number };

export type InsuranceCoverageViewerScope = {
  level: 'all' | 'division' | 'union' | 'local_field';
  id: number | null;
};

export interface InsuranceCoverageResponse {
  viewer: {
    scope: InsuranceCoverageViewerScope;
    can_configure: boolean;
    config_local_field_id: number | null;
    can_choose_config_field: boolean;
  };
  year: InsuranceCoverageYear | null;
  totals: InsuranceCoverageCounts;
  local_fields: Array<{
    local_field_id: number;
    name: string;
    clubs_count: number;
    counts: InsuranceCoverageCounts;
    prices: Array<{
      club_type_id: number;
      club_type_name: string;
      clubs_count: number;
      insurance_cycle_config_id: number | null;
      unit_cost: string | null;
    }>;
    purchase_deadline: string | null;
    deadline_locked: boolean;
    has_payment_instructions: boolean;
  }>;
  clubs: Array<{
    club_id: number;
    name: string;
    church_name: string | null;
    local_field_id: number;
    sections: Array<{
      club_section_id: number;
      club_type_id: number;
      club_type_name: string;
      has_price: boolean;
    }>;
    counts: InsuranceCoverageCounts;
  }>;
}

export interface InsuranceCoveragePersonHit {
  user_id: string;
  name: string;
  picture: string | null;
  role_label: string;
  is_staff: boolean;
  status: PersonInsuranceStatus;
  club: { club_id: number; name: string };
  section: { club_section_id: number; club_type_name: string };
}
