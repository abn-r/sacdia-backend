import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, IsUUID, MinLength } from 'class-validator';
import { MaxLengthIfString } from '../../../common/validation/max-length-if-string.decorator';

export class RejectComprobanteDto {
  /**
   * UUID of the comprobante to reject.
   * Must belong to the order identified by the :folio path param.
   */
  @ApiProperty({
    description: 'UUID of the comprobante to reject',
    example: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  })
  @IsUUID()
  declare comprobante_id: string;

  /**
   * Human-readable reason for rejection.
   * Required for audit purposes — reject_reason is kept permanently on the row.
   */
  @ApiProperty({
    description:
      'Reason for rejection (trimmed, 5 to 500 characters, stored permanently for audit)',
    example: 'Amount does not match the order total',
    minLength: 5,
    maxLength: 500,
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(5)
  @MaxLengthIfString(500)
  declare reject_reason: string;
}
