import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class DirectorSummaryDto {
  @ApiProperty()
  declare nombre: string;

  @ApiProperty()
  declare club: string;
}

export class OrderSummaryDto {
  @ApiProperty()
  declare id: string;

  @ApiProperty({ nullable: true })
  declare folio_referencia: string | null;

  @ApiProperty({
    enum: ['en_revision', 'aprobada', 'pagada', 'entregada', 'cancelada'],
  })
  declare estado: string;

  @ApiProperty()
  declare created_at: Date;

  @ApiProperty({
    description:
      'Who made the order. The app offers paying and cancelling only to them',
  })
  declare created_by: string;

  @ApiProperty({ type: DirectorSummaryDto })
  declare director: DirectorSummaryDto;

  @ApiProperty()
  declare subtotal_centavos: number;

  @ApiProperty()
  declare total_centavos: number;
}

/**
 * Materiales V2 additive fields of the list rows (contract §3.2). The app
 * ignores them; the panel reads them. Optional in the class so every caller
 * that builds a bare `OrderSummaryDto` keeps compiling.
 */
export class OrderSummaryV2Dto extends OrderSummaryDto {
  @ApiPropertyOptional({
    enum: ['review', 'receipt', 'waiting_club', 'deliver', 'closed'],
  })
  stage?: string;

  @ApiPropertyOptional({ description: 'ISO date the order entered its step' })
  step_since?: Date;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  local_field?: {
    local_field_id: number;
    name: string;
    abbreviation: string | null;
  };

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  club?: { club_id: number; name: string };

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  section?: {
    club_section_id: number;
    club_type_id: number;
    club_type_name: string;
  };

  @ApiPropertyOptional({ enum: ['recoger', 'envio'] })
  entrega?: string;

  @ApiPropertyOptional() lines_count?: number;
  @ApiPropertyOptional() unresolved_lines?: number;
  @ApiPropertyOptional() pieces?: number;

  @ApiPropertyOptional({
    type: 'object',
    properties: {
      pending: { type: 'number' },
      rejected: { type: 'number' },
      mismatch: {
        type: 'boolean',
        description:
          'Latest pending receipt declares an amount different from the order total (shown, never blocks)',
      },
    },
  })
  receipts?: { pending: number; rejected: number; mismatch: boolean };

  @ApiPropertyOptional({
    description:
      'The order carries its frozen bank snapshot (written at approval); false in en_revision',
  })
  has_payment_data?: boolean;

  @ApiPropertyOptional({
    description:
      'en_revision only: a line that is not unavailable asks for more pieces than the stock today',
  })
  shortage?: boolean;

  @ApiPropertyOptional({ nullable: true }) approved_at?: Date | null;
  @ApiPropertyOptional({ nullable: true }) paid_at?: Date | null;
  @ApiPropertyOptional({ nullable: true }) delivered_at?: Date | null;
  @ApiPropertyOptional({ nullable: true }) cancelled_at?: Date | null;
  @ApiPropertyOptional({ nullable: true }) cancel_reason?: string | null;
  @ApiPropertyOptional() refund_pending?: boolean;
  @ApiPropertyOptional({ nullable: true }) refund_done_at?: Date | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Amount of the approved receipt (centavos)',
  })
  paid_centavos?: number | null;
}

export class PaginatedOrdersDto {
  @ApiProperty({ type: [OrderSummaryV2Dto] })
  declare data: OrderSummaryV2Dto[];

  @ApiProperty()
  declare total: number;

  @ApiProperty()
  declare page: number;

  @ApiProperty()
  declare pageSize: number;
}
