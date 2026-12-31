import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { ValidateBy, ValidationOptions } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

/**
 * One rule for the reason (or comment) a reviewer must give when a review
 * queue rejects or returns an item: 5 to 500 characters once trimmed.
 * Whitespace-only text fails. Approving is not covered by this rule.
 */
export const REVIEW_REASON_MIN = 5;
export const REVIEW_REASON_MAX = 500;

const MESSAGE_KEY = 'errors.VALIDATION.reject_reason_length';

export function isValidReviewReason(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const length = value.trim().length;
  return length >= REVIEW_REASON_MIN && length <= REVIEW_REASON_MAX;
}

function reviewReasonOptions(options?: ValidationOptions): ValidationOptions {
  return {
    message: i18nValidationMessage(MESSAGE_KEY, {
      min: REVIEW_REASON_MIN,
      max: REVIEW_REASON_MAX,
    }),
    ...options,
  };
}

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/**
 * Required rejection reason: trimmed, 5-500 characters. A missing or
 * non-string value reports the same single message.
 */
export function ReviewReason(options?: ValidationOptions): PropertyDecorator {
  return applyDecorators(
    Transform(trimString),
    ValidateBy(
      {
        name: 'reviewReason',
        constraints: [REVIEW_REASON_MIN, REVIEW_REASON_MAX],
        validator: { validate: (value: unknown) => isValidReviewReason(value) },
      },
      reviewReasonOptions(options),
    ),
  );
}

/**
 * Same rule, but only when `isRejection(dto)` is true (a DTO that carries an
 * `action` or `decision`). Otherwise the field stays optional and, when sent,
 * only has to be a string of at most 500 characters, as approve comments were.
 */
export function ReviewReasonWhen<T extends object = Record<string, unknown>>(
  isRejection: (dto: T) => boolean,
  options?: ValidationOptions,
): PropertyDecorator {
  return applyDecorators(
    Transform(trimString),
    ValidateBy(
      {
        name: 'reviewReason',
        constraints: [REVIEW_REASON_MIN, REVIEW_REASON_MAX],
        validator: {
          validate: (value: unknown, args) => {
            if (isRejection(args?.object as T)) {
              return isValidReviewReason(value);
            }
            return (
              value === undefined ||
              value === null ||
              (typeof value === 'string' && value.length <= REVIEW_REASON_MAX)
            );
          },
        },
      },
      reviewReasonOptions(options),
    ),
  );
}
