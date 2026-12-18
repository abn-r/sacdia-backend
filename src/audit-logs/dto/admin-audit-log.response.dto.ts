import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AuditActorDto } from '../../clubs/dto/overview.dto';
import {
  AUDIT_CATEGORIES,
  AUDIT_CLIENTS,
  AUDIT_KINDS,
} from '../audit-log-classification';

export class AdminAuditClubDto {
  @ApiProperty()
  declare club_id: number;

  @ApiPropertyOptional({ nullable: true, type: String })
  declare name: string | null;
}

export class AdminAuditLogListItemDto {
  @ApiProperty({ description: 'audit_log_id serialized as string (BigInt)' })
  declare audit_log_id: string;

  @ApiProperty()
  declare entity_type: string;

  @ApiProperty()
  declare entity_id: string;

  @ApiProperty()
  declare action: string;

  @ApiProperty()
  declare result: string;

  @ApiProperty()
  declare source: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  declare summary: string | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  declare club_id: number | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  declare correlation_id: string | null;

  @ApiPropertyOptional({ nullable: true, type: AuditActorDto })
  declare actor: AuditActorDto | null;

  @ApiProperty({ description: 'ISO 8601 timestamp' })
  declare created_at: string;

  @ApiProperty({
    description:
      'user, anonymous, system, guardian_acting, supervised_user, linked_device, released_user',
  })
  declare actor_kind: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Role of the actor when acting',
  })
  declare actor_role_name: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: AuditActorDto,
    description: 'Affected person (target_user_id)',
  })
  declare target: AuditActorDto | null;

  @ApiPropertyOptional({
    nullable: true,
    type: AuditActorDto,
    description:
      'Who the actor represented: the dependent while a guardian acts (request_context.acting_for.dependent_user_id, else target_user_id). Null otherwise',
  })
  declare on_behalf_of: AuditActorDto | null;

  @ApiPropertyOptional({ nullable: true, type: AdminAuditClubDto })
  declare club: AdminAuditClubDto | null;

  @ApiProperty({
    enum: AUDIT_CATEGORIES,
    description:
      'Theme. HTTP rows with entity_type `admin` or `[REDACTED]` are classified by the route segment after /admin/ in the summary; unknown -> other',
  })
  declare category: string;

  @ApiProperty({ enum: AUDIT_KINDS })
  declare kind: string;

  @ApiPropertyOptional({
    enum: AUDIT_CLIENTS,
    nullable: true,
    description:
      'Where the action came from. `system` only for the system actor or a service row with no actor; null = unknown (a person acted but no User-Agent was stored)',
  })
  declare client: string | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  declare status_code: number | null;

  @ApiProperty({
    description:
      'Data points that changed: before/after -> keys whose value differs; added/removed -> added+removed lengths; from_X/to_X pairs count once; flat -> number of keys; 0 when no object',
  })
  declare changes_count: number;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Masked identifier of a login attempt',
  })
  declare login_identifier: string | null;
}

export class AdminAuditLogPageDto {
  @ApiProperty({ type: [AdminAuditLogListItemDto] })
  declare items: AdminAuditLogListItemDto[];

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Pass as cursor= to fetch the next page',
  })
  declare next_cursor: string | null;
}

export class AdminAuditLogDetailDto extends AdminAuditLogListItemDto {
  @ApiPropertyOptional({
    nullable: true,
    type: 'object',
    additionalProperties: true,
    description: 'Domain changes only. Never a request body.',
  })
  declare changes: Record<string, unknown> | null;

  @ApiPropertyOptional({
    nullable: true,
    type: 'object',
    additionalProperties: true,
  })
  declare request_context: Record<string, unknown> | null;
}

export class AdminAuditPivotsDto {
  @ApiPropertyOptional({ nullable: true, type: Number })
  declare actor: number | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  declare target: number | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  declare entity: number | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  declare ip: number | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  declare correlation: number | null;
}

export class AdminAuditLogDetailWithPivotsDto extends AdminAuditLogDetailDto {
  @ApiProperty({
    type: AdminAuditPivotsDto,
    description:
      'Total rows sharing the actor, target, entity, IP or correlation id (no date limit); null when not applicable',
  })
  declare pivots: AdminAuditPivotsDto;
}

export class AdminAuditFailedLoginsTopDto {
  @ApiPropertyOptional({ nullable: true, type: AuditActorDto })
  declare user: AuditActorDto | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  declare login_identifier: string | null;

  @ApiProperty()
  declare count: number;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Last successful login after the last failure (ISO 8601)',
  })
  declare last_success_at: string | null;
}

export class AdminAuditCountsDto {
  @ApiProperty() declare changes: number;
  @ApiProperty() declare failed: number;
  @ApiProperty() declare sessions: number;
  @ApiProperty() declare all: number;

  @ApiProperty({ description: 'Distinct actors (no anonymous, no system)' })
  declare people: number;

  @ApiProperty({
    description: 'Rows with status_code 403 or action AUTHORIZATION_DENIED',
  })
  declare denied: number;

  @ApiPropertyOptional({ nullable: true, type: AdminAuditFailedLoginsTopDto })
  declare failed_logins_top: AdminAuditFailedLoginsTopDto | null;
}

export class AdminAuditActorCountDto extends AuditActorDto {
  @ApiProperty()
  declare count: number;
}

export class AdminAuditActorsDto {
  @ApiProperty({ type: [AdminAuditActorCountDto] })
  declare items: AdminAuditActorCountDto[];

  @ApiProperty({ description: 'Rows without actor in the period' })
  declare none_count: number;
}
