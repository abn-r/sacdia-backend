import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';
import {
  AUDIT_CATEGORIES,
  type AuditCategory,
} from '../audit-log-classification';
import { MaxLengthIfString } from '../../common/validation/max-length-if-string.decorator';

const UUID_OR_NONE =
  /^(none|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** Filters shared by the list and the counts endpoints (no kind/paging). */
export class AdminAuditLogFiltersQueryDto {
  @ApiPropertyOptional({ description: 'Filter by entity_type' })
  @IsOptional()
  @IsString()
  @MaxLengthIfString(50)
  entity_type?: string;

  @ApiPropertyOptional({
    description:
      'Filter by actor user UUID, or `none` for rows without an actor',
  })
  @IsOptional()
  @IsString()
  @Matches(UUID_OR_NONE)
  actor_user_id?: string;

  @ApiPropertyOptional({
    description: 'Filter by action (CREATED, UPDATED, DELETED, or domain)',
  })
  @IsOptional()
  @IsString()
  @MaxLengthIfString(64)
  action?: string;

  @ApiPropertyOptional({ enum: ['succeeded', 'failed'] })
  @IsOptional()
  @IsIn(['succeeded', 'failed'])
  result?: 'succeeded' | 'failed';

  @ApiPropertyOptional({ enum: ['http', 'service'] })
  @IsOptional()
  @IsIn(['http', 'service'])
  source?: 'http' | 'service';

  @ApiPropertyOptional({
    description: 'Inclusive lower bound (ISO date or datetime)',
  })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({
    description: 'Inclusive upper bound (ISO date or datetime)',
  })
  @IsOptional()
  @IsDateString()
  to?: string;

  @ApiPropertyOptional({ description: 'Filter by club_id' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  club_id?: number;

  @ApiPropertyOptional({ description: 'Filter by correlation UUID' })
  @IsOptional()
  @IsUUID()
  correlation_id?: string;

  @ApiPropertyOptional({
    description:
      'Free text (max 100). Matches summary, exact entity_id, exact audit_log_id (numeric), exact IP or the actor name',
    maxLength: 100,
  })
  @IsOptional()
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @MaxLengthIfString(100)
  q?: string;

  @ApiPropertyOptional({
    enum: AUDIT_CATEGORIES,
    description:
      'Theme of the entity_type (derived; unknown types are `other`)',
  })
  @IsOptional()
  @IsIn([...AUDIT_CATEGORIES])
  category?: AuditCategory;

  @ApiPropertyOptional({
    description: 'Rows whose affected person (target_user_id) is this user',
  })
  @IsOptional()
  @IsUUID()
  target_user_id?: string;

  @ApiPropertyOptional({
    description: 'Exact match on request_context.ip',
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MaxLengthIfString(64)
  ip?: string;

  @ApiPropertyOptional({
    description:
      'Exact entity_id; combine with entity_type for a record history',
    maxLength: 100,
  })
  @IsOptional()
  @IsString()
  @MaxLengthIfString(100)
  entity_id?: string;
}

export class ListAdminAuditLogsQueryDto extends AdminAuditLogFiltersQueryDto {
  @ApiPropertyOptional({
    enum: ['changes', 'failed', 'sessions', 'all'],
    default: 'all',
    description:
      'sessions = auth/supervised_login rows; changes = the rest that succeeded; failed = the rest that did not',
  })
  @IsOptional()
  @IsIn(['changes', 'failed', 'sessions', 'all'])
  kind?: 'changes' | 'failed' | 'sessions' | 'all';

  @ApiPropertyOptional({ default: 50, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 50;

  @ApiPropertyOptional({
    description: 'audit_log_id cursor from previous next_cursor',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d+$/)
  cursor?: string;
}

/** Period of the actors picker. */
export class ListAdminAuditActorsQueryDto {
  @ApiPropertyOptional({
    description: 'Inclusive lower bound (ISO date or datetime)',
  })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({
    description: 'Inclusive upper bound (ISO date or datetime)',
  })
  @IsOptional()
  @IsDateString()
  to?: string;
}
