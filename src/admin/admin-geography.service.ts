import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  AppBadRequestException,
  AppConflictException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import {
  catalogInUseConflict,
  catalogParentInactiveConflict,
  resolveCatalogStatusChange,
} from './catalog-status.policy';
import { classifyLocalFieldTimezone } from '../common/validators/iana-timezone.validator';
import { PrismaService } from '../prisma/prisma.service';
import {
  CatalogCacheService,
  CATALOG_CACHE_KEYS,
} from '../catalogs/catalog-cache.service';
import { TranslationService } from '../common/services/translation.service';
import { forgetReferenceData } from '../common/reference-data/reference-memory';
import { CoordinatorScopeCache } from '../common/services/coordinator-scope-cache.service';
import {
  CreateChurchDto,
  CreateCountryDto,
  CreateDivisionDto,
  CreateDistrictDto,
  CreateLocalFieldDto,
  CreateUnionDto,
  UpdateChurchDto,
  UpdateCountryDto,
  UpdateDivisionDto,
  UpdateDistrictDto,
  UpdateLocalFieldDto,
  UpdateUnionDto,
} from './dto';

type DivisionRow = {
  division_id: number;
  code: string;
  name: string;
  abbreviation: string;
  active: boolean;
  created_at: Date | null;
  modified_at: Date | null;
  translations?: unknown[];
};

type UnionRow = {
  union_id: number;
  name: string;
  abbreviation: string;
  active: boolean;
  country_id: number;
  division_id: number;
  created_at: Date | null;
  modified_at: Date | null;
  translations?: unknown[];
  active_local_fields_count?: number;
};

type LockedLocalFieldRow = {
  local_field_id: number;
  union_id: number;
  active: boolean;
  timezone: string | null;
};

type ListUnionFilters = {
  countryId?: number;
  divisionId?: number;
};

@Injectable()
export class AdminGeographyService {
  private readonly logger = new Logger(AdminGeographyService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly catalogCache: CatalogCacheService,
    private readonly translationService: TranslationService,
    private readonly coordinatorScopeCache: CoordinatorScopeCache,
  ) {}

  private normalizeName(value: string): string {
    return value.trim().replace(/\s+/g, ' ');
  }

  private normalizeAbbreviation(value: string): string {
    return value.trim().toUpperCase();
  }

  private normalizeCode(value: string): string {
    return value.trim().toUpperCase().replace(/\s+/g, '-');
  }

  private logMutation(
    action: string,
    resource: string,
    resourceId: string | number,
    actorId: string,
  ) {
    this.logger.log(
      JSON.stringify({
        action,
        resource,
        resourceId,
        actorId,
        timestamp: new Date().toISOString(),
      }),
    );
  }

  // ─── DIVISIONS ─────────────────────────────────────────────────────────────

  async listDivisions() {
    return this.queryDivisions();
  }

  async createDivision(dto: CreateDivisionDto, actorId: string) {
    const code = this.normalizeCode(dto.code);
    const name = this.normalizeName(dto.name);
    const abbreviation = this.normalizeAbbreviation(dto.abbreviation);

    this.translationService.validateTranslations(dto.translations);
    await this.ensureDivisionUnique({ code, name, abbreviation });

    const result = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<DivisionRow[]>(Prisma.sql`
        INSERT INTO divisions (code, name, abbreviation, active, created_at, modified_at)
        VALUES (${code}, ${name}, ${abbreviation}, ${dto.active ?? true}, NOW(), NOW())
        RETURNING division_id, code, name, abbreviation, active, created_at, modified_at
      `);
      const created = this.requireSingleRow(
        rows,
        ErrorCode.ADMIN_DIVISION_NOT_FOUND,
      );

      await this.translationService.upsertTranslations(
        tx,
        'divisions_translations',
        'division_id',
        'divisions_translations_unique_locale',
        created.division_id,
        dto.translations,
        ['name'],
      );

      return created;
    });

    forgetReferenceData(this.prisma, 'territory');

    this.logMutation('create', 'divisions', result.division_id, actorId);

    await this.catalogCache.invalidateMany([
      CATALOG_CACHE_KEYS.DIVISIONS,
      CATALOG_CACHE_KEYS.SCORING_DEFAULT_DIVISION,
    ]);

    return result;
  }

  async updateDivision(
    divisionId: number,
    dto: UpdateDivisionDto,
    actorId: string,
    canChangeStatus = false,
  ) {
    const current = await this.ensureDivisionExists(divisionId);
    const statusChange = resolveCatalogStatusChange(
      current.active,
      dto.active,
      canChangeStatus,
    );
    if (statusChange === 'deactivate') {
      await this.assertCanDeactivateDivision(divisionId);
    }
    const nextActive = statusChange === 'none' ? undefined : dto.active;

    const code = dto.code ? this.normalizeCode(dto.code) : undefined;
    const name = dto.name ? this.normalizeName(dto.name) : undefined;
    const abbreviation = dto.abbreviation
      ? this.normalizeAbbreviation(dto.abbreviation)
      : undefined;

    if (code || name || abbreviation) {
      await this.ensureDivisionUnique({ code, name, abbreviation }, divisionId);
    }

    this.translationService.validateTranslations(dto.translations);

    const result = await this.prisma.$transaction(async (tx) => {
      const setClauses = [
        ...(code ? [Prisma.sql`code = ${code}`] : []),
        ...(name ? [Prisma.sql`name = ${name}`] : []),
        ...(abbreviation ? [Prisma.sql`abbreviation = ${abbreviation}`] : []),
        ...(typeof nextActive === 'boolean'
          ? [Prisma.sql`active = ${nextActive}`]
          : []),
        Prisma.sql`modified_at = NOW()`,
      ];

      const rows = await tx.$queryRaw<DivisionRow[]>(Prisma.sql`
        UPDATE divisions
        SET ${Prisma.join(setClauses, ', ')}
        WHERE division_id = ${divisionId}
        RETURNING division_id, code, name, abbreviation, active, created_at, modified_at
      `);
      const updated = this.requireSingleRow(
        rows,
        ErrorCode.ADMIN_DIVISION_NOT_FOUND,
      );

      await this.translationService.upsertTranslations(
        tx,
        'divisions_translations',
        'division_id',
        'divisions_translations_unique_locale',
        divisionId,
        dto.translations,
        ['name'],
      );

      return updated;
    });

    forgetReferenceData(this.prisma, 'territory');

    this.logMutation('update', 'divisions', divisionId, actorId);

    await this.catalogCache.invalidateMany([
      CATALOG_CACHE_KEYS.DIVISIONS,
      CATALOG_CACHE_KEYS.SCORING_DEFAULT_DIVISION,
    ]);

    return result;
  }

  async deleteDivision(divisionId: number, actorId: string) {
    await this.ensureDivisionExists(divisionId);
    await this.assertCanDeactivateDivision(divisionId);

    const rows = await this.prisma.$queryRaw<DivisionRow[]>(Prisma.sql`
      UPDATE divisions
      SET active = FALSE,
          modified_at = NOW()
      WHERE division_id = ${divisionId}
      RETURNING division_id, code, name, abbreviation, active, created_at, modified_at
    `);
    const division = this.requireSingleRow(
      rows,
      ErrorCode.ADMIN_DIVISION_NOT_FOUND,
    );

    forgetReferenceData(this.prisma, 'territory');

    this.logMutation('delete', 'divisions', divisionId, actorId);

    await this.catalogCache.invalidateMany([
      CATALOG_CACHE_KEYS.DIVISIONS,
      CATALOG_CACHE_KEYS.SCORING_DEFAULT_DIVISION,
    ]);

    return division;
  }

  // ─── COUNTRIES ─────────────────────────────────────────────────────────────

  async listCountries() {
    // Geography catalog: bounded by number of countries in the system (~250 max).
    return this.prisma.countries.findMany({
      orderBy: { name: 'asc' },
      take: 300,
      include: { translations: true },
    });
  }

  async createCountry(dto: CreateCountryDto, actorId: string) {
    const name = this.normalizeName(dto.name);
    const abbreviation = this.normalizeAbbreviation(dto.abbreviation);

    this.translationService.validateTranslations(dto.translations);
    await this.ensureCountryUnique(name, abbreviation);

    const result = await this.prisma.$transaction(async (tx) => {
      const created = await tx.countries.create({
        data: {
          name,
          abbreviation,
          active: dto.active ?? true,
        },
      });

      await this.translationService.upsertTranslations(
        tx,
        'countries_translations',
        'country_id',
        'countries_translations_unique_locale',
        created.country_id,
        dto.translations,
        ['name'],
      );

      return created;
    });

    forgetReferenceData(this.prisma, 'territory');

    this.logMutation('create', 'countries', result.country_id, actorId);

    await this.catalogCache.invalidate(CATALOG_CACHE_KEYS.COUNTRIES);

    return result;
  }

  async updateCountry(
    countryId: number,
    dto: UpdateCountryDto,
    actorId: string,
    canChangeStatus = false,
  ) {
    const current = await this.ensureCountryExists(countryId);
    const statusChange = resolveCatalogStatusChange(
      current.active,
      dto.active,
      canChangeStatus,
    );
    if (statusChange === 'deactivate') {
      await this.assertCanDeactivateCountry(countryId);
    }
    const nextActive = statusChange === 'none' ? undefined : dto.active;

    const name = dto.name ? this.normalizeName(dto.name) : undefined;
    const abbreviation = dto.abbreviation
      ? this.normalizeAbbreviation(dto.abbreviation)
      : undefined;

    if (name || abbreviation) {
      await this.ensureCountryUnique(name, abbreviation, countryId);
    }

    this.translationService.validateTranslations(dto.translations);

    const result = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.countries.update({
        where: { country_id: countryId },
        data: {
          ...(name ? { name } : {}),
          ...(abbreviation ? { abbreviation } : {}),
          ...(typeof nextActive === 'boolean' ? { active: nextActive } : {}),
          modified_at: new Date(),
        },
      });

      await this.translationService.upsertTranslations(
        tx,
        'countries_translations',
        'country_id',
        'countries_translations_unique_locale',
        countryId,
        dto.translations,
        ['name'],
      );

      return updated;
    });

    forgetReferenceData(this.prisma, 'territory');

    this.logMutation('update', 'countries', countryId, actorId);

    await this.catalogCache.invalidateMany([
      CATALOG_CACHE_KEYS.COUNTRIES,
      // The age policy (cutoffs + reference zone) lives on the country row.
      CATALOG_CACHE_KEYS.COUNTRY_AGE_POLICY(countryId),
    ]);

    return result;
  }

  async deleteCountry(countryId: number, actorId: string) {
    await this.ensureCountryExists(countryId);
    await this.assertCanDeactivateCountry(countryId);

    const country = await this.prisma.countries.update({
      where: { country_id: countryId },
      data: {
        active: false,
        modified_at: new Date(),
      },
    });

    forgetReferenceData(this.prisma, 'territory');

    this.logMutation('delete', 'countries', countryId, actorId);

    await this.catalogCache.invalidate(CATALOG_CACHE_KEYS.COUNTRIES);

    return country;
  }

  // ─── UNIONS ────────────────────────────────────────────────────────────────

  async listUnions(filters: ListUnionFilters = {}) {
    const { countryId, divisionId } = filters;
    if (countryId && !divisionId) {
      await this.ensureCountryAliasUnambiguous(countryId);
    }

    // Geography catalog: unions per country are in the tens at most.
    return this.queryUnions({ countryId, divisionId });
  }

  async createUnion(dto: CreateUnionDto, actorId: string) {
    await this.ensureCountryExists(dto.country_id);
    await this.ensureDivisionExists(dto.division_id);

    const name = this.normalizeName(dto.name);
    const abbreviation = this.normalizeAbbreviation(dto.abbreviation);
    await this.ensureUnionUnique(name, abbreviation);

    this.translationService.validateTranslations(dto.translations);

    const result = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<UnionRow[]>(Prisma.sql`
        INSERT INTO unions (
          name,
          abbreviation,
          country_id,
          division_id,
          active,
          created_at,
          modified_at
        )
        VALUES (
          ${name},
          ${abbreviation},
          ${dto.country_id},
          ${dto.division_id},
          ${dto.active ?? true},
          NOW(),
          NOW()
        )
        RETURNING union_id, name, abbreviation, active, country_id, division_id, created_at, modified_at
      `);
      const created = this.requireSingleRow(
        rows,
        ErrorCode.ADMIN_UNION_NOT_FOUND,
      );

      await this.openUnionDivisionHistory(
        tx,
        created.union_id,
        dto.division_id,
        actorId,
      );

      await this.translationService.upsertTranslations(
        tx,
        'unions_translations',
        'union_id',
        'unions_translations_unique_locale',
        created.union_id,
        dto.translations,
        ['name'],
      );

      return created;
    });

    forgetReferenceData(this.prisma, 'territory');

    this.logMutation('create', 'unions', result.union_id, actorId);

    // Invalidate both the unfiltered list and the country-filtered variant
    await this.catalogCache.invalidateMany(
      this.unionCacheKeys({
        countryIds: [dto.country_id],
        divisionIds: [dto.division_id],
      }),
    );

    return result;
  }

  async updateUnion(
    unionId: number,
    dto: UpdateUnionDto,
    actorId: string,
    canChangeStatus = false,
  ) {
    const existing = await this.ensureUnionExists(unionId);
    const statusChange = resolveCatalogStatusChange(
      existing.active,
      dto.active,
      canChangeStatus,
    );
    if (statusChange === 'deactivate') {
      await this.assertCanDeactivateUnion(unionId);
    }
    const nextActive = statusChange === 'none' ? undefined : dto.active;

    if (dto.country_id) {
      await this.ensureCountryExists(dto.country_id);
    }
    if (dto.division_id) {
      await this.ensureDivisionExists(dto.division_id);
    }

    const name = dto.name ? this.normalizeName(dto.name) : undefined;
    const abbreviation = dto.abbreviation
      ? this.normalizeAbbreviation(dto.abbreviation)
      : undefined;

    if (name || abbreviation) {
      await this.ensureUnionUnique(name, abbreviation, unionId);
    }

    this.translationService.validateTranslations(dto.translations);

    const result = await this.prisma.$transaction(async (tx) => {
      const setClauses = [
        ...(name ? [Prisma.sql`name = ${name}`] : []),
        ...(abbreviation ? [Prisma.sql`abbreviation = ${abbreviation}`] : []),
        ...(dto.country_id ? [Prisma.sql`country_id = ${dto.country_id}`] : []),
        ...(dto.division_id
          ? [Prisma.sql`division_id = ${dto.division_id}`]
          : []),
        ...(typeof nextActive === 'boolean'
          ? [Prisma.sql`active = ${nextActive}`]
          : []),
        Prisma.sql`modified_at = NOW()`,
      ];

      const rows = await tx.$queryRaw<UnionRow[]>(Prisma.sql`
        UPDATE unions
        SET ${Prisma.join(setClauses, ', ')}
        WHERE union_id = ${unionId}
        RETURNING union_id, name, abbreviation, active, country_id, division_id, created_at, modified_at
      `);
      const updated = this.requireSingleRow(
        rows,
        ErrorCode.ADMIN_UNION_NOT_FOUND,
      );

      if (dto.division_id && dto.division_id !== existing.division_id) {
        await this.reassignUnionDivisionHistory(
          tx,
          unionId,
          dto.division_id,
          actorId,
        );
      }

      await this.translationService.upsertTranslations(
        tx,
        'unions_translations',
        'union_id',
        'unions_translations_unique_locale',
        unionId,
        dto.translations,
        ['name'],
      );

      return updated;
    });

    forgetReferenceData(this.prisma, 'territory');

    this.logMutation('update', 'unions', unionId, actorId);

    // Invalidate all union variants (original country, new country if changed)
    await this.catalogCache.invalidateMany(
      this.unionCacheKeys({
        countryIds: [existing.country_id, dto.country_id],
        divisionIds: [existing.division_id, dto.division_id],
      }),
    );

    return result;
  }

  async deleteUnion(unionId: number, actorId: string) {
    const existing = await this.ensureUnionExists(unionId);
    await this.assertCanDeactivateUnion(unionId);

    const union = await this.prisma.unions.update({
      where: { union_id: unionId },
      data: {
        active: false,
        modified_at: new Date(),
      },
    });

    forgetReferenceData(this.prisma, 'territory');

    this.logMutation('delete', 'unions', unionId, actorId);

    await this.catalogCache.invalidateMany([
      CATALOG_CACHE_KEYS.UNIONS(),
      CATALOG_CACHE_KEYS.UNIONS(existing.country_id),
      CATALOG_CACHE_KEYS.UNIONS({ divisionId: existing.division_id }),
      CATALOG_CACHE_KEYS.UNIONS({
        countryId: existing.country_id,
        divisionId: existing.division_id,
      }),
    ]);

    return union;
  }

  // ─── LOCAL FIELDS ──────────────────────────────────────────────────────────

  async listLocalFields(unionId?: number) {
    // Geography catalog: local fields per union are in the tens to low hundreds.
    const rows = await this.prisma.local_fields.findMany({
      where: unionId ? { union_id: unionId } : undefined,
      orderBy: { name: 'asc' },
      take: 1000,
      include: { translations: true },
    });
    const ids = rows.map((row) => row.local_field_id);
    const [districts, clubs] = await Promise.all([
      this.prisma.districts.groupBy({
        by: ['local_field_id'],
        where: { active: true, local_field_id: { in: ids } },
        _count: { _all: true },
      }),
      this.prisma.clubs.groupBy({
        by: ['local_field_id'],
        where: { active: true, local_field_id: { in: ids } },
        _count: { _all: true },
      }),
    ]);
    const districtCounts = this.toCountMap(districts, 'local_field_id');
    const clubCounts = this.toCountMap(clubs, 'local_field_id');
    return rows.map((row) => ({
      ...row,
      active_districts_count: districtCounts.get(row.local_field_id) ?? 0,
      active_clubs_count: clubCounts.get(row.local_field_id) ?? 0,
    }));
  }

  async createLocalField(dto: CreateLocalFieldDto, actorId: string) {
    await this.ensureUnionExists(dto.union_id);

    const name = this.normalizeName(dto.name);
    const abbreviation = this.normalizeAbbreviation(dto.abbreviation);
    const active = dto.active ?? true;
    const timezone = this.requireLocalFieldTimezone(dto.timezone, active);
    await this.ensureLocalFieldUnique(name, abbreviation);

    this.translationService.validateTranslations(dto.translations);

    const result = await this.prisma.$transaction(async (tx) => {
      const created = await tx.local_fields.create({
        data: {
          name,
          abbreviation,
          union_id: dto.union_id,
          active,
          timezone,
        },
      });

      await this.translationService.upsertTranslations(
        tx,
        'local_fields_translations',
        'local_field_id',
        'local_fields_translations_unique_locale',
        created.local_field_id,
        dto.translations,
        ['name'],
      );

      return created;
    });

    forgetReferenceData(this.prisma, 'territory');

    this.logMutation('create', 'local_fields', result.local_field_id, actorId);

    await this.catalogCache.invalidateMany([
      CATALOG_CACHE_KEYS.LOCAL_FIELDS(),
      CATALOG_CACHE_KEYS.LOCAL_FIELDS(dto.union_id),
    ]);

    return result;
  }

  async updateLocalField(
    localFieldId: number,
    dto: UpdateLocalFieldDto,
    actorId: string,
    canChangeStatus = false,
  ) {
    if (dto.union_id) {
      await this.ensureUnionExists(dto.union_id);
    }

    const name = dto.name ? this.normalizeName(dto.name) : undefined;
    const abbreviation = dto.abbreviation
      ? this.normalizeAbbreviation(dto.abbreviation)
      : undefined;
    const timezoneWasProvided = Object.hasOwn(dto, 'timezone');

    if (name || abbreviation) {
      await this.ensureLocalFieldUnique(name, abbreviation, localFieldId);
    }

    this.translationService.validateTranslations(dto.translations);

    const result = await this.prisma.$transaction(async (tx) => {
      const existing = await this.lockLocalFieldForUpdate(tx, localFieldId);
      const timezone = timezoneWasProvided
        ? (dto.timezone ?? null)
        : existing.timezone;
      const statusChange = resolveCatalogStatusChange(
        existing.active,
        dto.active,
        canChangeStatus,
      );
      if (statusChange === 'deactivate') {
        await this.assertCanDeactivateLocalField(localFieldId);
      }
      if (statusChange === 'activate') {
        await this.assertUnionActive(
          localFieldId,
          dto.union_id ?? existing.union_id,
        );
      }
      const nextActive = statusChange === 'none' ? undefined : dto.active;
      const active = nextActive ?? existing.active;
      const validTimezone = this.requireLocalFieldTimezone(timezone, active);
      const updated = await tx.local_fields.update({
        where: { local_field_id: localFieldId },
        data: {
          ...(name ? { name } : {}),
          ...(abbreviation ? { abbreviation } : {}),
          ...(dto.union_id ? { union_id: dto.union_id } : {}),
          ...(typeof nextActive === 'boolean' ? { active: nextActive } : {}),
          ...(timezoneWasProvided ? { timezone: validTimezone } : {}),
          modified_at: new Date(),
        },
      });

      await this.translationService.upsertTranslations(
        tx,
        'local_fields_translations',
        'local_field_id',
        'local_fields_translations_unique_locale',
        localFieldId,
        dto.translations,
        ['name'],
      );

      return { updated, previousUnionId: existing.union_id };
    });

    forgetReferenceData(this.prisma, 'territory');
    await this.coordinatorScopeCache.invalidateAll();

    this.logMutation(
      'update',
      'local_fields',
      result.updated.local_field_id,
      actorId,
    );

    const keysToInvalidate = [CATALOG_CACHE_KEYS.LOCAL_FIELDS()];
    keysToInvalidate.push(
      CATALOG_CACHE_KEYS.LOCAL_FIELDS(result.previousUnionId),
    );
    if (dto.union_id && dto.union_id !== result.previousUnionId) {
      keysToInvalidate.push(CATALOG_CACHE_KEYS.LOCAL_FIELDS(dto.union_id));
    }
    await this.catalogCache.invalidateMany(keysToInvalidate);

    return result.updated;
  }

  async deleteLocalField(localFieldId: number, actorId: string) {
    const existing = await this.ensureLocalFieldExists(localFieldId);
    await this.assertCanDeactivateLocalField(localFieldId);

    const localField = await this.prisma.local_fields.update({
      where: { local_field_id: localFieldId },
      data: {
        active: false,
        modified_at: new Date(),
      },
    });

    forgetReferenceData(this.prisma, 'territory');
    await this.coordinatorScopeCache.invalidateAll();

    this.logMutation('delete', 'local_fields', localFieldId, actorId);

    await this.catalogCache.invalidateMany([
      CATALOG_CACHE_KEYS.LOCAL_FIELDS(),
      CATALOG_CACHE_KEYS.LOCAL_FIELDS(existing.union_id),
    ]);

    return localField;
  }

  // ─── DISTRICTS ─────────────────────────────────────────────────────────────

  async listDistricts(localFieldId?: number) {
    // Geography catalog: districts per local field are in the tens.
    const rows = await this.prisma.districts.findMany({
      where: localFieldId ? { local_field_id: localFieldId } : undefined,
      orderBy: { name: 'asc' },
      take: 2000,
      include: { translations: true },
    });
    const ids = rows.map((row) => row.districlub_type_id);
    const [churches, clubs] = await Promise.all([
      this.prisma.churches.groupBy({
        by: ['districlub_type_id'],
        where: { active: true, districlub_type_id: { in: ids } },
        _count: { _all: true },
      }),
      this.prisma.clubs.groupBy({
        by: ['districlub_type_id'],
        where: { active: true, districlub_type_id: { in: ids } },
        _count: { _all: true },
      }),
    ]);
    const churchCounts = this.toCountMap(churches, 'districlub_type_id');
    const clubCounts = this.toCountMap(clubs, 'districlub_type_id');
    return rows.map((row) => ({
      ...row,
      active_churches_count: churchCounts.get(row.districlub_type_id) ?? 0,
      active_clubs_count: clubCounts.get(row.districlub_type_id) ?? 0,
    }));
  }

  async createDistrict(dto: CreateDistrictDto, actorId: string) {
    await this.ensureLocalFieldExists(dto.local_field_id);
    const name = this.normalizeName(dto.name);

    const existing = await this.prisma.districts.findFirst({
      where: {
        local_field_id: dto.local_field_id,
        name: { equals: name, mode: 'insensitive' },
        active: true,
      },
    });

    if (existing) {
      throw new AppConflictException(ErrorCode.ADMIN_DISTRICT_NAME_CONFLICT);
    }

    this.translationService.validateTranslations(dto.translations);

    const result = await this.prisma.$transaction(async (tx) => {
      const created = await tx.districts.create({
        data: {
          name,
          local_field_id: dto.local_field_id,
          active: dto.active ?? true,
        },
      });

      await this.translationService.upsertTranslations(
        tx,
        'districts_translations',
        'districlub_type_id',
        'districts_translations_unique_locale',
        created.districlub_type_id,
        dto.translations,
        ['name'],
      );

      return created;
    });

    forgetReferenceData(this.prisma, 'territory');
    await this.coordinatorScopeCache.invalidateAll();

    this.logMutation('create', 'districts', result.districlub_type_id, actorId);

    await this.catalogCache.invalidateMany([
      CATALOG_CACHE_KEYS.DISTRICTS(),
      CATALOG_CACHE_KEYS.DISTRICTS(dto.local_field_id),
    ]);

    return result;
  }

  async updateDistrict(
    districtId: number,
    dto: UpdateDistrictDto,
    actorId: string,
    canChangeStatus = false,
  ) {
    const current = await this.ensureDistrictExists(districtId);
    const statusChange = resolveCatalogStatusChange(
      current.active,
      dto.active,
      canChangeStatus,
    );
    if (statusChange === 'deactivate') {
      await this.assertCanDeactivateDistrict(districtId);
    }
    if (statusChange === 'activate') {
      await this.assertLocalFieldActive(
        districtId,
        dto.local_field_id ?? current.local_field_id,
      );
    }
    const nextActive = statusChange === 'none' ? undefined : dto.active;

    if (dto.local_field_id) {
      await this.ensureLocalFieldExists(dto.local_field_id);
    }

    const name = dto.name ? this.normalizeName(dto.name) : undefined;
    const nextLocalFieldId = dto.local_field_id ?? current.local_field_id;

    if (name) {
      const existingDistrict = await this.prisma.districts.findFirst({
        where: {
          name: { equals: name, mode: 'insensitive' },
          local_field_id: nextLocalFieldId,
          NOT: { districlub_type_id: districtId },
          active: true,
        },
      });

      if (existingDistrict) {
        throw new AppConflictException(ErrorCode.ADMIN_DISTRICT_NAME_CONFLICT);
      }
    }

    this.translationService.validateTranslations(dto.translations);

    const result = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.districts.update({
        where: { districlub_type_id: districtId },
        data: {
          ...(name ? { name } : {}),
          ...(dto.local_field_id ? { local_field_id: dto.local_field_id } : {}),
          ...(typeof nextActive === 'boolean' ? { active: nextActive } : {}),
          modified_at: new Date(),
        },
      });

      await this.translationService.upsertTranslations(
        tx,
        'districts_translations',
        'districlub_type_id',
        'districts_translations_unique_locale',
        districtId,
        dto.translations,
        ['name'],
      );

      return updated;
    });

    forgetReferenceData(this.prisma, 'territory');
    await this.coordinatorScopeCache.invalidateAll();

    this.logMutation('update', 'districts', districtId, actorId);

    const keysToInvalidate = [CATALOG_CACHE_KEYS.DISTRICTS()];
    keysToInvalidate.push(CATALOG_CACHE_KEYS.DISTRICTS(current.local_field_id));
    if (dto.local_field_id && dto.local_field_id !== current.local_field_id) {
      keysToInvalidate.push(CATALOG_CACHE_KEYS.DISTRICTS(dto.local_field_id));
    }
    await this.catalogCache.invalidateMany(keysToInvalidate);

    return result;
  }

  async deleteDistrict(districtId: number, actorId: string) {
    const existing = await this.ensureDistrictExists(districtId);
    await this.assertCanDeactivateDistrict(districtId);

    const district = await this.prisma.districts.update({
      where: { districlub_type_id: districtId },
      data: {
        active: false,
        modified_at: new Date(),
      },
    });

    forgetReferenceData(this.prisma, 'territory');
    await this.coordinatorScopeCache.invalidateAll();

    this.logMutation('delete', 'districts', districtId, actorId);

    await this.catalogCache.invalidateMany([
      CATALOG_CACHE_KEYS.DISTRICTS(),
      CATALOG_CACHE_KEYS.DISTRICTS(existing.local_field_id),
    ]);

    return district;
  }

  // ─── CHURCHES ──────────────────────────────────────────────────────────────

  async listChurches(districtId?: number) {
    // Geography catalog: churches per district are in the tens to low hundreds.
    const rows = await this.prisma.churches.findMany({
      where: districtId ? { districlub_type_id: districtId } : undefined,
      orderBy: { name: 'asc' },
      take: 5000,
      include: { translations: true },
    });
    const clubs = await this.prisma.clubs.groupBy({
      by: ['church_id'],
      where: { active: true, church_id: { in: rows.map((r) => r.church_id) } },
      _count: { _all: true },
    });
    const clubCounts = this.toCountMap(clubs, 'church_id');
    return rows.map((row) => ({
      ...row,
      active_clubs_count: clubCounts.get(row.church_id) ?? 0,
    }));
  }

  async createChurch(dto: CreateChurchDto, actorId: string) {
    await this.ensureDistrictExists(dto.district_id);
    const name = this.normalizeName(dto.name);

    const existing = await this.prisma.churches.findFirst({
      where: {
        districlub_type_id: dto.district_id,
        name: { equals: name, mode: 'insensitive' },
        active: true,
      },
    });

    if (existing) {
      throw new AppConflictException(ErrorCode.ADMIN_CHURCH_NAME_CONFLICT);
    }

    this.translationService.validateTranslations(dto.translations);

    const result = await this.prisma.$transaction(async (tx) => {
      const created = await tx.churches.create({
        data: {
          name,
          districlub_type_id: dto.district_id,
          active: dto.active ?? true,
        },
      });

      await this.translationService.upsertTranslations(
        tx,
        'churches_translations',
        'church_id',
        'churches_translations_unique_locale',
        created.church_id,
        dto.translations,
        ['name'],
      );

      return created;
    });

    forgetReferenceData(this.prisma, 'territory');

    this.logMutation('create', 'churches', result.church_id, actorId);

    await this.catalogCache.invalidateMany([
      CATALOG_CACHE_KEYS.CHURCHES(),
      CATALOG_CACHE_KEYS.CHURCHES(dto.district_id),
    ]);

    return result;
  }

  async updateChurch(
    churchId: number,
    dto: UpdateChurchDto,
    actorId: string,
    canChangeStatus = false,
  ) {
    const current = await this.ensureChurchExists(churchId);
    const statusChange = resolveCatalogStatusChange(
      current.active,
      dto.active,
      canChangeStatus,
    );
    if (statusChange === 'deactivate') {
      await this.assertCanDeactivateChurch(churchId);
    }
    if (statusChange === 'activate') {
      await this.assertDistrictActive(
        churchId,
        dto.district_id ?? current.districlub_type_id,
      );
    }
    const nextActive = statusChange === 'none' ? undefined : dto.active;

    if (dto.district_id) {
      await this.ensureDistrictExists(dto.district_id);
    }

    const name = dto.name ? this.normalizeName(dto.name) : undefined;
    const nextDistrictId = dto.district_id ?? current.districlub_type_id;

    // A club's district must be its church's district (CLUB_LOCATION_MISMATCH),
    // so the church cannot move away from its clubs.
    if (nextDistrictId !== current.districlub_type_id) {
      const clubs = await this.prisma.clubs.count({
        where: { church_id: churchId, active: true },
      });
      if (clubs > 0) {
        throw catalogInUseConflict(
          ErrorCode.ADMIN_CHURCH_MOVE_HAS_ACTIVE_CLUBS,
          churchId,
          clubs,
        );
      }
    }

    if (name) {
      const existingChurch = await this.prisma.churches.findFirst({
        where: {
          name: { equals: name, mode: 'insensitive' },
          districlub_type_id: nextDistrictId,
          NOT: { church_id: churchId },
          active: true,
        },
      });

      if (existingChurch) {
        throw new AppConflictException(ErrorCode.ADMIN_CHURCH_NAME_CONFLICT);
      }
    }

    this.translationService.validateTranslations(dto.translations);

    const result = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.churches.update({
        where: { church_id: churchId },
        data: {
          ...(name ? { name } : {}),
          ...(dto.district_id ? { districlub_type_id: dto.district_id } : {}),
          ...(typeof nextActive === 'boolean' ? { active: nextActive } : {}),
          modified_at: new Date(),
        },
      });

      await this.translationService.upsertTranslations(
        tx,
        'churches_translations',
        'church_id',
        'churches_translations_unique_locale',
        churchId,
        dto.translations,
        ['name'],
      );

      return updated;
    });

    forgetReferenceData(this.prisma, 'territory');

    this.logMutation('update', 'churches', churchId, actorId);

    const keysToInvalidate = [CATALOG_CACHE_KEYS.CHURCHES()];
    keysToInvalidate.push(
      CATALOG_CACHE_KEYS.CHURCHES(current.districlub_type_id),
    );
    if (dto.district_id && dto.district_id !== current.districlub_type_id) {
      keysToInvalidate.push(CATALOG_CACHE_KEYS.CHURCHES(dto.district_id));
    }
    await this.catalogCache.invalidateMany(keysToInvalidate);

    return result;
  }

  async deleteChurch(churchId: number, actorId: string) {
    const existing = await this.ensureChurchExists(churchId);
    await this.assertCanDeactivateChurch(churchId);

    const church = await this.prisma.churches.update({
      where: { church_id: churchId },
      data: {
        active: false,
        modified_at: new Date(),
      },
    });

    forgetReferenceData(this.prisma, 'territory');

    this.logMutation('delete', 'churches', churchId, actorId);

    await this.catalogCache.invalidateMany([
      CATALOG_CACHE_KEYS.CHURCHES(),
      CATALOG_CACHE_KEYS.CHURCHES(existing.districlub_type_id),
    ]);

    return church;
  }

  // ─── PRIVATE GUARDS ────────────────────────────────────────────────────────

  // Shared by DELETE and by PATCH with active:false so both enforce the same rule.

  private async assertCanDeactivateDivision(divisionId: number): Promise<void> {
    const count = await this.countActiveUnionsForDivision(divisionId);
    if (count > 0) {
      throw catalogInUseConflict(
        ErrorCode.ADMIN_DIVISION_HAS_ACTIVE_UNIONS,
        divisionId,
        count,
      );
    }
  }

  private async assertCanDeactivateCountry(countryId: number): Promise<void> {
    const count = await this.prisma.unions.count({
      where: { country_id: countryId, active: true },
    });
    if (count > 0) {
      throw catalogInUseConflict(
        ErrorCode.ADMIN_COUNTRY_HAS_ACTIVE_UNIONS,
        countryId,
        count,
      );
    }
  }

  private async assertCanDeactivateUnion(unionId: number): Promise<void> {
    const count = await this.prisma.local_fields.count({
      where: { union_id: unionId, active: true },
    });
    if (count > 0) {
      throw catalogInUseConflict(
        ErrorCode.ADMIN_UNION_HAS_ACTIVE_LOCAL_FIELDS,
        unionId,
        count,
      );
    }
  }

  private async assertCanDeactivateLocalField(
    localFieldId: number,
  ): Promise<void> {
    const count = await this.prisma.districts.count({
      where: { local_field_id: localFieldId, active: true },
    });
    if (count > 0) {
      throw catalogInUseConflict(
        ErrorCode.ADMIN_LOCAL_FIELD_HAS_ACTIVE_DISTRICTS,
        localFieldId,
        count,
      );
    }
  }

  private async assertCanDeactivateDistrict(districtId: number): Promise<void> {
    const count = await this.prisma.churches.count({
      where: { districlub_type_id: districtId, active: true },
    });
    if (count > 0) {
      throw catalogInUseConflict(
        ErrorCode.ADMIN_DISTRICT_HAS_ACTIVE_CHURCHES,
        districtId,
        count,
      );
    }
  }

  private async assertCanDeactivateChurch(churchId: number): Promise<void> {
    const count = await this.prisma.clubs.count({
      where: { church_id: churchId, active: true },
    });
    if (count > 0) {
      throw catalogInUseConflict(
        ErrorCode.ADMIN_CHURCH_HAS_ACTIVE_CLUBS,
        churchId,
        count,
      );
    }
  }

  // Reactivating a row under an inactive parent would leave it unreachable.

  private async assertUnionActive(
    localFieldId: number,
    unionId: number,
  ): Promise<void> {
    const union = await this.ensureUnionExists(unionId);
    if (!union.active) {
      throw catalogParentInactiveConflict(localFieldId, 'unions', unionId);
    }
  }

  private async assertLocalFieldActive(
    districtId: number,
    localFieldId: number,
  ): Promise<void> {
    const localField = await this.ensureLocalFieldExists(localFieldId);
    if (!localField.active) {
      throw catalogParentInactiveConflict(
        districtId,
        'local_fields',
        localFieldId,
      );
    }
  }

  private async assertDistrictActive(
    churchId: number,
    districtId: number,
  ): Promise<void> {
    const district = await this.ensureDistrictExists(districtId);
    if (!district.active) {
      throw catalogParentInactiveConflict(churchId, 'districts', districtId);
    }
  }

  private requireSingleRow<T>(rows: T[], code: ErrorCode): T {
    const row = rows[0];
    if (!row) {
      throw new AppNotFoundException(code);
    }
    return row;
  }

  private async queryDivisions(): Promise<DivisionRow[]> {
    return this.prisma.$queryRaw<DivisionRow[]>(Prisma.sql`
      SELECT
        d.division_id,
        d.code,
        d.name,
        d.abbreviation,
        d.active,
        d.created_at,
        d.modified_at,
        COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'id', dt.id,
              'division_id', dt.division_id,
              'locale', dt.locale,
              'name', dt.name,
              'created_at', dt.created_at,
              'updated_at', dt.updated_at
            )
            ORDER BY dt.locale
          ) FILTER (WHERE dt.id IS NOT NULL),
          '[]'::jsonb
        ) AS translations
      FROM divisions d
      LEFT JOIN divisions_translations dt ON dt.division_id = d.division_id
      GROUP BY d.division_id
      ORDER BY d.name ASC
      LIMIT 300
    `);
  }

  private async queryUnions(
    filters: ListUnionFilters = {},
  ): Promise<UnionRow[]> {
    // Admin listing: inactive unions stay visible so they can be reactivated.
    // The public catalog reads through CatalogsService, not through here.
    const conditions: Prisma.Sql[] = [];

    if (filters.countryId) {
      conditions.push(Prisma.sql`u.country_id = ${filters.countryId}`);
    }
    if (filters.divisionId) {
      conditions.push(Prisma.sql`u.division_id = ${filters.divisionId}`);
    }

    return this.prisma.$queryRaw<UnionRow[]>(Prisma.sql`
      SELECT
        u.union_id,
        u.name,
        u.abbreviation,
        u.active,
        u.country_id,
        u.division_id,
        u.created_at,
        u.modified_at,
        (
          SELECT COUNT(*)::int
          FROM local_fields lf
          WHERE lf.union_id = u.union_id
            AND lf.active = TRUE
        ) AS active_local_fields_count,
        COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'id', ut.id,
              'union_id', ut.union_id,
              'locale', ut.locale,
              'name', ut.name,
              'created_at', ut.created_at,
              'updated_at', ut.updated_at
            )
            ORDER BY ut.locale
          ) FILTER (WHERE ut.id IS NOT NULL),
          '[]'::jsonb
        ) AS translations
      FROM unions u
      LEFT JOIN unions_translations ut ON ut.union_id = u.union_id
      ${conditions.length > 0 ? Prisma.sql`WHERE ${Prisma.join(conditions, ' AND ')}` : Prisma.empty}
      GROUP BY u.union_id
      ORDER BY u.name ASC
      LIMIT 500
    `);
  }

  private toCountMap<K extends string>(
    groups: Array<Record<K, number> & { _count: { _all: number } }>,
    key: K,
  ): Map<number, number> {
    return new Map(groups.map((group) => [group[key], group._count._all]));
  }

  private async countActiveUnionsForDivision(
    divisionId: number,
  ): Promise<number> {
    const rows = await this.prisma.$queryRaw<Array<{ count: bigint | number }>>(
      Prisma.sql`
        SELECT COUNT(*)::int AS count
        FROM unions
        WHERE division_id = ${divisionId}
          AND active = TRUE
      `,
    );
    return Number(rows[0]?.count ?? 0);
  }

  private async ensureDivisionUnique(
    values: {
      code?: string;
      name?: string;
      abbreviation?: string;
    },
    divisionId?: number,
  ): Promise<void> {
    if (values.code) {
      const rows = await this.prisma.$queryRaw<Array<{ division_id: number }>>(
        Prisma.sql`
          SELECT division_id
          FROM divisions
          WHERE LOWER(code) = LOWER(${values.code})
            ${divisionId ? Prisma.sql`AND division_id <> ${divisionId}` : Prisma.empty}
          LIMIT 1
        `,
      );
      if (rows.length > 0) {
        throw new AppConflictException(ErrorCode.ADMIN_DIVISION_CODE_CONFLICT);
      }
    }

    if (values.name) {
      const rows = await this.prisma.$queryRaw<Array<{ division_id: number }>>(
        Prisma.sql`
          SELECT division_id
          FROM divisions
          WHERE LOWER(name) = LOWER(${values.name})
            ${divisionId ? Prisma.sql`AND division_id <> ${divisionId}` : Prisma.empty}
          LIMIT 1
        `,
      );
      if (rows.length > 0) {
        throw new AppConflictException(ErrorCode.ADMIN_DIVISION_NAME_CONFLICT);
      }
    }

    if (values.abbreviation) {
      const rows = await this.prisma.$queryRaw<Array<{ division_id: number }>>(
        Prisma.sql`
          SELECT division_id
          FROM divisions
          WHERE LOWER(abbreviation) = LOWER(${values.abbreviation})
            ${divisionId ? Prisma.sql`AND division_id <> ${divisionId}` : Prisma.empty}
          LIMIT 1
        `,
      );
      if (rows.length > 0) {
        throw new AppConflictException(
          ErrorCode.ADMIN_DIVISION_ABBREVIATION_CONFLICT,
        );
      }
    }
  }

  private async ensureDivisionExists(divisionId: number): Promise<DivisionRow> {
    const rows = await this.prisma.$queryRaw<DivisionRow[]>(Prisma.sql`
      SELECT division_id, code, name, abbreviation, active, created_at, modified_at
      FROM divisions
      WHERE division_id = ${divisionId}
      LIMIT 1
    `);

    if (rows.length === 0) {
      throw new AppNotFoundException(ErrorCode.ADMIN_DIVISION_NOT_FOUND, {
        id: divisionId,
      });
    }

    return rows[0];
  }

  private async ensureCountryAliasUnambiguous(
    countryId: number,
  ): Promise<void> {
    const rows = await this.prisma.$queryRaw<Array<{ division_id: number }>>(
      Prisma.sql`
        SELECT DISTINCT division_id
        FROM unions
        WHERE country_id = ${countryId}
          AND active = TRUE
      `,
    );

    if (rows.length > 1) {
      throw new AppBadRequestException(
        ErrorCode.HIERARCHY_COUNTRY_DIVISION_AMBIGUOUS,
        { countryId },
      );
    }
  }

  private async openUnionDivisionHistory(
    tx: Pick<PrismaService, '$queryRaw' | '$executeRaw'>,
    unionId: number,
    divisionId: number,
    actorId: string,
  ): Promise<void> {
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO union_division_history (
        union_id,
        division_id,
        valid_from,
        valid_to,
        precision,
        created_by
      )
      VALUES (
        ${unionId},
        ${divisionId},
        CURRENT_DATE,
        NULL,
        'exact',
        ${actorId}::uuid
      )
      ON CONFLICT DO NOTHING
    `);
  }

  private async reassignUnionDivisionHistory(
    tx: Pick<PrismaService, '$queryRaw' | '$executeRaw'>,
    unionId: number,
    divisionId: number,
    actorId: string,
  ): Promise<void> {
    const openRows = await tx.$queryRaw<Array<{ valid_from: Date | string }>>(
      Prisma.sql`
        SELECT valid_from
        FROM union_division_history
        WHERE union_id = ${unionId}
          AND valid_to IS NULL
        LIMIT 1
      `,
    );

    const validFrom = openRows[0]?.valid_from
      ? new Date(openRows[0].valid_from)
      : null;
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);

    if (validFrom && validFrom >= today) {
      await tx.$executeRaw(Prisma.sql`
        UPDATE union_division_history
        SET division_id = ${divisionId},
            precision = 'exact',
            created_by = ${actorId}::uuid
        WHERE union_id = ${unionId}
          AND valid_to IS NULL
      `);
      return;
    }

    await tx.$executeRaw(Prisma.sql`
      UPDATE union_division_history
      SET valid_to = CURRENT_DATE
      WHERE union_id = ${unionId}
        AND valid_to IS NULL
    `);

    await this.openUnionDivisionHistory(tx, unionId, divisionId, actorId);
  }

  private unionCacheKeys({
    countryIds,
    divisionIds,
  }: {
    countryIds: Array<number | undefined>;
    divisionIds: Array<number | undefined>;
  }): string[] {
    const keys = new Set<string>([CATALOG_CACHE_KEYS.UNIONS()]);
    const countries = Array.from(
      new Set(countryIds.filter((id): id is number => typeof id === 'number')),
    );
    const divisions = Array.from(
      new Set(divisionIds.filter((id): id is number => typeof id === 'number')),
    );

    for (const countryId of countries) {
      keys.add(CATALOG_CACHE_KEYS.UNIONS(countryId));
    }
    for (const divisionId of divisions) {
      keys.add(CATALOG_CACHE_KEYS.UNIONS({ divisionId }));
    }
    for (const countryId of countries) {
      for (const divisionId of divisions) {
        keys.add(CATALOG_CACHE_KEYS.UNIONS({ countryId, divisionId }));
      }
    }

    return Array.from(keys);
  }

  private async ensureCountryUnique(
    name?: string,
    abbreviation?: string,
    countryId?: number,
  ) {
    if (name) {
      const existingByName = await this.prisma.countries.findFirst({
        where: {
          name: { equals: name, mode: 'insensitive' },
          ...(countryId ? { NOT: { country_id: countryId } } : {}),
        },
      });

      if (existingByName) {
        throw new AppConflictException(ErrorCode.ADMIN_COUNTRY_NAME_CONFLICT);
      }
    }

    if (abbreviation) {
      const existingByAbbreviation = await this.prisma.countries.findFirst({
        where: {
          abbreviation: { equals: abbreviation, mode: 'insensitive' },
          ...(countryId ? { NOT: { country_id: countryId } } : {}),
        },
      });

      if (existingByAbbreviation) {
        throw new AppConflictException(
          ErrorCode.ADMIN_COUNTRY_ABBREVIATION_CONFLICT,
        );
      }
    }
  }

  private async ensureUnionUnique(
    name?: string,
    abbreviation?: string,
    unionId?: number,
  ) {
    if (name) {
      const existingByName = await this.prisma.unions.findFirst({
        where: {
          name: { equals: name, mode: 'insensitive' },
          ...(unionId ? { NOT: { union_id: unionId } } : {}),
        },
      });

      if (existingByName) {
        throw new AppConflictException(ErrorCode.ADMIN_UNION_NAME_CONFLICT);
      }
    }

    if (abbreviation) {
      const existingByAbbreviation = await this.prisma.unions.findFirst({
        where: {
          abbreviation: { equals: abbreviation, mode: 'insensitive' },
          ...(unionId ? { NOT: { union_id: unionId } } : {}),
        },
      });

      if (existingByAbbreviation) {
        throw new AppConflictException(
          ErrorCode.ADMIN_UNION_ABBREVIATION_CONFLICT,
        );
      }
    }
  }

  private async ensureLocalFieldUnique(
    name?: string,
    abbreviation?: string,
    localFieldId?: number,
  ) {
    if (name) {
      const existingByName = await this.prisma.local_fields.findFirst({
        where: {
          name: { equals: name, mode: 'insensitive' },
          ...(localFieldId ? { NOT: { local_field_id: localFieldId } } : {}),
        },
      });

      if (existingByName) {
        throw new AppConflictException(
          ErrorCode.ADMIN_LOCAL_FIELD_NAME_CONFLICT,
        );
      }
    }

    if (abbreviation) {
      const existingByAbbreviation = await this.prisma.local_fields.findFirst({
        where: {
          abbreviation: { equals: abbreviation, mode: 'insensitive' },
          ...(localFieldId ? { NOT: { local_field_id: localFieldId } } : {}),
        },
      });

      if (existingByAbbreviation) {
        throw new AppConflictException(
          ErrorCode.ADMIN_LOCAL_FIELD_ABBREVIATION_CONFLICT,
        );
      }
    }
  }

  private async ensureCountryExists(countryId: number) {
    const country = await this.prisma.countries.findUnique({
      where: { country_id: countryId },
    });

    if (!country) {
      throw new AppNotFoundException(ErrorCode.ADMIN_COUNTRY_NOT_FOUND, {
        id: countryId,
      });
    }

    return country;
  }

  private async ensureUnionExists(unionId: number) {
    const rows = await this.prisma.$queryRaw<UnionRow[]>(Prisma.sql`
      SELECT union_id, name, abbreviation, active, country_id, division_id, created_at, modified_at
      FROM unions
      WHERE union_id = ${unionId}
      LIMIT 1
    `);
    const union = rows[0];

    if (!union) {
      throw new AppNotFoundException(ErrorCode.ADMIN_UNION_NOT_FOUND, {
        id: unionId,
      });
    }

    return union;
  }

  private async ensureLocalFieldExists(localFieldId: number) {
    const localField = await this.prisma.local_fields.findUnique({
      where: { local_field_id: localFieldId },
    });

    if (!localField) {
      throw new AppNotFoundException(ErrorCode.ADMIN_LOCAL_FIELD_NOT_FOUND, {
        id: localFieldId,
      });
    }

    return localField;
  }

  private async lockLocalFieldForUpdate(
    tx: Prisma.TransactionClient,
    localFieldId: number,
  ): Promise<LockedLocalFieldRow> {
    const rows = await tx.$queryRaw<LockedLocalFieldRow[]>(Prisma.sql`
      SELECT local_field_id, union_id, active, timezone
      FROM local_fields
      WHERE local_field_id = ${localFieldId}
      FOR UPDATE
    `);
    const localField = rows[0];

    if (!localField) {
      throw new AppNotFoundException(ErrorCode.ADMIN_LOCAL_FIELD_NOT_FOUND, {
        id: localFieldId,
      });
    }

    return localField;
  }

  private requireLocalFieldTimezone(
    timezone: string | null | undefined,
    active: boolean,
  ): string | null {
    if (!active && (timezone === null || timezone === undefined)) {
      return null;
    }

    const classification = classifyLocalFieldTimezone(timezone);
    if (!classification.ok) {
      throw new AppBadRequestException(
        ErrorCode.LOCAL_FIELD_TIMEZONE_UNAVAILABLE,
        { reason: classification.reason },
      );
    }

    return classification.value;
  }

  private async ensureDistrictExists(districtId: number) {
    const district = await this.prisma.districts.findUnique({
      where: { districlub_type_id: districtId },
    });

    if (!district) {
      throw new AppNotFoundException(ErrorCode.ADMIN_DISTRICT_NOT_FOUND, {
        id: districtId,
      });
    }

    return district;
  }

  private async ensureChurchExists(churchId: number) {
    const church = await this.prisma.churches.findUnique({
      where: { church_id: churchId },
    });

    if (!church) {
      throw new AppNotFoundException(ErrorCode.ADMIN_CHURCH_NOT_FOUND, {
        id: churchId,
      });
    }

    return church;
  }
}
