import { applyDecorators } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MinLength } from 'class-validator';
import { MaxLengthIfString } from '../common/validation/max-length-if-string.decorator';
import { i18nValidationMessage } from 'nestjs-i18n';

/** New passwords only. Existing 8–11 char accounts can still login and rotate. */
export const NEW_PASSWORD_MIN_LENGTH = 12;
export const NEW_PASSWORD_MAX_LENGTH = 128;
// Special character: anything that is not a letter, combining mark, number or
// whitespace. The app and the admin panel replicate this exact rule.
export const NEW_PASSWORD_COMPLEXITY =
  /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^\p{L}\p{M}\p{N}\s])/u;

const DEFAULT_DESCRIPTION =
  'Contraseña (mínimo 12 caracteres, mayúscula, minúscula, número y carácter especial: cualquiera que no sea letra, número ni espacio)';

export function IsNewPassword(
  api: { description?: string; example?: string } = {},
): PropertyDecorator {
  return applyDecorators(
    ApiProperty({
      description: api.description ?? DEFAULT_DESCRIPTION,
      example: api.example ?? 'Password123!',
      minLength: NEW_PASSWORD_MIN_LENGTH,
      maxLength: NEW_PASSWORD_MAX_LENGTH,
    }),
    IsString(),
    MinLength(NEW_PASSWORD_MIN_LENGTH, {
      message: i18nValidationMessage('errors.VALIDATION.password_min_length', {
        min: NEW_PASSWORD_MIN_LENGTH,
      }),
    }),
    MaxLengthIfString(NEW_PASSWORD_MAX_LENGTH),
    Matches(NEW_PASSWORD_COMPLEXITY, {
      message: i18nValidationMessage('errors.VALIDATION.password_format'),
    }),
  );
}
