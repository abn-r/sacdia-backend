import { Transform } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, IsString, Min } from 'class-validator';
import { MaxLengthIfString } from '../../common/validation/max-length-if-string.decorator';

const toNumber = ({ value }: { value: unknown }) =>
  value === undefined || value === '' ? undefined : Number(value);

const toBool = ({ value }: { value: unknown }) =>
  value === undefined || value === ''
    ? undefined
    : value === true || value === 'true';

export class CoordinationCoverageQueryDto {
  @IsOptional()
  @Transform(toNumber)
  @IsInt()
  @Min(1)
  union_id?: number;

  @IsOptional()
  @Transform(toNumber)
  @IsInt()
  @Min(1)
  division_id?: number;
}

export class CoordinatorCandidatesQueryDto {
  @IsOptional()
  @IsString()
  @MaxLengthIfString(100)
  q?: string;

  /** Super-admin only: other roles get it ignored. */
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  all_fields?: boolean;
}
