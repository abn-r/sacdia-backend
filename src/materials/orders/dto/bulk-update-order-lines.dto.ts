import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Min,
  ValidateNested,
} from 'class-validator';

export class BulkOrderLineItemDto {
  @ApiProperty({ description: 'Order line UUID' })
  @IsUUID()
  declare line_id: string;

  @ApiProperty({ enum: ['disponible', 'parcial', 'agotado'] })
  @IsIn(['disponible', 'parcial', 'agotado'])
  declare disponibilidad: 'disponible' | 'parcial' | 'agotado';

  @ApiPropertyOptional({
    type: Number,
    description:
      'Required when disponibilidad = parcial (>= 1 and <= qty). Ignored otherwise.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  qty_disponible?: number;
}

/**
 * DTO for PATCH /materials/orders/:folio/lines (bulk "Marcar N disponibles").
 * Same per-line rules as PATCH :folio/lines/:lineId, all in one transaction.
 */
export class BulkUpdateOrderLinesDto {
  @ApiProperty({ type: [BulkOrderLineItemDto], minItems: 1, maxItems: 200 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => BulkOrderLineItemDto)
  declare lines: BulkOrderLineItemDto[];
}
