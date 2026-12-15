import {
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  ValidateIf,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { MaxLengthIfString } from '../../common/validation/max-length-if-string.decorator';

/**
 * Editable data of a resource (Resources V2). The type and the scope are not
 * changed here, and delete / restore have their own routes: `active`,
 * `scope_level`, `scope_id` and `resource_type` are rejected by the global
 * `forbidNonWhitelisted` pipe. `null` clears the category or the club type
 * («Sin categoría», «Todos los clubes»); omitting a field keeps it.
 */
export class UpdateResourceDto {
  @ApiPropertyOptional({ description: 'Título del recurso', maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLengthIfString(255)
  title?: string;

  @ApiPropertyOptional({ description: 'Descripción del recurso' })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({
    description: 'ID de la categoría; null = sin categoría',
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((o: UpdateResourceDto) => o.resource_category_id !== null)
  @Type(() => Number)
  @IsInt()
  resource_category_id?: number | null;

  @ApiPropertyOptional({
    description: 'ID del tipo de club; null = todos los clubes',
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((o: UpdateResourceDto) => o.club_type_id !== null)
  @Type(() => Number)
  @IsInt()
  club_type_id?: number | null;

  @ApiPropertyOptional({
    description: 'URL externa para recursos de tipo video_link',
    maxLength: 1000,
  })
  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLengthIfString(1000)
  external_url?: string;

  @ApiPropertyOptional({
    description: 'Contenido de texto para recursos de tipo text',
  })
  @IsOptional()
  @IsString()
  content?: string;
}
