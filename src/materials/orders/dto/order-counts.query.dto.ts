import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsOptional, Min } from 'class-validator';
import { Type } from 'class-transformer';

export class OrderCountsQueryDto {
  @ApiProperty({
    required: false,
    description: 'Narrow the counters to one local field inside your reach',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  local_field_id?: number;
}
