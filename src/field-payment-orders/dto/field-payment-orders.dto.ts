import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { MaxLengthIfString } from '../../common/validation/max-length-if-string.decorator';

export class CreateInsurancePaymentOrderDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  insurance_cycle_config_id!: number;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  beneficiary_user_ids!: string[];
}

export class CreateCamporeePaymentOrderDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  beneficiary_user_ids!: string[];
}

export class RejectPaymentOrderDto {
  @IsString()
  @IsNotEmpty()
  @MaxLengthIfString(500)
  reason!: string;
}

export enum PaymentOrderPurposeFilter {
  INSURANCE = 'INSURANCE',
  CAMPOREE = 'CAMPOREE',
}

export enum PaymentOrderStatusFilter {
  ISSUED = 'ISSUED',
  PROOF_SUBMITTED = 'PROOF_SUBMITTED',
  APPROVED = 'APPROVED',
  PROOF_REJECTED = 'PROOF_REJECTED',
  CANCELLED = 'CANCELLED',
  EXPIRED = 'EXPIRED',
}

export class ListPaymentOrdersQueryDto {
  @IsOptional()
  @IsEnum(PaymentOrderPurposeFilter)
  purpose?: PaymentOrderPurposeFilter;

  @IsOptional()
  @IsEnum(PaymentOrderStatusFilter)
  status?: PaymentOrderStatusFilter;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  camporee_id?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  union_camporee_id?: number;
}

export enum PaymentOrderQueueTab {
  TO_REVIEW = 'to_review',
  AWAITING_PAYMENT = 'awaiting_payment',
  REJECTED = 'rejected',
  ALL = 'all',
}

/**
 * Query of `GET /payment-orders/queue`. Deliberately has no `camporee_id`:
 * the tenant ids that travel in the query (`club_id`, `local_field_id`) are
 * declared with `bind` on the route, and the body/query allowlist is frozen.
 */
export class PaymentOrderQueueQueryDto {
  @IsOptional()
  @IsEnum(PaymentOrderQueueTab)
  tab?: PaymentOrderQueueTab;

  /** Only honoured with `tab=all`. */
  @IsOptional()
  @IsEnum(PaymentOrderStatusFilter)
  status?: PaymentOrderStatusFilter;

  @IsOptional()
  @IsEnum(PaymentOrderPurposeFilter)
  purpose?: PaymentOrderPurposeFilter;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  club_id?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  local_field_id?: number;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
