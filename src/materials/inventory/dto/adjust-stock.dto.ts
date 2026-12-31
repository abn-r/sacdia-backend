import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsUUID, Min } from 'class-validator';

export const STOCK_ADJUST_MODES = ['add', 'subtract', 'set'] as const;
export type StockAdjustMode = (typeof STOCK_ADJUST_MODES)[number];

/** Body of POST /materials/inventory/:id/stock (no history is kept). */
export class AdjustStockDto {
  @ApiProperty({ enum: STOCK_ADJUST_MODES })
  @IsIn(STOCK_ADJUST_MODES)
  declare mode: StockAdjustMode;

  @ApiProperty({
    description: 'Integer >= 0 (add and subtract need >= 1)',
    minimum: 0,
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  declare qty: number;

  @ApiPropertyOptional({
    description:
      'Variant option UUID. Required when the product has variants; the product stock becomes the sum of its options.',
  })
  @IsOptional()
  @IsUUID()
  variant_option_id?: string;
}
