import { Injectable, Optional, ParseUUIDPipe } from '@nestjs/common';
import { AppBadRequestException } from '../errors/app.exception';
import { ErrorCode } from '../errors/error-codes';

/**
 * `ParseUUIDPipe` that answers with the shared `GUARD_ID_PARAM_INVALID` code
 * (localized) instead of Nest's English message without `code`. Same error the
 * `PermissionsGuard` returns for malformed id params.
 *
 * Pass `{ optional: true }` for optional headers/query values: `undefined`
 * goes through untouched, anything else is still validated.
 *
 * `@Optional()` is required: Nest 12 no longer inherits it from
 * `ParseUUIDPipe` when the subclass declares its own constructor, and the pipe
 * is also used as a class (`@Param('id', ParseUuidParamPipe)`), which Nest
 * instantiates through DI.
 */
@Injectable()
export class ParseUuidParamPipe extends ParseUUIDPipe {
  constructor(@Optional() options?: { optional?: boolean }) {
    super({
      ...options,
      exceptionFactory: () =>
        new AppBadRequestException(ErrorCode.GUARD_ID_PARAM_INVALID),
    });
  }
}
