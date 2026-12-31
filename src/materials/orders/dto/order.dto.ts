import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { OrderLineDto } from './order-line.dto';

export class OrderDto {
  @ApiProperty()
  declare id: string;

  @ApiProperty({ nullable: true })
  declare folio_referencia: string | null;

  @ApiProperty({
    enum: ['en_revision', 'aprobada', 'pagada', 'entregada', 'cancelada'],
  })
  declare estado: string;

  @ApiProperty()
  declare club_section_id: number;

  @ApiProperty()
  declare created_by: string;

  @ApiProperty({ nullable: true })
  declare approved_by: string | null;

  @ApiProperty({ nullable: true })
  declare validated_by: string | null;

  @ApiProperty({ nullable: true })
  declare delivered_by: string | null;

  @ApiProperty({ nullable: true })
  declare cancelled_by: string | null;

  @ApiProperty()
  declare subtotal_centavos: number;

  @ApiProperty()
  declare envio_centavos: number;

  @ApiProperty()
  declare total_centavos: number;

  @ApiProperty({ enum: ['recoger', 'envio'] })
  declare entrega: string;

  @ApiProperty({ nullable: true })
  declare notas: string | null;

  @ApiProperty({ nullable: true })
  declare cancel_reason: string | null;

  @ApiProperty()
  declare refund_pending: boolean;

  // Bank snapshot fields (populated at approval time)
  @ApiProperty({ nullable: true })
  declare bank_name: string | null;

  @ApiProperty({ nullable: true })
  declare bank_account_clabe: string | null;

  @ApiProperty({ nullable: true })
  declare account_holder: string | null;

  @ApiProperty({ nullable: true })
  declare pickup_address: string | null;

  @ApiProperty()
  declare created_at: Date;

  @ApiProperty({ nullable: true })
  declare approved_at: Date | null;

  @ApiProperty({ nullable: true })
  declare paid_at: Date | null;

  @ApiProperty({ nullable: true })
  declare delivered_at: Date | null;

  @ApiProperty({ nullable: true })
  declare cancelled_at: Date | null;

  @ApiProperty({ type: [OrderLineDto] })
  declare lines: OrderLineDto[];

  /**
   * Comprobantes count placeholder — will carry a signed-URL array in PR4.
   * For PR3a, always 0.
   */
  @ApiProperty({
    description: 'Number of comprobantes attached (PR4 fills the array)',
  })
  declare comprobantes_count: number;

  @ApiPropertyOptional({
    type: 'object',
    properties: {
      nombre: { type: 'string', nullable: true },
      club: { type: 'string', nullable: true },
      user_id: { type: 'string' },
    },
  })
  director?: {
    nombre: string | null;
    club: string | null;
    user_id: string;
  } | null;

  @ApiPropertyOptional({
    type: 'object',
    properties: {
      local_field_id: { type: 'number' },
      name: { type: 'string', nullable: true },
      abbreviation: { type: 'string', nullable: true },
    },
  })
  local_field?: {
    local_field_id: number;
    name: string | null;
    abbreviation: string | null;
  };

  // ---- Materiales V2 additive fields (contract §3.3 O3) --------------------
  // Optional in the class: mutation responses carry the cheap ones, only the
  // detail route (GET :folio) fills actors / viewer / collection_preview.

  @ApiPropertyOptional({
    enum: ['review', 'receipt', 'waiting_club', 'deliver', 'closed'],
  })
  stage?: string;

  @ApiPropertyOptional({ description: 'Date the order entered its step' })
  step_since?: Date;

  @ApiPropertyOptional({ nullable: true })
  refund_done_at?: Date | null;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  club?: { club_id: number; name: string } | null;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  section?: {
    club_section_id: number;
    club_type_id: number;
    club_type_name: string;
  } | null;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description:
      'created / approved / validated / delivered / cancelled / refund_done: { user_id, name } or null',
  })
  actors?: Record<string, { user_id: string; name: string } | null>;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description:
      'Only while en_revision: the account and pickup address approval will freeze',
    nullable: true,
  })
  collection_preview?: {
    account: {
      bank_name: string;
      account_holder: string;
      clabe: string;
      source: 'field' | 'materials';
    } | null;
    pickup_address: string | null;
  } | null;

  @ApiPropertyOptional({
    type: 'object',
    properties: {
      can_operate: { type: 'boolean' },
      operator_field_name: { type: 'string' },
    },
  })
  viewer?: { can_operate: boolean; operator_field_name: string };
}
