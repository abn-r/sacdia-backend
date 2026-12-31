import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import {
  REVIEW_REASON_MAX,
  REVIEW_REASON_MIN,
  ReviewReason,
} from '../../common/validation/review-reason.decorator';
import { PaginationDto } from '../../common/dto/pagination.dto';
import {
  InstructorNameField,
  InstructorUserIdField,
} from '../../instructors/instructor-fields';

export const PROPOSAL_REASON_MIN = REVIEW_REASON_MIN;
export const PROPOSAL_REASON_MAX = REVIEW_REASON_MAX;

/** Estados que la cola del admin puede filtrar (WITHDRAWN no le interesa al revisor). */
export enum HonorInstructorProposalQueueStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
}

/**
 * Exactamente uno de los dos (`HONOR_INSTRUCTOR_REQUIRED` si faltan,
 * `HONOR_INSTRUCTOR_AMBIGUOUS` si llegan ambos: lo decide el servicio). En una
 * propuesta `null` equivale a omitido.
 */
export class ProposeHonorInstructorDto {
  @InstructorUserIdField()
  instructorUserId?: string | null;

  @InstructorNameField()
  instructorName?: string | null;
}

export class RejectHonorInstructorProposalDto {
  @ApiProperty({
    description: 'Motivo visible para el miembro',
    minLength: PROPOSAL_REASON_MIN,
    maxLength: PROPOSAL_REASON_MAX,
    example: 'La persona propuesta no firmó el certificado.',
  })
  @ReviewReason()
  declare reason: string;
}

export class ListHonorInstructorProposalsDto extends PaginationDto {
  @ApiPropertyOptional({
    enum: HonorInstructorProposalQueueStatus,
    default: HonorInstructorProposalQueueStatus.PENDING,
  })
  @IsOptional()
  @IsEnum(HonorInstructorProposalQueueStatus)
  status?: HonorInstructorProposalQueueStatus;

  @ApiPropertyOptional({
    description:
      'Búsqueda (sin distinguir mayúsculas ni tildes) por nombre del miembro o de la especialidad.',
    maxLength: 100,
    example: 'primeros auxilios',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
}
