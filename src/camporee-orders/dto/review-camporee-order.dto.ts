import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { MaxLengthIfString } from '../../common/validation/max-length-if-string.decorator';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class RejectCamporeeOrderDto {
  @ApiProperty({ minLength: 5, maxLength: 500 })
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim() : (value as unknown),
  )
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason!: string;
}

export class AuthorizeWithoutProofDto {
  @ApiProperty({ minLength: 5, maxLength: 500 })
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim() : (value as unknown),
  )
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason!: string;
}

export class CancelCamporeeOrderDto {
  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLengthIfString(500)
  reason?: string;
}
