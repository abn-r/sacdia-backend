import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { MaxLengthIfString } from '../../common/validation/max-length-if-string.decorator';

export const RBAC_LIST_DEFAULT_LIMIT = 20;
export const RBAC_LIST_MAX_LIMIT = 100;

/** Paging for the RBAC read lists (holders, history, direct grants). */
export class RbacPageQueryDto {
  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: RBAC_LIST_MAX_LIMIT,
    default: RBAC_LIST_DEFAULT_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(RBAC_LIST_MAX_LIMIT)
  limit?: number;
}

/** Paging plus a free-text search (name or email contains). */
export class RbacSearchQueryDto extends RbacPageQueryDto {
  @ApiPropertyOptional({
    maxLength: 100,
    description: 'Busca por nombre o correo (contiene, sin mayúsculas)',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLengthIfString(100)
  q?: string;
}
