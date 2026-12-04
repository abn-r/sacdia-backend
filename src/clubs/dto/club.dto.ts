import {
  IsString,
  IsOptional,
  IsInt,
  IsObject,
  IsArray,
} from 'class-validator';
import { MaxLengthIfString } from '../../common/validation/max-length-if-string.decorator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';

export class CreateClubDto {
  @ApiProperty({ example: 'Club Central', description: 'Nombre del club' })
  @IsString()
  @MaxLengthIfString(50)
  declare name: string;

  @ApiPropertyOptional({ description: 'Descripción del club' })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiProperty({ example: 1, description: 'ID del campo local' })
  @IsInt()
  declare local_field_id: number;

  @ApiProperty({ example: 1, description: 'ID del distrito' })
  @IsInt()
  declare districlub_type_id: number;

  @ApiProperty({ example: 1, description: 'ID de la iglesia' })
  @IsInt()
  declare church_id: number;

  @ApiPropertyOptional({ description: 'Dirección del club' })
  @IsOptional()
  @IsString()
  address?: string;

  @ApiPropertyOptional({
    example: { lat: 19.4326, lng: -99.1332 },
    description: 'Coordenadas del club',
  })
  @IsOptional()
  @IsObject()
  coordinates?: { lat: number; lng: number };

  @ApiProperty({
    type: [Number],
    example: [1, 2],
    description:
      'IDs de club_types a habilitar. El backend crea una sección por cada tipo activo del catálogo; estos IDs marcan active=true. Aventureros y Conquistadores son opcionales. Guías Mayores (detectada por name/slug/code, nunca por club_type_id numérico) queda siempre active=true; si se omite, se inyecta. Array vacío es válido si el catálogo tiene GM; si no hay fila GM → 400 CLUB_SECTION_TYPES_REQUIRED. Catálogo vacío o id inexistente → 400 CLUB_TYPE_NOT_FOUND; no se inventa un id GM.',
  })
  @IsArray()
  @Type(() => Number)
  @IsInt({ each: true })
  declare enabled_club_type_ids: number[];
}

export class UpdateClubDto {
  @ApiPropertyOptional({ example: 'Club Actualizado' })
  @IsOptional()
  @IsString()
  @MaxLengthIfString(50)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  address?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsObject()
  coordinates?: { lat: number; lng: number };

  // No `active`: deactivating and reactivating a club are DELETE
  // /clubs/:clubId and POST /clubs/:clubId/reactivate (clubs:delete), never
  // the club board's edit.
}
