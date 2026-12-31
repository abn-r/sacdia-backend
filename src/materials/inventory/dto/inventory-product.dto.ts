import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

// Re-exported from catalog DTOs and extended with _count.variants for admin list view.

export class InventoryCategoryRefDto {
  @ApiProperty() declare id: string;
  @ApiProperty() declare slug: string;
  @ApiProperty() declare label: string;
}

export class InventoryProgramaRefDto {
  @ApiProperty() declare id: number;
  @ApiProperty() declare label: string;
}

export class InventoryVariantOptionDto {
  @ApiProperty() declare id: string;
  @ApiProperty() declare label: string;
  @ApiProperty() declare stock: number;
}

export class InventoryVariantDto {
  @ApiProperty() declare type: string;
  @ApiProperty({ type: [InventoryVariantOptionDto] })
  declare options: InventoryVariantOptionDto[];
}

export class InventoryLocalFieldRefDto {
  @ApiProperty() declare local_field_id: number;
  @ApiProperty() declare name: string;
}

export class InventoryProductDto {
  @ApiProperty() declare id: string;
  @ApiProperty() declare local_field_id: number;
  @ApiProperty() declare sku: string;
  @ApiProperty() declare title: string;
  @ApiPropertyOptional() description?: string | null;
  @ApiProperty({ type: InventoryCategoryRefDto })
  declare cat: InventoryCategoryRefDto;
  @ApiProperty({ type: InventoryProgramaRefDto })
  declare programa: InventoryProgramaRefDto;
  @ApiProperty() declare price_centavos: number;
  @ApiProperty() declare stock: number;
  @ApiProperty() declare active: boolean;
  @ApiProperty({
    enum: ['agotado', 'pocas', 'disponible'],
    description: 'agotado = 0, pocas = 1..5, disponible = more than 5',
  })
  declare stock_state: 'agotado' | 'pocas' | 'disponible';
  @ApiProperty({ type: InventoryLocalFieldRefDto })
  declare local_field: InventoryLocalFieldRefDto;
  @ApiProperty({
    description: 'Total number of variant records for this product',
  })
  declare variant_count: number;
  @ApiPropertyOptional({ type: InventoryVariantDto })
  variants?: InventoryVariantDto | null;
}

export class InventoryCategoryCountDto {
  @ApiProperty() declare id: string;
  @ApiProperty() declare label: string;
  @ApiProperty() declare slug: string;
  @ApiProperty() declare sort_order: number;
  @ApiProperty() declare products: number;
  @ApiProperty() declare agotados: number;
  @ApiProperty() declare pocas: number;
}

export class InventoryCountsDto {
  @ApiProperty() declare total: number;
  @ApiProperty() declare agotados: number;
  @ApiProperty() declare pocas: number;
  @ApiProperty({ type: [InventoryCategoryCountDto] })
  declare by_category: InventoryCategoryCountDto[];
}

export class InventoryViewerDto {
  @ApiProperty({ description: 'Operate mode (not supervise-only)' })
  declare can_operate: boolean;
  @ApiProperty({ description: 'The reach spans more than one local field' })
  declare multi_field: boolean;
}

export class PaginatedInventoryProductDto {
  @ApiProperty({ type: [InventoryProductDto] })
  declare data: InventoryProductDto[];
  @ApiProperty({ type: InventoryCountsDto })
  declare counts: InventoryCountsDto;
  @ApiProperty({ type: InventoryViewerDto })
  declare viewer: InventoryViewerDto;
  @ApiProperty() declare total: number;
  @ApiProperty() declare page: number;
  @ApiProperty() declare pageSize: number;
}

export class VariantStockUpdateResponseDto {
  @ApiProperty({ type: InventoryVariantOptionDto })
  declare option: InventoryVariantOptionDto;
  @ApiProperty({ type: InventoryProductDto })
  declare product: InventoryProductDto;
}
