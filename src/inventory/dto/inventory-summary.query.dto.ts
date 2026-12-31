import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Min } from 'class-validator';

export class InventorySummaryQueryDto {
  @ApiPropertyOptional({
    description:
      'Narrows the summary to one Local Field inside the actor territory. A Local Field outside the territory answers 403.',
    example: 12,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  local_field_id?: number;
}
