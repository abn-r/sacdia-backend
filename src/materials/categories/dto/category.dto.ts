import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Admin response shape. Differs slightly from the public catalog DTO in that
 * it includes `active` (catalog only returns active) and `product_count` to
 * surface usage when deciding whether to deactivate a category.
 */
export class CategoryAdminDto {
  @ApiProperty() declare id: string;
  @ApiProperty() declare slug: string;
  @ApiProperty() declare label: string;
  @ApiPropertyOptional({ nullable: true })
  icon?: string | null;
  @ApiProperty() declare sort_order: number;
  @ApiProperty() declare active: boolean;
  @ApiProperty({
    description: 'Number of products currently using this category',
  })
  declare product_count: number;
  @ApiPropertyOptional({
    description:
      'Products of the actor field using this category. Only present when the reach is one local field.',
  })
  products_in_my_field?: number;
  @ApiPropertyOptional({
    description:
      'Local fields with at least one product in this category (list route only). Not cut by the reach: categories are shared.',
    type: 'array',
    items: {
      type: 'object',
      properties: {
        local_field_id: { type: 'number' },
        name: { type: 'string' },
      },
    },
  })
  used_by?: { local_field_id: number; name: string }[];
  @ApiPropertyOptional({
    description:
      'Whether the caller may edit or deactivate this category (list route only): operating admin roles any; a Local Field role only when no other field uses it; supervisors never.',
  })
  can_edit?: boolean;
  @ApiProperty() declare created_at: Date;
  @ApiProperty() declare updated_at: Date;
}
