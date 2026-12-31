import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AppForbiddenException,
  AppNotFoundException,
  AppUnprocessableEntityException,
} from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import {
  type ActorTerritoryScope,
  resolveActorTerritoryScope,
  usersWhereForActor,
} from '../../common/authorization/actor-territory-scope';
import { MemberTerritoryScopeService } from '../../common/authorization/member-territory-scope.service';
import {
  effectiveAssignmentForNotificationNode,
  findTerritoryAudienceAssignments,
  firstLiveClubByUser,
  usersInClubNamedWhere,
} from '../../common/authorization/notification-audience-scope';
import { getGlobalPermissions } from '../../common/authorization/permission-requirements';
import { ClubRole, GlobalRole } from '../../common/authorization/roles';
import type { ResolvedAuthorizationProfile } from '../../common/services/authorization-context.service';
import {
  ACTIVE_USER_GUARDIAN,
  GUARDIAN_MANAGED_DEPENDENT,
} from '../../guardianships/guardianship-queries';
import { clubSectionDisplayLabel } from '../../clubs/section-display';
import { chunkArray } from '../../common/utils/notification.utils';
import { ClubDataRecipientsService } from '../club-data-recipients.service';
import {
  AUDIENCES,
  buildDestPath,
  isAtOrBelow,
  type NodeLevel,
  type NotificationAudience,
  type NotificationDestinationColumns,
  userHomePath,
} from '../history/destination-path';
import { isUuid } from '../../common/utils/notification.utils';
import type { ViewerScope } from '../history/scoped-users.sql';

/** Name of the root node (super-admin anchor). */
export const SYSTEM_NODE_NAME = 'Sistema';

export type TerritoryNode = {
  level: NodeLevel;
  id: number | null;
  name: string;
  path: string;
  /** Name of the parent node; null for system and divisions. */
  parentName: string | null;
  /** Local field of the node (lf, club, section); null above it. */
  localFieldId: number | null;
};

export type NotificationViewer = {
  userId: string;
  isSuperAdmin: boolean;
  scope: ViewerScope;
  rootPath: string;
  territory: {
    level: NodeLevel;
    id: number | null;
    name: string;
    path: string;
  };
  canSend: { user: boolean; territory_role: boolean; all: boolean };
};

export type TerritoryLevel = Exclude<NodeLevel, 'system'>;

export type TerritoryTarget = {
  level: TerritoryLevel;
  id: number;
  clubTypeId?: number | null;
};

export type AudienceSets = Record<NotificationAudience, string[]>;

/** Club roles of each audience (S2). «Consejeros» = counselor only (§9.3). */
const BOARD_ROLES: readonly string[] = [
  ClubRole.DIRECTOR,
  ClubRole.DEPUTY_DIRECTOR,
  ClubRole.SECRETARY,
  ClubRole.TREASURER,
  ClubRole.SECRETARY_TREASURER,
];
const MEMBERSHIP_ROLES: readonly string[] = Object.values(ClubRole);

const ID_CHUNK = 5000;

/**
 * A recipient "has the app" when they hold an active FCM token, or when they
 * are a guardian-managed dependent whose active guardian holds one (their
 * pushes go to guardians, dependent-push-router.service.ts).
 */
export const WITH_APP_WHERE: Prisma.usersWhereInput = {
  OR: [
    { user_fcm_tokens: { some: { active: true } } },
    {
      AND: [
        GUARDIAN_MANAGED_DEPENDENT,
        {
          guardianships_as_dependent: {
            some: {
              ...ACTIVE_USER_GUARDIAN,
              guardian: { user_fcm_tokens: { some: { active: true } } },
            },
          },
        },
      ],
    },
  ],
};

/**
 * Who a manual notification reaches and from where it may be sent
 * (Notifications V2 §3.4). Shared by the compose preview and the sends.
 */
@Injectable()
export class NotificationAudienceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly memberTerritory: MemberTerritoryScopeService,
    private readonly clubDataRecipients: ClubDataRecipientsService,
  ) {}

  // ---------------------------------------------------------------------------
  // Viewer
  // ---------------------------------------------------------------------------

  /**
   * Territory of a viewer/sender. `all` → system; `division|union|local_field`
   * → that node. Anything else (no anchor) is 403 ADMIN_USER_SCOPE_MISSING.
   */
  async resolveViewer(
    profile: ResolvedAuthorizationProfile | null | undefined,
    userId: string,
  ): Promise<NotificationViewer> {
    if (!profile) {
      throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
    }
    const scope = resolveActorTerritoryScope(profile);
    const viewerScope = toViewerScope(scope);
    const anchor = await this.anchorNode(viewerScope);
    if (!anchor) {
      throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
    }
    const permissions = getGlobalPermissions(profile, {
      excludeBaseRole: false,
    });
    const isSuperAdmin = profile.authorization.grants.global_roles.some(
      (grant) => grant.role_name.toLowerCase() === GlobalRole.SUPER_ADMIN,
    );
    return {
      userId,
      isSuperAdmin: isSuperAdmin || viewerScope.level === 'all',
      scope: viewerScope,
      rootPath: anchor.path,
      territory: {
        level: anchor.level,
        id: anchor.id,
        name: anchor.name,
        path: anchor.path,
      },
      canSend: {
        user: permissions.has('notifications:send'),
        territory_role: permissions.has('notifications:broadcast'),
        all: permissions.has('notifications:broadcast'),
      },
    };
  }

  private anchorNode(scope: ViewerScope): Promise<TerritoryNode | null> {
    switch (scope.level) {
      case 'all':
        return this.loadNode('system', null);
      case 'division':
        return this.loadNode('division', scope.divisionId);
      case 'union':
        return this.loadNode('union', scope.unionId);
      case 'local_field':
        return this.loadNode('local_field', scope.localFieldId);
    }
  }

  // ---------------------------------------------------------------------------
  // Nodes
  // ---------------------------------------------------------------------------

  /** One territory node with its path, or null when it does not exist. */
  async loadNode(
    level: NodeLevel,
    id: number | null,
  ): Promise<TerritoryNode | null> {
    if (level === 'system') {
      return {
        level,
        id: null,
        name: SYSTEM_NODE_NAME,
        path: '/',
        parentName: null,
        localFieldId: null,
      };
    }
    if (typeof id !== 'number') return null;

    switch (level) {
      case 'division': {
        const row = await this.prisma.divisions.findUnique({
          where: { division_id: id },
          select: { name: true },
        });
        return row
          ? {
              level,
              id,
              name: row.name,
              path: buildDestPath({ divisionId: id }),
              parentName: null,
              localFieldId: null,
            }
          : null;
      }
      case 'union': {
        const row = await this.prisma.unions.findUnique({
          where: { union_id: id },
          select: {
            name: true,
            division_id: true,
            divisions: { select: { name: true } },
          },
        });
        return row
          ? {
              level,
              id,
              name: row.name,
              path: buildDestPath({ divisionId: row.division_id, unionId: id }),
              parentName: row.divisions?.name ?? null,
              localFieldId: null,
            }
          : null;
      }
      case 'local_field': {
        const row = await this.prisma.local_fields.findUnique({
          where: { local_field_id: id },
          select: {
            name: true,
            union_id: true,
            unions: { select: { name: true, division_id: true } },
          },
        });
        return row
          ? {
              level,
              id,
              name: row.name,
              path: buildDestPath({
                divisionId: row.unions?.division_id,
                unionId: row.union_id,
                localFieldId: id,
              }),
              parentName: row.unions?.name ?? null,
              localFieldId: id,
            }
          : null;
      }
      case 'club': {
        const row = await this.prisma.clubs.findUnique({
          where: { club_id: id },
          select: {
            name: true,
            local_field_id: true,
            local_fields: {
              select: {
                name: true,
                union_id: true,
                unions: { select: { division_id: true } },
              },
            },
          },
        });
        return row
          ? {
              level,
              id,
              name: row.name,
              path: buildDestPath({
                divisionId: row.local_fields?.unions?.division_id,
                unionId: row.local_fields?.union_id,
                localFieldId: row.local_field_id,
                clubId: id,
              }),
              parentName: row.local_fields?.name ?? null,
              localFieldId: row.local_field_id,
            }
          : null;
      }
      case 'club_section': {
        const row = await this.prisma.club_sections.findUnique({
          where: { club_section_id: id },
          select: {
            main_club_id: true,
            club_types: { select: { name: true } },
            clubs: {
              select: {
                name: true,
                local_field_id: true,
                local_fields: {
                  select: {
                    name: true,
                    union_id: true,
                    unions: { select: { division_id: true } },
                  },
                },
              },
            },
          },
        });
        if (!row?.clubs) return null;
        return {
          level,
          id,
          name: clubSectionDisplayLabel(row.clubs.name, row.club_types?.name),
          path: buildDestPath({
            divisionId: row.clubs.local_fields?.unions?.division_id,
            unionId: row.clubs.local_fields?.union_id,
            localFieldId: row.clubs.local_field_id,
            clubId: row.main_club_id,
            sectionId: id,
          }),
          parentName: row.clubs.local_fields?.name ?? null,
          localFieldId: row.clubs.local_field_id,
        };
      }
    }
  }

  /** Node at or below the viewer's anchor: 404 when missing, 403 when outside. */
  async loadNodeInScope(
    viewer: NotificationViewer,
    level: NodeLevel,
    id: number | null,
  ): Promise<TerritoryNode> {
    const node = await this.loadNode(level, id);
    if (!node) {
      throw new AppNotFoundException(ErrorCode.NOTIF_TARGET_NOT_FOUND);
    }
    if (!viewer.isSuperAdmin && !isAtOrBelow(node.path, viewer.rootPath)) {
      throw new AppForbiddenException(ErrorCode.NOTIF_TARGET_OUT_OF_SCOPE);
    }
    return node;
  }

  // ---------------------------------------------------------------------------
  // People in the viewer's territory
  // ---------------------------------------------------------------------------

  /** `users` filter of the viewer's territory (member-centric, effective roles). */
  async viewerUsersWhere(
    viewer: NotificationViewer,
  ): Promise<Prisma.usersWhereInput> {
    if (viewer.scope.level === 'all') return {};
    return usersWhereForActor(
      viewer.scope,
      await this.memberTerritory.effectiveAssignmentForScope(viewer.scope),
    );
  }

  /** Recipient of «Una persona»: exists, in scope, active. */
  async assertUserRecipient(
    viewer: NotificationViewer,
    userId: string,
  ): Promise<void> {
    if (!isUuid(userId)) {
      throw new AppNotFoundException(ErrorCode.NOTIF_TARGET_NOT_FOUND);
    }
    const user = await this.prisma.users.findUnique({
      where: { user_id: userId },
      select: { active: true },
    });
    if (!user) {
      throw new AppNotFoundException(ErrorCode.NOTIF_TARGET_NOT_FOUND);
    }
    if (viewer.scope.level !== 'all') {
      const inScope = await this.prisma.users.count({
        where: {
          AND: [{ user_id: userId }, await this.viewerUsersWhere(viewer)],
        },
      });
      if (inScope === 0) {
        throw new AppForbiddenException(ErrorCode.NOTIF_TARGET_OUT_OF_SCOPE);
      }
    }
    if (!user.active) {
      throw new AppUnprocessableEntityException(
        ErrorCode.NOTIF_RECIPIENT_INACTIVE,
      );
    }
  }

  /** Destination columns of a send to one person. */
  async userDestination(
    userId: string,
  ): Promise<NotificationDestinationColumns> {
    return {
      dest_level: 'user',
      dest_path: await userHomePath(this.prisma, userId),
    };
  }

  /** Destination columns of «Todos»: the sender's anchor node. */
  allDestination(viewer: NotificationViewer): NotificationDestinationColumns {
    return { dest_level: viewer.territory.level, dest_path: viewer.rootPath };
  }

  /** «Todos» (S1): every active user of the viewer's territory. */
  async allRecipientsWhere(
    viewer: NotificationViewer,
  ): Promise<Prisma.usersWhereInput> {
    const scoped = await this.viewerUsersWhere(viewer);
    return viewer.scope.level === 'all'
      ? { active: true }
      : { AND: [{ active: true }, scoped] };
  }

  async allRecipientIds(viewer: NotificationViewer): Promise<string[]> {
    const rows = await this.prisma.users.findMany({
      where: await this.allRecipientsWhere(viewer),
      select: { user_id: true },
      orderBy: { user_id: 'asc' },
    });
    return rows.map((row) => row.user_id);
  }

  async allPreview(
    viewer: NotificationViewer,
  ): Promise<{ people: number; with_app: number }> {
    const where = await this.allRecipientsWhere(viewer);
    const [people, withApp] = await Promise.all([
      this.prisma.users.count({ where }),
      this.prisma.users.count({ where: { AND: [where, WITH_APP_WHERE] } }),
    ]);
    return { people, with_app: withApp };
  }

  // ---------------------------------------------------------------------------
  // «Por territorio y rol» (S2)
  // ---------------------------------------------------------------------------

  /** Sections of a node, optionally of one club type. */
  sectionsWhere(target: TerritoryTarget): Prisma.club_sectionsWhereInput {
    const byType =
      typeof target.clubTypeId === 'number'
        ? { club_type_id: target.clubTypeId }
        : {};
    switch (target.level) {
      case 'club_section':
        return { club_section_id: target.id, ...byType };
      case 'club':
        return { main_club_id: target.id, ...byType };
      case 'local_field':
        return { clubs: { local_field_id: target.id }, ...byType };
      case 'union':
        return { clubs: { local_fields: { union_id: target.id } }, ...byType };
      case 'division':
        return {
          clubs: { local_fields: { unions: { division_id: target.id } } },
          ...byType,
        };
    }
  }

  /**
   * Distinct recipients per audience for a node (already validated against
   * the viewer). Club-data gate applied (FP3-03), like the club send.
   */
  async territoryAudienceSets(
    node: TerritoryNode,
    target: TerritoryTarget,
  ): Promise<AudienceSets> {
    const effective = await effectiveAssignmentForNotificationNode(
      this.memberTerritory,
      node,
    );
    const assignments = await findTerritoryAudienceAssignments(
      this.prisma,
      effective,
      this.sectionsWhere(target),
      MEMBERSHIP_ROLES,
    );

    const membership = new Set<string>();
    const board = new Set<string>();
    const counselors = new Set<string>();
    for (const row of assignments) {
      membership.add(row.user_id);
      const role = row.roles?.role_name?.toLowerCase() ?? '';
      if (BOARD_ROLES.includes(role)) board.add(row.user_id);
      if (role === ClubRole.COUNSELOR) counselors.add(row.user_id);
    }

    const parents = new Set<string>();
    for (const chunk of chunkArray([...membership], ID_CHUNK)) {
      const guardians = await this.prisma.guardianships.findMany({
        where: {
          ...ACTIVE_USER_GUARDIAN,
          dependent_user_id: { in: chunk },
          guardian: { active: true },
        },
        select: { guardian_user_id: true },
      });
      for (const row of guardians) {
        if (row.guardian_user_id) parents.add(row.guardian_user_id);
      }
    }

    const allowed = new Set(
      await this.clubDataRecipients.filterClubDataRecipients([
        ...new Set([...membership, ...parents]),
      ]),
    );
    const keep = (ids: Set<string>) => [...ids].filter((id) => allowed.has(id));
    return {
      membership: keep(membership),
      board: keep(board),
      counselors: keep(counselors),
      parents: keep(parents),
    };
  }

  /** Recipients of a territory send; 422 NOTIF_AUDIENCE_EMPTY when nobody. */
  async territoryRecipientIds(
    node: TerritoryNode,
    target: TerritoryTarget,
    audience: NotificationAudience,
  ): Promise<string[]> {
    const sets = await this.territoryAudienceSets(node, target);
    return sets[audience];
  }

  async territoryPreview(
    node: TerritoryNode,
    target: TerritoryTarget,
    audience: NotificationAudience | undefined,
  ): Promise<{
    people: number;
    with_app: number;
    by_audience: Record<NotificationAudience, number>;
  }> {
    const sets = await this.territoryAudienceSets(node, target);
    const chosen = sets[audience ?? 'membership'];
    const byAudience = Object.fromEntries(
      AUDIENCES.map((key) => [key, sets[key].length]),
    ) as Record<NotificationAudience, number>;
    return {
      people: chosen.length,
      with_app: await this.countWithApp(chosen),
      by_audience: byAudience,
    };
  }

  /** People among `userIds` who get a phone notice. */
  async countWithApp(userIds: readonly string[]): Promise<number> {
    let total = 0;
    for (const chunk of chunkArray([...new Set(userIds)], ID_CHUNK)) {
      total += await this.prisma.users.count({
        where: { user_id: { in: chunk }, ...WITH_APP_WHERE },
      });
    }
    return total;
  }

  // ---------------------------------------------------------------------------
  // Node picker and people search
  // ---------------------------------------------------------------------------

  async destinations(
    viewer: NotificationViewer,
    level: NodeLevel | undefined,
    id: number | undefined,
  ): Promise<{
    node: { level: NodeLevel; id: number | null; name: string; path: string };
    children: Array<{ level: NodeLevel; id: number; name: string }>;
    club_types: Array<{ id: number; name: string }>;
  }> {
    const node =
      level === undefined
        ? await this.loadNodeInScope(
            viewer,
            viewer.territory.level,
            viewer.territory.id,
          )
        : await this.loadNodeInScope(viewer, level, id ?? null);

    const children = await this.childrenOf(node);
    const sectionWhere: Prisma.club_sectionsWhereInput =
      node.level === 'system'
        ? {}
        : this.sectionsWhere({
            level: node.level,
            id: node.id as number,
          });
    const clubTypes = await this.prisma.club_types.findMany({
      where: { club_sections: { some: { ...sectionWhere, active: true } } },
      select: { club_type_id: true, name: true },
      orderBy: { club_type_id: 'asc' },
    });

    return {
      node: {
        level: node.level,
        id: node.id,
        name: node.name,
        path: node.path,
      },
      children,
      club_types: clubTypes.map((t) => ({ id: t.club_type_id, name: t.name })),
    };
  }

  private async childrenOf(
    node: TerritoryNode,
  ): Promise<Array<{ level: NodeLevel; id: number; name: string }>> {
    switch (node.level) {
      case 'system':
        return (
          await this.prisma.divisions.findMany({
            where: { active: true },
            select: { division_id: true, name: true },
            orderBy: { name: 'asc' },
          })
        ).map((r) => ({
          level: 'division' as const,
          id: r.division_id,
          name: r.name,
        }));
      case 'division':
        return (
          await this.prisma.unions.findMany({
            where: { active: true, division_id: node.id as number },
            select: { union_id: true, name: true },
            orderBy: { name: 'asc' },
          })
        ).map((r) => ({
          level: 'union' as const,
          id: r.union_id,
          name: r.name,
        }));
      case 'union':
        return (
          await this.prisma.local_fields.findMany({
            where: { active: true, union_id: node.id as number },
            select: { local_field_id: true, name: true },
            orderBy: { name: 'asc' },
          })
        ).map((r) => ({
          level: 'local_field' as const,
          id: r.local_field_id,
          name: r.name,
        }));
      case 'local_field':
        return (
          await this.prisma.clubs.findMany({
            where: { active: true, local_field_id: node.id as number },
            select: { club_id: true, name: true },
            orderBy: { name: 'asc' },
          })
        ).map((r) => ({ level: 'club' as const, id: r.club_id, name: r.name }));
      case 'club':
        return (
          await this.prisma.club_sections.findMany({
            where: { active: true, main_club_id: node.id as number },
            select: {
              club_section_id: true,
              club_types: { select: { name: true } },
            },
            orderBy: { club_type_id: 'asc' },
          })
        ).map((r) => ({
          level: 'club_section' as const,
          id: r.club_section_id,
          name: r.club_types?.name ?? String(r.club_section_id),
        }));
      case 'club_section':
        return [];
    }
  }

  /** «Nombre, correo o club»: active people of the viewer's territory. */
  async searchPeople(
    viewer: NotificationViewer,
    q: string,
    limit: number,
  ): Promise<
    Array<{
      user_id: string;
      name: string;
      email: string | null;
      club_name: string | null;
      section_name: string | null;
      has_app: boolean;
    }>
  > {
    const terms = q.trim().split(/\s+/).filter(Boolean).slice(0, 5);
    const termWhere = (term: string): Prisma.usersWhereInput => ({
      OR: [
        { name: { contains: term, mode: 'insensitive' } },
        { paternal_last_name: { contains: term, mode: 'insensitive' } },
        { maternal_last_name: { contains: term, mode: 'insensitive' } },
        { email: { contains: term, mode: 'insensitive' } },
        usersInClubNamedWhere(term),
      ],
    });
    const rows = await this.prisma.users.findMany({
      where: {
        AND: [await this.allRecipientsWhere(viewer), ...terms.map(termWhere)],
      },
      select: {
        user_id: true,
        name: true,
        paternal_last_name: true,
        email: true,
        user_fcm_tokens: {
          where: { active: true },
          select: { fcm_token_id: true },
          take: 1,
        },
      },
      orderBy: [{ name: 'asc' }, { paternal_last_name: 'asc' }],
      take: limit,
    });

    const clubs = await firstLiveClubByUser(
      this.prisma,
      rows.map((row) => row.user_id),
    );
    return rows.map((row) => {
      const club = clubs.get(row.user_id);
      return {
        user_id: row.user_id,
        name: personName(row),
        email: row.email,
        club_name: club?.clubName ?? null,
        section_name: club?.clubTypeName ?? null,
        has_app: row.user_fcm_tokens.length > 0,
      };
    });
  }
}

/** Only anchored territories (or all) may view or send notifications. */
export function toViewerScope(scope: ActorTerritoryScope): ViewerScope {
  if (
    scope.level === 'all' ||
    scope.level === 'division' ||
    scope.level === 'union' ||
    scope.level === 'local_field'
  ) {
    return scope;
  }
  throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
}

export function personName(row: {
  name: string | null;
  paternal_last_name: string | null;
}): string {
  return [row.name, row.paternal_last_name]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(' ');
}
