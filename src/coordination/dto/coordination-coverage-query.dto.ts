import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsString } from 'class-validator';
import { MaxLengthIfString } from '../../common/validation/max-length-if-string.decorator';

const toBool = ({ value }: { value: unknown }) =>
  value === undefined || value === ''
    ? undefined
    : value === true || value === 'true';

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
