import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  AppForbiddenException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { ActorScope } from '../common/authorization/actor-scope';
import {
  assertLocalFieldInActorScope,
  clubsWhereForActor,
  localFieldsWhereForActor,
  type ActorTerritoryScope,
} from '../common/authorization/actor-territory-scope';
import { getGlobalPermissions } from '../common/authorization/permission-requirements';
import type { ResolvedAuthorizationProfile } from '../common/services/authorization-context.service';
import { InventoryService } from './inventory.service';

/** An item is `regular` or `malo` (CHECK club_inventory_condition_check). */
const CONDITION_REGULAR = 'regular';
const CONDITION_BAD = 'malo';

/** A club asks for attention with one item in bad shape or three in regular. */
export const INVENTORY_ATTENTION_BAD_MIN = 1;
export const INVENTORY_ATTENTION_REGULAR_MIN = 3;

type Counters = {
  items: number;
  pieces: number;
  regular: number;
  bad: number;
};

const ZERO_VALUE = new Prisma.Decimal(0);

function emptyCounters(): Counters {
  return { items: 0, pieces: 0, regular: 0, bad: 0 };
}

function money(value: Prisma.Decimal): string {
  return value.toFixed(2);
}

/**
 * Read models of the panel «Inventario de clubes» (Materiales e inventario V2,
 * contract §3.7): the territory summary (I1) and the club overview (I2).
 *
 * `estimated_value` is the value of ONE piece: the Flutter app shows
 * `estimatedValue * quantity` as «valor total» and labels the unit price
 * «value_each» (`inventory_item_detail_view.dart`), so the club value is
 * Σ estimated_value × amount over active items.
 */
@Injectable()
export class InventorySummaryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventory: InventoryService,
  ) {}

  /**
   * I1. Always five queries at most (clubs, field count, one groupBy, two raw
   * sums), whatever the number of clubs.
   */
  async getSummary(
    profile: ResolvedAuthorizationProfile,
    localFieldId?: number,
  ) {
    const tier = this.requireTerritorialTier(profile);
    if (localFieldId !== undefined) {
      await assertLocalFieldInActorScope(this.prisma, localFieldId, tier);
    }

    const clubsWhere: Prisma.clubsWhereInput = {
      active: true,
      club_sections: { some: { active: true } },
      AND: [
        clubsWhereForActor(tier),
        ...(localFieldId !== undefined
          ? [{ local_field_id: localFieldId }]
          : []),
      ],
    };

    const [clubs, reachFields] = await Promise.all([
      this.prisma.clubs.findMany({
        where: clubsWhere,
        orderBy: { name: 'asc' },
        select: {
          club_id: true,
          name: true,
          local_field_id: true,
          local_fields: { select: { local_field_id: true, name: true } },
          club_sections: {
            where: { active: true },
            orderBy: { club_section_id: 'asc' },
            select: {
              club_section_id: true,
              club_type_id: true,
              club_types: { select: { name: true } },
            },
          },
        },
      }),
      tier.level === 'local_field'
        ? Promise.resolve(1)
        : this.prisma.local_fields.count({
            where: localFieldsWhereForActor(tier),
          }),
    ]);

    const sectionIds = clubs.flatMap((club) =>
      club.club_sections.map((section) => section.club_section_id),
    );
    const aggregates = await this.loadSectionAggregates(sectionIds);

    const rows = clubs.map((club) => {
      const counters = emptyCounters();
      let value = ZERO_VALUE;
      let lastChange: Date | null = null;
      for (const section of club.club_sections) {
        const id = section.club_section_id;
        const c = aggregates.counters.get(id);
        if (c) {
          counters.items += c.items;
          counters.pieces += c.pieces;
          counters.regular += c.regular;
          counters.bad += c.bad;
        }
        value = value.plus(aggregates.value.get(id) ?? ZERO_VALUE);
        const changed = aggregates.lastChange.get(id);
        if (changed && (!lastChange || changed > lastChange)) {
          lastChange = changed;
        }
      }
      return {
        club_id: club.club_id,
        name: club.name,
        local_field: {
          local_field_id: club.local_fields.local_field_id,
          name: club.local_fields.name,
        },
        sections: club.club_sections.map((section) => ({
          club_section_id: section.club_section_id,
          club_type_id: section.club_type_id,
          club_type_name: section.club_types.name,
        })),
        ...counters,
        value_estimated: money(value),
        last_change_at: lastChange ? lastChange.toISOString() : null,
        attention:
          counters.bad >= INVENTORY_ATTENTION_BAD_MIN ||
          counters.regular >= INVENTORY_ATTENTION_REGULAR_MIN,
      };
    });

    const flags = this.writeFlags(profile);
    return {
      viewer: {
        multi_field: reachFields > 1,
        can_create: flags.can_create,
        can_delete: flags.can_delete,
      },
      totals: {
        clubs: rows.length,
        attention_clubs: rows.filter((row) => row.attention).length,
        bad_items: rows.reduce((sum, row) => sum + row.bad, 0),
      },
      clubs: rows,
    };
  }

  /** I2. Four queries plus the two of the item serializer. */
  async getClubOverview(profile: ResolvedAuthorizationProfile, clubId: number) {
    this.requireTerritorialTier(profile);

    const club = await this.prisma.clubs.findUnique({
      where: { club_id: clubId },
      select: {
        club_id: true,
        name: true,
        local_fields: { select: { local_field_id: true, name: true } },
        club_sections: {
          where: { active: true },
          orderBy: { club_section_id: 'asc' },
          select: {
            club_section_id: true,
            club_type_id: true,
            club_types: { select: { name: true } },
          },
        },
      },
    });
    if (!club) {
      throw new AppNotFoundException(ErrorCode.CLUB_NOT_FOUND);
    }

    const sectionIds = club.club_sections.map(
      (section) => section.club_section_id,
    );
    const [items, history] =
      sectionIds.length === 0
        ? [[], []]
        : await Promise.all([
            this.prisma.club_inventory.findMany({
              where: { active: true, club_section_id: { in: sectionIds } },
              orderBy: [{ inventory_category_id: 'asc' }, { name: 'asc' }],
            }),
            // Includes deleted items: deleting is a change too.
            this.prisma.inventory_history.groupBy({
              by: ['inventory_id'],
              where: {
                club_inventory: { club_section_id: { in: sectionIds } },
              },
              _max: { created_at: true },
            }),
          ]);

    const lastChangeByItem = new Map<number, Date>();
    let clubLastChange: Date | null = null;
    for (const row of history) {
      const changed = row._max.created_at;
      if (!changed) continue;
      lastChangeByItem.set(row.inventory_id, changed);
      if (!clubLastChange || changed > clubLastChange) clubLastChange = changed;
    }

    const serialized = await this.inventory.serializeItems(items);
    const itemsBySection = new Map<number, typeof serialized>();
    const counters = new Map<number, Counters>();
    let totalValue = ZERO_VALUE;
    const club_total = emptyCounters();

    items.forEach((raw, index) => {
      const sectionId = raw.club_section_id as number;
      const c = counters.get(sectionId) ?? emptyCounters();
      c.items += 1;
      c.pieces += raw.amount ?? 0;
      if (raw.condition === CONDITION_REGULAR) c.regular += 1;
      if (raw.condition === CONDITION_BAD) c.bad += 1;
      counters.set(sectionId, c);

      if (raw.estimated_value !== null && raw.estimated_value !== undefined) {
        totalValue = totalValue.plus(
          new Prisma.Decimal(raw.estimated_value).times(raw.amount ?? 0),
        );
      }

      const changed = lastChangeByItem.get(raw.club_inventory_id);
      const list = itemsBySection.get(sectionId) ?? [];
      list.push({
        ...serialized[index],
        last_change_at: changed ? changed.toISOString() : null,
      } as (typeof serialized)[number]);
      itemsBySection.set(sectionId, list);
    });
    for (const c of counters.values()) {
      club_total.items += c.items;
      club_total.pieces += c.pieces;
      club_total.regular += c.regular;
      club_total.bad += c.bad;
    }

    const flags = this.writeFlags(profile);
    return {
      club: {
        club_id: club.club_id,
        name: club.name,
        local_field: {
          local_field_id: club.local_fields.local_field_id,
          name: club.local_fields.name,
        },
      },
      summary: {
        sections: club.club_sections.length,
        ...club_total,
        value_estimated: money(totalValue),
        last_change_at: clubLastChange ? clubLastChange.toISOString() : null,
      },
      sections: club.club_sections.map((section) => {
        const c = counters.get(section.club_section_id) ?? emptyCounters();
        return {
          club_section_id: section.club_section_id,
          club_type_id: section.club_type_id,
          club_type_name: section.club_types.name,
          counts: { items: c.items, regular: c.regular, bad: c.bad },
          items: itemsBySection.get(section.club_section_id) ?? [],
        };
      }),
      viewer: {
        can_create: flags.can_create,
        can_update: flags.can_update,
        can_delete: flags.can_delete,
      },
    };
  }

  /**
   * `open` (club roles in the app) has no territory: 403
   * INVENTORY_TERRITORY_REQUIRED. `unconfigured` fails closed.
   */
  private requireTerritorialTier(
    profile: ResolvedAuthorizationProfile,
  ): ActorTerritoryScope {
    const tier = ActorScope.from(profile).territorialTier();
    if (tier.level === 'open') {
      throw new AppForbiddenException(ErrorCode.INVENTORY_TERRITORY_REQUIRED);
    }
    if (tier.level === 'unconfigured') {
      throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
    }
    return tier;
  }

  /**
   * What the actor can do through the TERRITORY branch: the permission must
   * be a global grant (same rule as `territoryAlsoRequires` on the write
   * routes: club-role grants and coordinator roles do not count). A write
   * through an active club assignment of the same user is not reflected here.
   */
  private writeFlags(profile: ResolvedAuthorizationProfile) {
    const global = getGlobalPermissions(profile, {
      excludeBaseRole: true,
      excludeCoordinatorRoles: true,
    });
    return {
      can_create: global.has('inventory:create'),
      can_update: global.has('inventory:update'),
      can_delete: global.has('inventory:delete'),
    };
  }

  private async loadSectionAggregates(sectionIds: number[]) {
    const counters = new Map<number, Counters>();
    const value = new Map<number, Prisma.Decimal>();
    const lastChange = new Map<number, Date>();
    if (sectionIds.length === 0) {
      return { counters, value, lastChange };
    }

    const ids = Prisma.join(sectionIds);
    const [groups, valueRows, changeRows] = await Promise.all([
      this.prisma.club_inventory.groupBy({
        by: ['club_section_id', 'condition'],
        where: { active: true, club_section_id: { in: sectionIds } },
        _count: { _all: true },
        _sum: { amount: true },
      }),
      this.prisma.$queryRaw<
        Array<{ club_section_id: number; value: string | null }>
      >(Prisma.sql`
        SELECT club_section_id,
               SUM(COALESCE(estimated_value, 0) * COALESCE(amount, 0))::text AS value
          FROM club_inventory
         WHERE active = true AND club_section_id IN (${ids})
         GROUP BY club_section_id`),
      // Deleted items count: deleting is a change. `club_inventory.modified_at`
      // is never updated, history is the only source.
      this.prisma.$queryRaw<
        Array<{ club_section_id: number; last_change_at: Date | null }>
      >(Prisma.sql`
        SELECT i.club_section_id, MAX(h.created_at) AS last_change_at
          FROM inventory_history h
          JOIN club_inventory i ON i.club_inventory_id = h.inventory_id
         WHERE i.club_section_id IN (${ids})
         GROUP BY i.club_section_id`),
    ]);

    for (const group of groups) {
      if (group.club_section_id === null) continue;
      const c = counters.get(group.club_section_id) ?? emptyCounters();
      c.items += group._count._all;
      c.pieces += group._sum.amount ?? 0;
      if (group.condition === CONDITION_REGULAR) c.regular += group._count._all;
      if (group.condition === CONDITION_BAD) c.bad += group._count._all;
      counters.set(group.club_section_id, c);
    }
    for (const row of valueRows) {
      value.set(row.club_section_id, new Prisma.Decimal(row.value ?? 0));
    }
    for (const row of changeRows) {
      if (row.last_change_at)
        lastChange.set(row.club_section_id, row.last_change_at);
    }
    return { counters, value, lastChange };
  }
}
