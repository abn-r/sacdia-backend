import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { toTerritoryId } from '../common/authorization/actor-territory-scope';
import { isSuperAdminSnapshot } from '../common/authorization/role-checks';
import { GlobalRole } from '../common/authorization/roles';
import {
  AppBadRequestException,
  AppConflictException,
  AppForbiddenException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import type { AuthorizationSnapshot } from '../common/services/authorization-context.service';
import { PrismaService } from '../prisma/prisma.service';
import { escapeLikeWildcards } from '../common/utils/escape-like';
import { lockInvestitureAuthorizationPastor } from '../investiture-requests/investiture-request-lock';
import { displayName } from '../investiture-requests/investiture-communications.rules';
import {
  PASTOR_ELIGIBLE_USER_WHERE,
  pastorEligibility,
} from '../investiture-requests/investiture-pastor-eligibility';
import {
  PASTOR_CANDIDATE_QUERY_MIN,
  PASTOR_CANDIDATE_TOKEN_MIN,
} from './dto/search-pastor-candidates.dto';

const DEFAULT_SLOTS = 2;
const QUOTA_ID = 1;
const CANDIDATE_LIMIT = 20;

/** Identidad estable del candado. No depende de que exista la fila de cupo. */
export const INVESTITURE_PASTOR_QUOTA_LOCK = 'investiture-pastor-quota';

export type PastorQuotaView = {
  slots: number;
  configured: boolean;
  can_edit: boolean;
};

export type DistrictPastorView = {
  districlub_type_id: number;
  user_id: string;
  /** Nombre armado igual que en las solicitudes. `Sin nombre` si no hay datos. */
  user_name: string;
  email: string | null;
  can_authorize: boolean;
  /** Falta el rol global `pastor` activo. La asignación sigue ocupando cupo. */
  role_missing?: boolean;
  /** La cuenta está eliminada o inactiva (BCR-6). La asignación sigue ocupando cupo. */
  account_inactive?: boolean;
};

export type DistrictPastorList = {
  districlub_type_id: number;
  slots: number;
  can_assign: boolean;
  /** Clubs activos de las iglesias del distrito (el mismo origen que los autorizadores). */
  clubs_count: number;
  /** Solicitudes de autorización de esos clubs con personas en PENDING. */
  waiting_requests: number;
  pastors: DistrictPastorView[];
};

export type PastorCandidateView = {
  user_id: string;
  user_name: string;
  email: string | null;
};

export type ClubAuthorizersView = {
  club_id: number;
  districlub_type_id: number;
  resolved_from: 'church';
  authorizers: DistrictPastorView[];
};

type PastorStore = Pick<
  PrismaService,
  | 'investiture_pastor_quota'
  | 'district_investiture_pastors'
  | 'users'
  | 'users_roles'
> & {
  $queryRaw: PrismaService['$queryRaw'];
  $executeRaw: PrismaService['$executeRaw'];
};

/** Lo que `loadDistrict` resuelve: el acceso de quien opera y el Campo del distrito. */
type LoadedDistrict = {
  actor: AssignerAccess;
  localFieldId: number;
};

type AssignerAccess =
  | { kind: 'super-admin' }
  | { kind: 'union'; unionId: number }
  | { kind: 'field'; localFieldId: number };

@Injectable()
export class DistrictInvestiturePastorService {
  constructor(private readonly prisma: PrismaService) {}

  async getQuota(
    authorization: AuthorizationSnapshot,
  ): Promise<PastorQuotaView> {
    this.assertQuotaReader(authorization);
    const row = await this.prisma.investiture_pastor_quota.findUnique({
      where: { quota_id: QUOTA_ID },
      select: { slots: true },
    });
    return {
      slots: row?.slots ?? DEFAULT_SLOTS,
      configured: row != null,
      can_edit: isSuperAdminSnapshot(authorization),
    };
  }

  async updateQuota(
    authorization: AuthorizationSnapshot,
    slots: number,
    updatedById: string,
  ): Promise<PastorQuotaView> {
    if (!isSuperAdminSnapshot(authorization)) {
      throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
    }
    if (!Number.isInteger(slots) || slots < 0) {
      throw new AppBadRequestException(
        ErrorCode.INVESTITURE_PASTOR_QUOTA_INVALID,
      );
    }
    return this.prisma.$transaction(async (tx) => {
      const store = tx as unknown as PastorStore;
      await this.lockPastorQuota(store);
      const grouped = await store.district_investiture_pastors.groupBy({
        by: ['districlub_type_id'],
        where: { active: true },
        _count: { user_id: true },
      });
      const busiest = grouped.reduce(
        (max, row) => Math.max(max, row._count.user_id),
        0,
      );
      if (slots < busiest) {
        throw new AppConflictException(
          ErrorCode.INVESTITURE_PASTOR_QUOTA_BELOW_ASSIGNMENTS,
        );
      }
      await store.investiture_pastor_quota.upsert({
        where: { quota_id: QUOTA_ID },
        create: { quota_id: QUOTA_ID, slots, updated_by_id: updatedById },
        update: { slots, updated_by_id: updatedById },
      });
      return { slots, configured: true, can_edit: true };
    });
  }

  async list(
    authorization: AuthorizationSnapshot,
    districtId: number,
  ): Promise<DistrictPastorList> {
    const { localFieldId } = await this.loadDistrict(
      authorization,
      districtId,
      'read',
    );
    // Mismo criterio que assign/remove: solo el director/asistente del Campo
    // del distrito asigna (unión y super-admin leen, el servicio los rechaza).
    const assigner = this.access(authorization, 'assign');
    const slots = await this.currentSlots(this.prisma);
    const pastors = await this.activePastors(this.prisma, districtId);
    const [clubsCount, waiting] = await Promise.all([
      this.prisma.clubs.count({
        where: { active: true, churches: { districlub_type_id: districtId } },
      }),
      this.prisma.$queryRaw<Array<{ count: number }>>(Prisma.sql`
        SELECT COUNT(*)::int AS count
        FROM "investiture_authorization_requests" r
        JOIN "club_sections" s ON s."club_section_id" = r."club_section_id"
        JOIN "clubs" c ON c."club_id" = s."main_club_id"
        JOIN "churches" ch ON ch."church_id" = c."church_id"
        WHERE ch."districlub_type_id" = ${districtId}
          AND EXISTS (
            SELECT 1 FROM "investiture_authorization_people" p
            WHERE p."request_id" = r."request_id" AND p."status" = 'PENDING'
          )
      `),
    ]);
    return {
      districlub_type_id: districtId,
      clubs_count: clubsCount,
      waiting_requests: Number(waiting?.[0]?.count ?? 0),
      slots,
      can_assign:
        assigner?.kind === 'field' &&
        assigner.localFieldId === localFieldId &&
        pastors.length < slots,
      pastors,
    };
  }

  async assign(
    authorization: AuthorizationSnapshot,
    districtId: number,
    userId: string,
    assignedById: string,
  ): Promise<DistrictPastorView> {
    const { localFieldId } = await this.loadDistrict(
      authorization,
      districtId,
      'assign',
    );
    return this.prisma.$transaction(async (tx) => {
      const store = tx as unknown as PastorStore;
      await this.lockPastorQuota(store);
      const locked = await store.$queryRaw<
        Array<{ local_field_id: number }>
      >(Prisma.sql`
        SELECT "local_field_id"
        FROM "districts"
        WHERE "districlub_type_id" = ${districtId}
        FOR UPDATE
      `);
      // El Campo del distrito se relee con el candado: un cambio confirmado
      // mientras esperábamos no puede dejar pasar un pastor de otro Campo.
      const districtLocalFieldId = locked?.[0]?.local_field_id ?? localFieldId;
      // FOR SHARE choca con el UPDATE de users: si el Campo del pastor cambia
      // en paralelo, uno espera al otro y el trigger ve la fila confirmada.
      await store.$queryRaw(Prisma.sql`
        SELECT "user_id"
        FROM "users"
        WHERE "user_id" = ${userId}::uuid
        FOR SHARE
      `);
      await this.assertPastorUser(store, userId, districtLocalFieldId);
      const existing = await store.district_investiture_pastors.findUnique({
        where: {
          districlub_type_id_user_id: {
            districlub_type_id: districtId,
            user_id: userId,
          },
        },
        select: { active: true },
      });
      if (existing?.active) {
        throw new AppConflictException(
          ErrorCode.INVESTITURE_PASTOR_ALREADY_ASSIGNED,
        );
      }
      const slots = await this.currentSlots(store);
      const count = await store.district_investiture_pastors.count({
        where: { districlub_type_id: districtId, active: true },
      });
      if (count >= slots) {
        throw new AppConflictException(ErrorCode.INVESTITURE_PASTOR_QUOTA_FULL);
      }
      if (existing) {
        await store.district_investiture_pastors.update({
          where: {
            districlub_type_id_user_id: {
              districlub_type_id: districtId,
              user_id: userId,
            },
          },
          data: { active: true, assigned_by_id: assignedById },
        });
      } else {
        await store.district_investiture_pastors.create({
          data: {
            districlub_type_id: districtId,
            user_id: userId,
            active: true,
            assigned_by_id: assignedById,
          },
        });
      }
      return this.pastorView(
        districtId,
        userId,
        true,
        (await this.identities(store, [userId])).get(userId),
      );
    });
  }

  async remove(
    authorization: AuthorizationSnapshot,
    districtId: number,
    userId: string,
  ): Promise<DistrictPastorView> {
    await this.loadDistrict(authorization, districtId, 'assign');
    return this.prisma.$transaction(async (tx) => {
      await lockInvestitureAuthorizationPastor(tx, districtId, userId);
      const store = tx as unknown as PastorStore;
      await store.$queryRaw(Prisma.sql`
        SELECT "districlub_type_id"
        FROM "districts"
        WHERE "districlub_type_id" = ${districtId}
        FOR UPDATE
      `);
      const existing = await store.district_investiture_pastors.findUnique({
        where: {
          districlub_type_id_user_id: {
            districlub_type_id: districtId,
            user_id: userId,
          },
        },
        select: { active: true },
      });
      if (!existing?.active) {
        throw new AppNotFoundException(
          ErrorCode.INVESTITURE_PASTOR_NOT_ASSIGNED,
        );
      }
      await store.district_investiture_pastors.update({
        where: {
          districlub_type_id_user_id: {
            districlub_type_id: districtId,
            user_id: userId,
          },
        },
        data: { active: false },
      });
      return this.pastorView(
        districtId,
        userId,
        false,
        (await this.identities(store, [userId])).get(userId),
      );
    });
  }

  /**
   * Candidatos a pastor para quien puede asignar (director y asistente de
   * Campo). Usa la misma regla de elegibilidad que decide quién
   * puede autorizar: cuenta activa y rol global `pastor`. Solo devuelve
   * pastores del territorio de quien busca (ver `candidateScopeWhere`). Con
   * `districtId` solo devuelve pastores del Campo de ese distrito, que es la
   * única regla con la que `assign` los acepta.
   */
  async searchCandidates(
    authorization: AuthorizationSnapshot,
    query: string,
    districtId?: number,
  ): Promise<PastorCandidateView[]> {
    const actor = this.access(authorization, 'assign');
    if (!actor) {
      throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
    }
    // Con `districtId` se autoriza el distrito igual que al asignar, antes de
    // mirar la búsqueda, y los candidatos se acotan al Campo de ese distrito.
    const scope: Prisma.usersWhereInput =
      districtId === undefined
        ? this.candidateScopeWhere(actor)
        : {
            local_field_id: (
              await this.loadDistrict(authorization, districtId, 'assign')
            ).localFieldId,
          };
    const tokens = query
      .trim()
      .split(/\s+/)
      .filter((token) => token.length > 0);
    if (
      tokens.join(' ').length < PASTOR_CANDIDATE_QUERY_MIN ||
      tokens.some((token) => token.length < PASTOR_CANDIDATE_TOKEN_MIN)
    ) {
      return [];
    }
    const patterns = tokens.map(escapeLikeWildcards);
    const rows = await this.prisma.users.findMany({
      where: {
        AND: [
          PASTOR_ELIGIBLE_USER_WHERE,
          scope,
          ...patterns.map((token): Prisma.usersWhereInput => ({
            OR: [
              { name: { contains: token, mode: 'insensitive' } },
              { paternal_last_name: { contains: token, mode: 'insensitive' } },
              { maternal_last_name: { contains: token, mode: 'insensitive' } },
              { email: { contains: token, mode: 'insensitive' } },
            ],
          })),
        ],
      },
      select: {
        user_id: true,
        email: true,
        name: true,
        paternal_last_name: true,
        maternal_last_name: true,
      },
      orderBy: [
        { name: 'asc' },
        { paternal_last_name: 'asc' },
        { user_id: 'asc' },
      ],
      take: CANDIDATE_LIMIT,
    });
    return rows.map((row) => ({
      user_id: row.user_id,
      user_name: displayName(row),
      email: row.email,
    }));
  }

  /**
   * Quien busca solo ve pastores de su Campo (solo el Campo asigna). Es la
   * misma frontera que `loadDistrict` aplica al asignar. Un
   * pastor sin Campo (`users.local_field_id` nulo) queda fuera.
   */
  private candidateScopeWhere(actor: AssignerAccess): Prisma.usersWhereInput {
    if (actor.kind === 'field') {
      return { local_field_id: actor.localFieldId };
    }
    throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
  }

  async authorizersForClub(
    authorization: AuthorizationSnapshot,
    clubId: number,
  ): Promise<ClubAuthorizersView> {
    const club = await this.prisma.clubs.findUnique({
      where: { club_id: clubId },
      select: { club_id: true, church_id: true },
    });
    if (!club) {
      throw new AppNotFoundException(
        ErrorCode.INVESTITURE_PASTOR_CLUB_NOT_FOUND,
      );
    }
    const church = await this.prisma.churches.findUnique({
      where: { church_id: club.church_id },
      select: { districlub_type_id: true },
    });
    if (!church) {
      throw new AppNotFoundException(
        ErrorCode.INVESTITURE_PASTOR_CHURCH_NOT_FOUND,
      );
    }
    await this.loadDistrict(authorization, church.districlub_type_id, 'read');
    return {
      club_id: club.club_id,
      districlub_type_id: church.districlub_type_id,
      resolved_from: 'church',
      authorizers: (
        await this.activePastors(this.prisma, church.districlub_type_id)
      ).filter((pastor) => pastor.can_authorize),
    };
  }

  private async loadDistrict(
    authorization: AuthorizationSnapshot,
    districtId: number,
    mode: 'read' | 'assign',
  ): Promise<LoadedDistrict> {
    const actor = this.access(authorization, mode);
    if (!actor) {
      throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
    }
    const district = await this.prisma.districts.findUnique({
      where: { districlub_type_id: districtId },
      select: { local_field_id: true },
    });
    if (!district) {
      throw new AppNotFoundException(
        ErrorCode.INVESTITURE_PASTOR_DISTRICT_NOT_FOUND,
      );
    }
    if (
      actor.kind === 'field' &&
      district.local_field_id !== actor.localFieldId
    ) {
      throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
    }
    if (actor.kind === 'union') {
      const field = await this.prisma.local_fields.findUnique({
        where: { local_field_id: district.local_field_id },
        select: { union_id: true },
      });
      if (!field || field.union_id !== actor.unionId) {
        throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
      }
    }
    return { actor, localFieldId: district.local_field_id };
  }

  private async assertPastorUser(
    store: PastorStore,
    userId: string,
    districtLocalFieldId: number,
  ): Promise<void> {
    const user = await store.users.findUnique({
      where: { user_id: userId },
      select: { active: true, local_field_id: true },
    });
    if (!user?.active) {
      throw new AppNotFoundException(
        ErrorCode.INVESTITURE_PASTOR_USER_NOT_FOUND,
      );
    }
    const eligibility = (await pastorEligibility(store, [userId])).get(userId);
    if (eligibility?.roleMissing !== false) {
      throw new AppBadRequestException(
        ErrorCode.INVESTITURE_PASTOR_ROLE_REQUIRED,
      );
    }
    // Un pastor solo se asigna al distrito de su propio Campo. También cubre
    // reactivar una asignación inactiva, y un pastor sin Campo queda fuera.
    if (user.local_field_id !== districtLocalFieldId) {
      throw new AppBadRequestException(
        ErrorCode.INVESTITURE_PASTOR_FIELD_MISMATCH,
      );
    }
  }

  private async lockPastorQuota(store: PastorStore): Promise<void> {
    await store.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${INVESTITURE_PASTOR_QUOTA_LOCK}, 0))`,
    );
  }

  private async currentSlots(store: PastorStore): Promise<number> {
    const row = await store.investiture_pastor_quota.findUnique({
      where: { quota_id: QUOTA_ID },
      select: { slots: true },
    });
    return row?.slots ?? DEFAULT_SLOTS;
  }

  private async activePastors(
    store: PastorStore,
    districtId: number,
  ): Promise<DistrictPastorView[]> {
    const rows = await store.district_investiture_pastors.findMany({
      where: { districlub_type_id: districtId, active: true },
      select: { user_id: true },
      orderBy: { user_id: 'asc' },
    });
    const ids = rows.map((row) => row.user_id);
    const eligibility = await pastorEligibility(store, ids);
    const identities = await this.identities(store, ids);
    return rows.map((row) => {
      const state = eligibility.get(row.user_id);
      return this.pastorView(
        districtId,
        row.user_id,
        state?.canAuthorize === true,
        identities.get(row.user_id),
        state?.roleMissing !== false,
        state?.accountInactive !== false,
      );
    });
  }

  private async identities(
    store: PastorStore,
    userIds: string[],
  ): Promise<Map<string, { user_name: string; email: string | null }>> {
    const result = new Map<
      string,
      { user_name: string; email: string | null }
    >();
    if (userIds.length === 0) {
      return result;
    }
    const rows = await store.users.findMany({
      where: { user_id: { in: userIds } },
      select: {
        user_id: true,
        email: true,
        name: true,
        paternal_last_name: true,
        maternal_last_name: true,
      },
    });
    for (const row of rows) {
      result.set(row.user_id, {
        user_name: displayName(row),
        email: row.email,
      });
    }
    return result;
  }

  private pastorView(
    districtId: number,
    userId: string,
    canAuthorize: boolean,
    identity: { user_name: string; email: string | null } | undefined,
    roleMissing = false,
    accountInactive = false,
  ): DistrictPastorView {
    return {
      districlub_type_id: districtId,
      user_id: userId,
      user_name: identity?.user_name ?? displayName({}),
      email: identity?.email ?? null,
      can_authorize: canAuthorize,
      ...(roleMissing ? { role_missing: true } : {}),
      ...(accountInactive ? { account_inactive: true } : {}),
    };
  }

  private assertQuotaReader(authorization: AuthorizationSnapshot): void {
    const roles = roleSet(authorization);
    const allowed =
      roles.has(GlobalRole.SUPER_ADMIN) ||
      roles.has(GlobalRole.DIRECTOR_UNION) ||
      roles.has(GlobalRole.ASSISTANT_UNION) ||
      roles.has(GlobalRole.DIRECTOR_LF) ||
      roles.has(GlobalRole.ASSISTANT_LF);
    if (!allowed) {
      throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
    }
  }

  private access(
    authorization: AuthorizationSnapshot,
    mode: 'read' | 'assign',
  ): AssignerAccess | null {
    const roles = roleSet(authorization);
    const global = authorization.effective?.scope?.global;
    const unionId = toTerritoryId(global?.union?.id);
    const localFieldId = toTerritoryId(global?.local_field?.id);
    if (mode === 'read' && roles.has(GlobalRole.SUPER_ADMIN)) {
      return { kind: 'super-admin' };
    }
    // Unión solo LEE. Asignar es trabajo del Campo: en `assign` un rol de unión
    // cae al final con `null` y el llamador responde GUARD_PERMISSION_DENIED.
    if (
      mode === 'read' &&
      (roles.has(GlobalRole.DIRECTOR_UNION) ||
        roles.has(GlobalRole.ASSISTANT_UNION))
    ) {
      if (!unionId) {
        throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
      }
      return { kind: 'union', unionId };
    }
    if (
      roles.has(GlobalRole.DIRECTOR_LF) ||
      roles.has(GlobalRole.ASSISTANT_LF)
    ) {
      if (!localFieldId) {
        throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
      }
      return { kind: 'field', localFieldId };
    }
    return null;
  }
}

function roleSet(
  authorization: AuthorizationSnapshot | undefined,
): Set<string> {
  return new Set(
    (authorization?.grants?.global_roles ?? []).map((grant) =>
      grant.role_name.trim().toLowerCase(),
    ),
  );
}
