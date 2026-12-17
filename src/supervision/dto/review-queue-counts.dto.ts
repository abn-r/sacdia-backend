import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';

const COUNT_DESCRIPTION =
  'Pending items of this queue for the actor, equal to what its list endpoint returns in the pending state. null when the actor cannot open the queue (or the count failed).';

/** One count per review queue; `null` means "not visible to this actor". */
export class ReviewQueueCountsDto {
  @ApiProperty({ type: Number, nullable: true, description: COUNT_DESCRIPTION })
  transfers!: number | null;

  @ApiProperty({ type: Number, nullable: true, description: COUNT_DESCRIPTION })
  role_assignments!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Pending membership requests: every section the actor approves (club_members:approve), or the consent verify work of a verify-only reviewer (consent:verify).',
  })
  membership!: number | null;

  @ApiProperty({ type: Number, nullable: true, description: COUNT_DESCRIPTION })
  club_enrollments!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Honors in PENDING_REVIEW with submitted_at set, in the actor section scope: the same rule and scope as `honor.pending` of GET /evidence-review/summary and `type=honor` of GET /evidence-review/pending.',
  })
  honors!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Class requirements in SUBMITTED only (honors are counted in `honors`, never twice): the same rule and scope as `class.pending` of GET /evidence-review/summary.',
  })
  evidence!: number | null;

  @ApiProperty({ type: Number, nullable: true, description: COUNT_DESCRIPTION })
  instructor_proposals!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'PEOPLE with status PENDING in the current ecclesiastical year (sum of pending_count of the authorizer list).',
  })
  investitures!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Pending certificate import batches.',
  })
  certificate_imports!: number | null;

  @ApiProperty({ type: Number, nullable: true, description: COUNT_DESCRIPTION })
  institutional_certificates!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Certification requirements in status SUBMITTED.',
  })
  certification_requirements!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Rows of the final certification tray (submitted for final review plus approved awaiting certification).',
  })
  certification_final!: number | null;

  @ApiProperty({ type: Number, nullable: true, description: COUNT_DESCRIPTION })
  service_credentials!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Annual folders awaiting evaluation.',
  })
  evidence_folders!: number | null;
}

const OLDEST_DESCRIPTION =
  'ISO timestamp of the oldest pending item of this queue, read from the same where as its count. null when the count is null or 0, or when the read failed.';

/** Date of the oldest pending item per review queue; same keys as the counts. */
export class ReviewQueueOldestDto {
  @ApiProperty({
    type: String,
    nullable: true,
    description: OLDEST_DESCRIPTION,
  })
  transfers!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: OLDEST_DESCRIPTION,
  })
  role_assignments!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: OLDEST_DESCRIPTION,
  })
  membership!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: OLDEST_DESCRIPTION,
  })
  club_enrollments!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: OLDEST_DESCRIPTION,
  })
  honors!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: OLDEST_DESCRIPTION,
  })
  evidence!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: OLDEST_DESCRIPTION,
  })
  instructor_proposals!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: OLDEST_DESCRIPTION,
  })
  investitures!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: OLDEST_DESCRIPTION,
  })
  certificate_imports!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: OLDEST_DESCRIPTION,
  })
  institutional_certificates!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: OLDEST_DESCRIPTION,
  })
  certification_requirements!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: OLDEST_DESCRIPTION,
  })
  certification_final!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: OLDEST_DESCRIPTION,
  })
  service_credentials!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: OLDEST_DESCRIPTION,
  })
  evidence_folders!: string | null;
}

export class ReviewQueueCountsQueryDto {
  @ApiPropertyOptional({
    enum: ['oldest'],
    description:
      'oldest: also return `oldest`, the date of the oldest pending item of each queue. Without it the response has no `oldest` key.',
  })
  @IsOptional()
  @IsIn(['oldest'])
  include?: 'oldest';
}

export class ReviewQueueCountsDataDto {
  @ApiProperty({ type: ReviewQueueCountsDto })
  counts!: ReviewQueueCountsDto;

  @ApiPropertyOptional({
    type: ReviewQueueOldestDto,
    description: 'Only with `include=oldest`.',
  })
  oldest?: ReviewQueueOldestDto;
}

export class ReviewQueueCountsResponseDto {
  @ApiProperty({ example: 'success' })
  status!: 'success';

  @ApiProperty({ type: ReviewQueueCountsDataDto })
  data!: ReviewQueueCountsDataDto;
}

/** One section of the membership badge, with what waits in it for the actor. */
export class MembershipPendingSectionDto {
  @ApiProperty({ example: 12 })
  club_section_id!: number;

  @ApiProperty({ type: String, nullable: true, example: 'Club Orión' })
  club_name!: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'Conquistadores' })
  club_type_name!: string | null;

  @ApiProperty({
    example: 2,
    description:
      'Pending membership requests of this section counted like the membership badge (approvers: every pending request; verify-only reviewers: the consent verify work).',
  })
  pending!: number;

  @ApiProperty({
    enum: ['approve', 'verify-only'],
    description:
      'How the badge counts this section for the actor: approve scope, or consent verify work only.',
  })
  mode!: 'approve' | 'verify-only';
}

export class MembershipPendingSectionsDataDto {
  @ApiProperty({ type: [MembershipPendingSectionDto] })
  sections!: MembershipPendingSectionDto[];
}

export class MembershipPendingSectionsResponseDto {
  @ApiProperty({ example: 'success' })
  status!: 'success';

  @ApiProperty({ type: MembershipPendingSectionsDataDto })
  data!: MembershipPendingSectionsDataDto;
}
