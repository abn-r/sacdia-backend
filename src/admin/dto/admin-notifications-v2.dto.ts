import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** Query booleans arrive as strings: only 'true'/'false' are accepted. */
const toBoolean = ({ value }: { value: unknown }) =>
  value === 'true' || value === true
    ? true
    : value === 'false' || value === false
      ? false
      : value;

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export const NOTIF_ORIGINS = ['manual', 'auto', 'all'] as const;
export const NOTIF_DEST_FILTERS = [
  'user',
  'territory_role',
  'all',
  'club_section',
] as const;
export const NOTIF_TERRITORY_LEVELS = [
  'division',
  'union',
  'local_field',
  'club',
  'club_section',
] as const;
export const NOTIF_PICKER_LEVELS = [
  'system',
  'division',
  'union',
  'local_field',
  'club',
] as const;
export const NOTIF_AUDIENCES = [
  'membership',
  'board',
  'counselors',
  'parents',
] as const;

// ---------------------------------------------------------------------------
// Reads (§3.3)
// ---------------------------------------------------------------------------

export class AdminNotificationSendsQueryDto {
  @ApiPropertyOptional({ enum: NOTIF_ORIGINS, default: 'manual' })
  @IsOptional()
  @IsIn(NOTIF_ORIGINS)
  origin?: (typeof NOTIF_ORIGINS)[number];

  @ApiPropertyOptional({ enum: NOTIF_DEST_FILTERS })
  @IsOptional()
  @IsIn(NOTIF_DEST_FILTERS)
  dest?: (typeof NOTIF_DEST_FILTERS)[number];

  @ApiPropertyOptional({ enum: [7, 30, 90, 0], default: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsIn([7, 30, 90, 0])
  days?: number;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @Transform(trim)
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ description: 'Exclusive upper day, YYYY-MM-DD' })
  @IsOptional()
  @Matches(DATE_ONLY)
  @IsISO8601({ strict: true })
  before?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 31, default: 12 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(31)
  day_count?: number;
}

export class AdminNotificationSummaryQueryDto {
  @ApiPropertyOptional({ enum: [7, 30, 90], default: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsIn([7, 30, 90])
  days?: number;
}

export class AdminNotificationRecipientsQueryDto {
  @ApiPropertyOptional({ enum: ['all', 'read', 'unread'], default: 'all' })
  @IsOptional()
  @IsIn(['all', 'read', 'unread'])
  read?: 'all' | 'read' | 'unread';

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @Transform(trim)
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 50, default: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

/** Route params of an automatic group sheet. */
export class AdminNotificationAutoGroupParamsDto {
  @ApiProperty({ description: 'YYYY-MM-DD' })
  @Matches(DATE_ONLY)
  @IsISO8601({ strict: true })
  declare day: string;

  @ApiProperty({ description: 'Notification source, e.g. activities:created' })
  @IsString()
  @MaxLength(100)
  declare source: string;
}

// ---------------------------------------------------------------------------
// Sends (§3.4)
// ---------------------------------------------------------------------------

export class AdminComposeNotificationDto {
  @ApiProperty({ maxLength: 255 })
  @IsString()
  @Transform(trim)
  @IsNotEmpty()
  @MaxLength(255)
  declare title: string;

  @ApiProperty({ maxLength: 500 })
  @IsString()
  @Transform(trim)
  @IsNotEmpty()
  @MaxLength(500)
  declare body: string;

  @ApiPropertyOptional({
    description: 'Double-click guard (one per open sheet)',
  })
  @IsOptional()
  @IsUUID()
  client_request_id?: string;
}

export class AdminSendToUserDto extends AdminComposeNotificationDto {
  @ApiProperty()
  @IsUUID()
  declare user_id: string;
}

export class AdminSendToTerritoryDto extends AdminComposeNotificationDto {
  @ApiProperty({ enum: NOTIF_TERRITORY_LEVELS })
  @IsIn(NOTIF_TERRITORY_LEVELS)
  declare level: (typeof NOTIF_TERRITORY_LEVELS)[number];

  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  declare id: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  club_type_id?: number;

  @ApiProperty({ enum: NOTIF_AUDIENCES })
  @IsIn(NOTIF_AUDIENCES)
  declare audience: (typeof NOTIF_AUDIENCES)[number];
}

export class AdminNotificationAudienceQueryDto {
  @ApiProperty({ enum: ['territory_role', 'all'] })
  @IsIn(['territory_role', 'all'])
  declare kind: 'territory_role' | 'all';

  @ApiPropertyOptional({ enum: NOTIF_TERRITORY_LEVELS })
  @ValidateIf(
    (o: AdminNotificationAudienceQueryDto) => o.kind === 'territory_role',
  )
  @IsIn(NOTIF_TERRITORY_LEVELS)
  level?: (typeof NOTIF_TERRITORY_LEVELS)[number];

  @ApiPropertyOptional()
  @ValidateIf(
    (o: AdminNotificationAudienceQueryDto) => o.kind === 'territory_role',
  )
  @Type(() => Number)
  @IsInt()
  @Min(1)
  id?: number;

  @ApiPropertyOptional()
  @ValidateIf(
    (o: AdminNotificationAudienceQueryDto) =>
      o.kind === 'territory_role' && o.club_type_id !== undefined,
  )
  @Type(() => Number)
  @IsInt()
  club_type_id?: number;

  @ApiPropertyOptional({ enum: NOTIF_AUDIENCES })
  @ValidateIf(
    (o: AdminNotificationAudienceQueryDto) =>
      o.kind === 'territory_role' && o.audience !== undefined,
  )
  @IsIn(NOTIF_AUDIENCES)
  audience?: (typeof NOTIF_AUDIENCES)[number];
}

export class AdminNotificationDestinationsQueryDto {
  @ApiPropertyOptional({ enum: NOTIF_PICKER_LEVELS })
  @IsOptional()
  @IsIn(NOTIF_PICKER_LEVELS)
  level?: (typeof NOTIF_PICKER_LEVELS)[number];

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  id?: number;
}

export class AdminNotificationPeopleQueryDto {
  @ApiProperty({ minLength: 2, maxLength: 100 })
  @IsString()
  @Transform(trim)
  @MinLength(2)
  @MaxLength(100)
  declare q: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 20, default: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  limit?: number;
}

// ---------------------------------------------------------------------------
// Automatic notices (§3.5)
// ---------------------------------------------------------------------------

export class AdminNotificationCategoryImpactQueryDto {
  @ApiProperty({ enum: ['mobileEnabled', 'defaultEnabled'] })
  @IsIn(['mobileEnabled', 'defaultEnabled'])
  declare field: 'mobileEnabled' | 'defaultEnabled';

  @ApiProperty({ type: Boolean })
  @Transform(toBoolean)
  @IsBoolean()
  declare value: boolean;
}

export class AdminNotificationCategoryHistoryQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 50, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}
