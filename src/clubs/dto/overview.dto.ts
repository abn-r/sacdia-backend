import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class AttendanceDataPointDto {
  @ApiProperty({ description: 'Year of the record' })
  declare year: number;

  @ApiProperty({ description: 'Week number (1-52)' })
  declare week: number;

  @ApiProperty({ description: 'Average attendance percentage (0-100)' })
  declare avg_pct: number;
}

export class ScoreBreakdownItemDto {
  @ApiProperty()
  declare label: string;

  @ApiProperty({ description: 'Actual value percentage (0-100)' })
  declare value_pct: number;

  @ApiProperty({ description: 'Weight in total score formula (0-1)' })
  declare weight: number;
}

export class ClubScoreDto {
  @ApiProperty({ description: 'Composite score 0-100' })
  declare value: number;

  @ApiProperty({ description: 'Letter grade: A, B+, B, C+, C, D, F' })
  declare grade: string;

  @ApiProperty({ type: [ScoreBreakdownItemDto] })
  declare breakdown: ScoreBreakdownItemDto[];
}

export class UpcomingEventDto {
  @ApiProperty()
  declare activity_id: number;

  @ApiProperty()
  declare name: string;

  @ApiProperty({ nullable: true, type: String })
  declare kind: string | null;

  @ApiProperty({ nullable: true, type: String })
  declare activity_date: string | null;

  @ApiProperty({ nullable: true, type: String })
  declare section_name: string | null;
}

export class ClubFunnelDto {
  @ApiProperty({ description: 'Pending role assignment requests' })
  declare pending_requests: number;

  @ApiProperty({ description: 'Active unit members across all sections' })
  declare active_members: number;

  @ApiProperty({
    description:
      'Members with investiture_status=APPROVED in enrollments during the active ecclesiastical year, scoped to club via unit_members → units → club_sections',
  })
  declare investidos_year: number;
}

// ─── Club history (audit log) ─────────────────────────────────────────────────

export class AuditActorDto {
  @ApiProperty({ description: 'UUID of the actor user' })
  declare user_id: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  declare name: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  declare paternal_last_name: string | null;
}

export class ClubHistoryItemDto {
  @ApiProperty({ description: 'audit_log_id serialized as string (BigInt)' })
  declare audit_log_id: string;

  @ApiProperty({
    description:
      'Type of entity affected (club, club_section, role_assignment)',
  })
  declare entity_type: string;

  @ApiProperty({ description: 'ID of the affected entity' })
  declare entity_id: string;

  @ApiProperty({ enum: ['CREATED', 'UPDATED', 'DELETED'] })
  declare action: 'CREATED' | 'UPDATED' | 'DELETED';

  @ApiPropertyOptional({ nullable: true, type: String })
  declare summary: string | null;

  @ApiPropertyOptional({ nullable: true, type: AuditActorDto })
  declare actor: AuditActorDto | null;

  @ApiProperty({ description: 'ISO 8601 timestamp' })
  declare created_at: string;

  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'Section the event is about, null for club-wide events',
  })
  declare section_id: number | null;

  @ApiProperty({
    description:
      'Stable event code the client translates: CLUB_CREATED, CLUB_UPDATED, CLUB_DEACTIVATED, CLUB_REACTIVATED, SECTION_CREATED, SECTION_UPDATED, SECTION_ENABLED, SECTION_DISABLED, CLUB_ROLE_ASSIGNED, CLUB_ROLE_UPDATED, CLUB_ROLE_REVOKED, DIRECTOR_SUCCEEDED, DIRECTOR_SUCCESSION_SCHEDULED, DIRECTOR_SUCCESSION_REPLACED, DIRECTOR_SUCCESSION_CANCELLED. Unknown events carry the raw action.',
  })
  declare kind: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: {
      oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }],
      nullable: true,
    },
    description:
      'Whitelisted derived data. Role and director events: role_name, target_name. SECTION_UPDATED: field (fee | souls_target), from, to. CLUB_UPDATED: fields (comma-joined changed keys, no values).',
  })
  declare details: Record<string, string | number | boolean | null>;
}

export class ClubHistoryResponseDto {
  @ApiProperty({ type: [ClubHistoryItemDto] })
  declare items: ClubHistoryItemDto[];

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Pass as cursor= query param to fetch the next page',
  })
  declare next_cursor: string | null;
}

export class ClubOverviewResponseDto {
  @ApiProperty({
    nullable: true,
    type: [AttendanceDataPointDto],
    description:
      'Attendance series last 12 months (week-level averages), null if no data',
  })
  declare attendance: AttendanceDataPointDto[] | null;

  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'Numeric attendance average 0-100, null if no records',
  })
  declare attendance_average: number | null;

  @ApiProperty({ type: ClubScoreDto })
  declare score: ClubScoreDto;

  @ApiProperty({ type: [UpcomingEventDto] })
  declare upcoming_events: UpcomingEventDto[];

  @ApiProperty({ type: ClubFunnelDto })
  declare funnel: ClubFunnelDto;
}
