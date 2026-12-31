import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { localFieldsWhereForActor } from '../../common/authorization/actor-territory-scope';
import {
  type NotificationViewerScope,
  scopedUsersSql,
} from '../../common/authorization/notification-audience-scope';
import { ClubAssignmentEffectivityPolicy } from '../../common/authorization/club-assignment-effectivity.policy';
import { TemporalContextFactory } from '../../common/clock/temporal-context.factory';
import { classifyLocalFieldTimezone } from '../../common/validators/iana-timezone.validator';

/** Territories a viewer can have once the admin gate passed. */
export type ViewerScope = NotificationViewerScope;

export { scopedUsersSql };

/**
 * Builds the people-in-scope predicate with the same business date that
 * `MemberTerritoryScopeService.effectiveAssignmentForScope` uses: the local
 * field itself, or the lowest-id local field of a union / division.
 */
@Injectable()
export class ScopedUsersSqlService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: ClubAssignmentEffectivityPolicy,
    private readonly contexts: TemporalContextFactory,
  ) {}

  async effectiveSql(
    scope: ViewerScope,
    alias = 'cra',
  ): Promise<Prisma.Sql | null> {
    if (scope.level === 'all') return null;
    const localField =
      scope.level === 'local_field'
        ? await this.prisma.local_fields.findUnique({
            where: { local_field_id: scope.localFieldId },
            select: { local_field_id: true, timezone: true },
          })
        : await this.prisma.local_fields.findFirst({
            where: localFieldsWhereForActor(scope),
            orderBy: { local_field_id: 'asc' },
            select: { local_field_id: true, timezone: true },
          });
    const timezone = classifyLocalFieldTimezone(localField?.timezone);
    if (!localField || !timezone.ok) return null;
    return this.policy.toSql(
      this.contexts.forLocalField({
        local_field_id: localField.local_field_id,
        timezone: timezone.value,
      }),
      alias,
    );
  }

  /** Predicate over `userAlias` matching the people of the viewer's territory. */
  async predicate(scope: ViewerScope, userAlias = 'u'): Promise<Prisma.Sql> {
    if (scope.level === 'all') return Prisma.sql`TRUE`;
    return scopedUsersSql(scope, await this.effectiveSql(scope), userAlias);
  }
}
