import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';

export class ListOrdersQueryDto {
  /**
   * Local field to list. The handler reads it to scope the listing (required
   * for unscoped admins, inside the territory for union/division actors).
   * Declared here so the global `forbidNonWhitelisted` pipe does not reject it.
   */
  @ApiProperty({
    required: false,
    description: 'Local field to list (admins and territorial roles)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  local_field_id?: number;

  @ApiProperty({
    required: false,
    enum: ['en_revision', 'aprobada', 'pagada', 'entregada', 'cancelada'],
  })
  @IsOptional()
  @IsIn(['en_revision', 'aprobada', 'pagada', 'entregada', 'cancelada'])
  estado?: 'en_revision' | 'aprobada' | 'pagada' | 'entregada' | 'cancelada';

  @ApiProperty({ required: false, description: 'Filter by club section ID' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  club_section_id?: number;

  @ApiProperty({
    required: false,
    enum: ['todo', 'waiting', 'refunds', 'closed'],
    description:
      'Work queue (panel). todo = review + receipt + deliver; waiting = ' +
      'approved and waiting for the club; refunds = cancelled after payment ' +
      'with the refund pending; closed = delivered or cancelled',
  })
  @IsOptional()
  @IsIn(['todo', 'waiting', 'refunds', 'closed'])
  queue?: 'todo' | 'waiting' | 'refunds' | 'closed';

  @ApiProperty({
    required: false,
    enum: ['review', 'receipt', 'deliver'],
    description: 'Step inside queue=todo',
  })
  @IsOptional()
  @IsIn(['review', 'receipt', 'deliver'])
  step?: 'review' | 'receipt' | 'deliver';

  @ApiProperty({
    required: false,
    enum: ['entregada', 'cancelada'],
    description: 'Outcome inside queue=closed',
  })
  @IsOptional()
  @IsIn(['entregada', 'cancelada'])
  closed?: 'entregada' | 'cancelada';

  @ApiProperty({ required: false, description: 'Filter by club ID' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  club_id?: number;

  @ApiProperty({ required: false, enum: ['recoger', 'envio'] })
  @IsOptional()
  @IsIn(['recoger', 'envio'])
  entrega?: 'recoger' | 'envio';

  @ApiProperty({
    required: false,
    enum: ['step_since', '-step_since', '-created_at'],
    description:
      'Default: step_since ascending for todo / waiting / refunds, ' +
      '-step_since for closed, -created_at without a queue',
  })
  @IsOptional()
  @IsIn(['step_since', '-step_since', '-created_at'])
  sort?: 'step_since' | '-step_since' | '-created_at';

  @ApiProperty({
    required: false,
    description: 'Free text: folio, club name or director name',
  })
  @IsOptional()
  @IsString()
  q?: string;

  @ApiProperty({ required: false, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiProperty({ required: false, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}
