import { Injectable, Logger } from '@nestjs/common';
import {
  AppBadRequestException,
  AppConflictException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import {
  catalogInUseConflict,
  resolveCatalogStatusChange,
} from './catalog-status.policy';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  ECCLESIASTICAL_YEAR_TIMEZONE,
  EcclesiasticalYearService,
} from '../common/services/ecclesiastical-year.service';
import { calendarDateIn } from '../common/age/age.util';
import { filterBySearch } from '../common/search/accent-insensitive';
import { deriveUniqueCatalogCode } from '../common/utils/catalog-code';
import {
  CatalogCacheService,
  CATALOG_CACHE_KEYS,
  CLASSES_CACHE_NAMESPACE,
  HONORS_CACHE_NAMESPACE,
} from '../catalogs/catalog-cache.service';
import {
  CreateActivityTypeDto,
  CreateAllergyDto,
  CreateClubIdealDto,
  CreateClubTypeDto,
  CreateDiseaseDto,
  CreateEcclesiasticalYearDto,
  CreateHonorCategoryDto,
  CreateMedicineDto,
  HonorCategoryListQueryDto,
  CreateRelationshipTypeDto,
  UpdateActivityTypeDto,
  UpdateAllergyDto,
  UpdateClubIdealDto,
  UpdateClubTypeDto,
  UpdateDiseaseDto,
  UpdateEcclesiasticalYearDto,
  UpdateHonorCategoryDto,
  UpdateMedicineDto,
  UpdateRelationshipTypeDto,
} from './dto';
import { TranslationService } from '../common/services/translation.service';
import { forgetReferenceData } from '../common/reference-data/reference-memory';
import { CoordinatorScopeCache } from '../common/services/coordinator-scope-cache.service';
import { lockInvestitureAuthorizationYear } from '../investiture-requests/investiture-request-lock';

/** activity_types.code is VARCHAR(50). */
const ACTIVITY_TYPE_CODE_MAX_LENGTH = 50;

export type CatalogSummaryItem = {
  catalog: string;
  active: number;
  inactive: number;
};

type ActiveGroups = Array<{ active: boolean; _count: { _all: number } }>;

const activeGroup = () => ({
  by: ['active' as const],
  _count: { _all: true as const },
});

type HonorCategoryRecord = Prisma.honors_categoriesGetPayload<{
  include: { _count: { select: { honors: true } } };
}>;

@Injectable()
export class AdminReferenceService {
  private readonly logger = new Logger(AdminReferenceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly catalogCache: CatalogCacheService,
    private readonly translationService: TranslationService,
    private readonly ecclesiasticalYears: EcclesiasticalYearService,
    private readonly coordinatorScopeCache: CoordinatorScopeCache,
  ) {}

  private normalizeName(value: string): string {
    return value.trim().replace(/\s+/g, ' ');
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

  // ========================================
  // SUMMARY
  // ========================================

  /**
   * Active/inactive row counts for every catalog the admin panel manages.
   * `certifications` counts certification definitions (`certifications.active`).
   * Not cached: it is read once per panel load and must reflect a status
   * change made a moment ago.
   */
  async getCatalogsSummary(): Promise<{ items: CatalogSummaryItem[] }> {
    const p = this.prisma;
    const sources: Array<readonly [string, () => PromiseLike<unknown>]> = [
      ['divisions', () => p.divisions.groupBy(activeGroup())],
      ['countries', () => p.countries.groupBy(activeGroup())],
      ['unions', () => p.unions.groupBy(activeGroup())],
      ['local-fields', () => p.local_fields.groupBy(activeGroup())],
      ['districts', () => p.districts.groupBy(activeGroup())],
      ['churches', () => p.churches.groupBy(activeGroup())],
      ['club-types', () => p.club_types.groupBy(activeGroup())],
      ['club-ideals', () => p.club_ideals.groupBy(activeGroup())],
      ['classes', () => p.classes.groupBy(activeGroup())],
      ['class-modules', () => p.class_modules.groupBy(activeGroup())],
      ['class-sections', () => p.class_sections.groupBy(activeGroup())],
      ['certifications', () => p.certifications.groupBy(activeGroup())],
      [
        'ecclesiastical-years',
        () => p.ecclesiastical_years.groupBy(activeGroup()),
      ],
      ['activity-types', () => p.activity_types.groupBy(activeGroup())],
      ['honor-categories', () => p.honors_categories.groupBy(activeGroup())],
      ['honors', () => p.honors.groupBy(activeGroup())],
      ['master-honors', () => p.master_honors.groupBy(activeGroup())],
      ['allergies', () => p.allergies.groupBy(activeGroup())],
      ['diseases', () => p.diseases.groupBy(activeGroup())],
      ['medicines', () => p.medicines.groupBy(activeGroup())],
      ['relationship-types', () => p.relationship_types.groupBy(activeGroup())],
      [
        'finance-categories',
        () => p.finances_categories.groupBy(activeGroup()),
      ],
      [
        'inventory-categories',
        () => p.inventory_categories.groupBy(activeGroup()),
      ],
      [
        'camporee-event-types',
        () => p.camporee_event_types.groupBy(activeGroup()),
      ],
    ];

    const groups = (await Promise.all(
      sources.map(([, count]) => count()),
    )) as ActiveGroups[];

    return {
      items: sources.map(([catalog], index) => ({
        catalog,
        active: groups[index].find((g) => g.active)?._count._all ?? 0,
        inactive: groups[index].find((g) => !g.active)?._count._all ?? 0,
      })),
    };
  }

  // ========================================
  // ACTIVITY TYPES
  // ========================================

  async listActivityTypes() {
    // Small catalog table: expected to remain well under 50 rows.
    return this.prisma.activity_types.findMany({
      orderBy: { activity_type_id: 'asc' },
      take: 200,
      include: { translations: true },
    });
  }

  async createActivityType(dto: CreateActivityTypeDto, actorId: string) {
    const name = this.normalizeName(dto.name);

    this.translationService.validateTranslations(dto.translations);
    // The admin catalog form does not send a code: derive one from the name.
    const explicitCode = dto.code?.trim();
    const code = explicitCode || (await this.deriveActivityTypeCode(name));
    await this.ensureActivityTypeUnique(name, code);

    const activityType = await this.prisma.$transaction(async (tx) => {
      const created = await tx.activity_types.create({
        data: {
          code,
          name,
          description: dto.description,
          active: dto.active ?? true,
        },
      });

      await this.translationService.upsertTranslations(
        tx,
        'activity_types_translations',
        'activity_type_id',
        'activity_types_translations_unique_locale',
        created.activity_type_id,
        dto.translations,
        ['name', 'description'],
      );

      return created;
    });

    this.logMutation(
      'create',
      'activity_types',
      activityType.activity_type_id,
      actorId,
    );

    await this.catalogCache.invalidate(CATALOG_CACHE_KEYS.ACTIVITY_TYPES);

    return activityType;
  }

  async updateActivityType(
    activityTypeId: number,
    dto: UpdateActivityTypeDto,
    actorId: string,
    canChangeStatus = false,
  ) {
    const currentRecord = await this.ensureActivityTypeExists(activityTypeId);
    const statusChange = resolveCatalogStatusChange(
      currentRecord.active,
      dto.active,
      canChangeStatus,
    );
    if (statusChange === 'deactivate') {
      await this.assertCanDeactivateActivityType(activityTypeId);
    }
    const nextActive = statusChange === 'none' ? undefined : dto.active;

    const name = dto.name ? this.normalizeName(dto.name) : undefined;
    const code = dto.code ? dto.code.trim() : undefined;

    if (name || code) {
      await this.ensureActivityTypeUnique(
        name ?? undefined,
        code ?? undefined,
        activityTypeId,
      );
    }

    this.translationService.validateTranslations(dto.translations);

    const activityType = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.activity_types.update({
        where: { activity_type_id: activityTypeId },
        data: {
          ...(code ? { code } : {}),
          ...(name ? { name } : {}),
          ...(typeof dto.description === 'string'
            ? { description: dto.description }
            : {}),
          ...(typeof nextActive === 'boolean' ? { active: nextActive } : {}),
          modified_at: new Date(),
        },
      });

      await this.translationService.upsertTranslations(
        tx,
        'activity_types_translations',
        'activity_type_id',
        'activity_types_translations_unique_locale',
        activityTypeId,
        dto.translations,
        ['name', 'description'],
      );

      return updated;
    });

    this.logMutation('update', 'activity_types', activityTypeId, actorId);

    await this.catalogCache.invalidate(CATALOG_CACHE_KEYS.ACTIVITY_TYPES);

    return activityType;
  }

  async deleteActivityType(activityTypeId: number, actorId: string) {
    await this.ensureActivityTypeExists(activityTypeId);

    await this.assertCanDeactivateActivityType(activityTypeId);

    const activityType = await this.prisma.activity_types.update({
      where: { activity_type_id: activityTypeId },
      data: {
        active: false,
        modified_at: new Date(),
      },
    });

    this.logMutation('delete', 'activity_types', activityTypeId, actorId);

    await this.catalogCache.invalidate(CATALOG_CACHE_KEYS.ACTIVITY_TYPES);

    return activityType;
  }

  private async assertCanDeactivateActivityType(
    activityTypeId: number,
  ): Promise<void> {
    const count = await this.prisma.activities.count({
      where: { activity_type_id: activityTypeId, active: true },
    });
    if (count > 0) {
      throw catalogInUseConflict(
        ErrorCode.ADMIN_ACTIVITY_TYPE_IN_USE,
        activityTypeId,
        count,
      );
    }
  }

  private async ensureActivityTypeExists(activityTypeId: number) {
    const entity = await this.prisma.activity_types.findUnique({
      where: { activity_type_id: activityTypeId },
    });

    if (!entity) {
      throw new AppNotFoundException(ErrorCode.ADMIN_ACTIVITY_TYPE_NOT_FOUND, {
        id: activityTypeId,
      });
    }

    return entity;
  }

  private async deriveActivityTypeCode(name: string): Promise<string> {
    const code = await deriveUniqueCatalogCode(
      name,
      ACTIVITY_TYPE_CODE_MAX_LENGTH,
      async (candidate) =>
        Boolean(
          await this.prisma.activity_types.findFirst({
            where: { code: { equals: candidate, mode: 'insensitive' } },
            select: { activity_type_id: true },
          }),
        ),
    );

    if (!code) {
      throw new AppConflictException(
        ErrorCode.ADMIN_ACTIVITY_TYPE_CODE_CONFLICT,
      );
    }

    return code;
  }

  private async ensureActivityTypeUnique(
    name?: string,
    code?: string,
    excludeId?: number,
  ) {
    if (name) {
      const existingByName = await this.prisma.activity_types.findFirst({
        where: {
          name: { equals: name, mode: 'insensitive' },
          ...(excludeId ? { NOT: { activity_type_id: excludeId } } : {}),
        },
      });

      if (existingByName) {
        throw new AppConflictException(
          ErrorCode.ADMIN_ACTIVITY_TYPE_NAME_CONFLICT,
        );
      }
    }

    if (code) {
      const existingByCode = await this.prisma.activity_types.findFirst({
        where: {
          code: { equals: code, mode: 'insensitive' },
          ...(excludeId ? { NOT: { activity_type_id: excludeId } } : {}),
        },
      });

      if (existingByCode) {
        throw new AppConflictException(
          ErrorCode.ADMIN_ACTIVITY_TYPE_CODE_CONFLICT,
        );
      }
    }
  }

  async listRelationshipTypes() {
    // Small catalog table: expected to remain well under 100 rows.
    return this.prisma.relationship_types.findMany({
      orderBy: { name: 'asc' },
      take: 200,
      include: { translations: true },
    });
  }

  async createRelationshipType(
    dto: CreateRelationshipTypeDto,
    actorId: string,
  ) {
    const name = this.normalizeName(dto.name);
    this.translationService.validateTranslations(dto.translations);
    await this.ensureRelationshipTypeUnique(name);

    const relationshipType = await this.prisma.$transaction(async (tx) => {
      const created = await tx.relationship_types.create({
        data: {
          name,
          description: dto.description,
          active: dto.active ?? true,
        },
      });

      await this.translationService.upsertTranslations(
        tx,
        'relationship_types_translations',
        'relationship_type_id',
        'relationship_types_translations_unique_locale',
        created.relationship_type_id,
        dto.translations,
        ['name', 'description'],
      );

      return created;
    });

    this.logMutation(
      'create',
      'relationship_types',
      relationshipType.relationship_type_id,
      actorId,
    );

    await this.catalogCache.invalidate(CATALOG_CACHE_KEYS.RELATIONSHIP_TYPES);

    return relationshipType;
  }

  async updateRelationshipType(
    relationshipTypeId: string,
    dto: UpdateRelationshipTypeDto,
    actorId: string,
    canChangeStatus = false,
  ) {
    const currentRecord =
      await this.ensureRelationshipTypeExists(relationshipTypeId);
    const statusChange = resolveCatalogStatusChange(
      currentRecord.active,
      dto.active,
      canChangeStatus,
    );
    if (statusChange === 'deactivate') {
      await this.assertCanDeactivateRelationshipType(relationshipTypeId);
    }
    const nextActive = statusChange === 'none' ? undefined : dto.active;

    const name = dto.name ? this.normalizeName(dto.name) : undefined;

    if (name) {
      await this.ensureRelationshipTypeUnique(name, relationshipTypeId);
    }

    this.translationService.validateTranslations(dto.translations);

    const relationshipType = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.relationship_types.update({
        where: { relationship_type_id: relationshipTypeId },
        data: {
          ...(name ? { name } : {}),
          ...(typeof dto.description === 'string'
            ? { description: dto.description }
            : {}),
          ...(typeof nextActive === 'boolean' ? { active: nextActive } : {}),
          modified_at: new Date(),
        },
      });

      await this.translationService.upsertTranslations(
        tx,
        'relationship_types_translations',
        'relationship_type_id',
        'relationship_types_translations_unique_locale',
        relationshipTypeId,
        dto.translations,
        ['name', 'description'],
      );

      return updated;
    });

    this.logMutation(
      'update',
      'relationship_types',
      relationshipTypeId,
      actorId,
    );

    await this.catalogCache.invalidate(CATALOG_CACHE_KEYS.RELATIONSHIP_TYPES);

    return relationshipType;
  }

  async deleteRelationshipType(relationshipTypeId: string, actorId: string) {
    await this.ensureRelationshipTypeExists(relationshipTypeId);

    // Guardianships reference the relationship type: any row blocks the delete.
    await this.assertCanDeactivateRelationshipType(relationshipTypeId);

    const relationshipType = await this.prisma.relationship_types.update({
      where: { relationship_type_id: relationshipTypeId },
      data: {
        active: false,
        modified_at: new Date(),
      },
    });

    this.logMutation(
      'delete',
      'relationship_types',
      relationshipTypeId,
      actorId,
    );

    await this.catalogCache.invalidate(CATALOG_CACHE_KEYS.RELATIONSHIP_TYPES);

    return relationshipType;
  }

  private async assertCanDeactivateRelationshipType(
    relationshipTypeId: string,
  ): Promise<void> {
    const count = await this.prisma.guardianships.count({
      where: { relationship_type_id: relationshipTypeId },
    });
    if (count > 0) {
      throw catalogInUseConflict(
        ErrorCode.ADMIN_RELATIONSHIP_TYPE_IN_USE,
        relationshipTypeId,
        count,
      );
    }
  }

  async listAllergies() {
    // Small catalog table: expected to remain well under 500 rows.
    return this.prisma.allergies.findMany({
      orderBy: { name: 'asc' },
      take: 500,
      include: { translations: true },
    });
  }

  async createAllergy(dto: CreateAllergyDto, actorId: string) {
    const name = this.normalizeName(dto.name);
    this.translationService.validateTranslations(dto.translations);
    await this.ensureAllergyUnique(name);

    const allergy = await this.prisma.$transaction(async (tx) => {
      const created = await tx.allergies.create({
        data: {
          name,
          description: dto.description,
          active: dto.active ?? true,
        },
      });

      await this.translationService.upsertTranslations(
        tx,
        'allergies_translations',
        'allergy_id',
        'allergies_translations_unique_locale',
        created.allergy_id,
        dto.translations,
        ['name', 'description'],
      );

      return created;
    });

    this.logMutation('create', 'allergies', allergy.allergy_id, actorId);

    await this.catalogCache.invalidate(CATALOG_CACHE_KEYS.ALLERGIES);

    return allergy;
  }

  async updateAllergy(
    allergyId: number,
    dto: UpdateAllergyDto,
    actorId: string,
    canChangeStatus = false,
  ) {
    const currentRecord = await this.ensureAllergyExists(allergyId);
    const statusChange = resolveCatalogStatusChange(
      currentRecord.active,
      dto.active,
      canChangeStatus,
    );
    if (statusChange === 'deactivate') {
      await this.assertCanDeactivateAllergy(allergyId);
    }
    const nextActive = statusChange === 'none' ? undefined : dto.active;

    const name = dto.name ? this.normalizeName(dto.name) : undefined;
    if (name) {
      await this.ensureAllergyUnique(name, allergyId);
    }

    this.translationService.validateTranslations(dto.translations);

    const allergy = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.allergies.update({
        where: { allergy_id: allergyId },
        data: {
          ...(name ? { name } : {}),
          ...(typeof dto.description === 'string'
            ? { description: dto.description }
            : {}),
          ...(typeof nextActive === 'boolean' ? { active: nextActive } : {}),
          modified_at: new Date(),
        },
      });

      await this.translationService.upsertTranslations(
        tx,
        'allergies_translations',
        'allergy_id',
        'allergies_translations_unique_locale',
        allergyId,
        dto.translations,
        ['name', 'description'],
      );

      return updated;
    });

    this.logMutation('update', 'allergies', allergyId, actorId);

    await this.catalogCache.invalidate(CATALOG_CACHE_KEYS.ALLERGIES);

    return allergy;
  }

  async deleteAllergy(allergyId: number, actorId: string) {
    await this.ensureAllergyExists(allergyId);

    await this.assertCanDeactivateAllergy(allergyId);

    const allergy = await this.prisma.allergies.update({
      where: { allergy_id: allergyId },
      data: {
        active: false,
        modified_at: new Date(),
      },
    });

    this.logMutation('delete', 'allergies', allergyId, actorId);

    await this.catalogCache.invalidate(CATALOG_CACHE_KEYS.ALLERGIES);

    return allergy;
  }

  private async assertCanDeactivateAllergy(allergyId: number): Promise<void> {
    const count = await this.prisma.users_allergies.count({
      where: {
        allergy_id: allergyId,
        active: true,
      },
    });
    if (count > 0) {
      throw catalogInUseConflict(
        ErrorCode.ADMIN_ALLERGY_IN_USE,
        allergyId,
        count,
      );
    }
  }

  async listDiseases() {
    // Small catalog table: expected to remain well under 500 rows.
    return this.prisma.diseases.findMany({
      orderBy: { name: 'asc' },
      take: 500,
      include: { translations: true },
    });
  }

  async createDisease(dto: CreateDiseaseDto, actorId: string) {
    const name = this.normalizeName(dto.name);
    this.translationService.validateTranslations(dto.translations);
    await this.ensureDiseaseUnique(name);

    const disease = await this.prisma.$transaction(async (tx) => {
      const created = await tx.diseases.create({
        data: {
          name,
          description: dto.description,
          active: dto.active ?? true,
        },
      });

      await this.translationService.upsertTranslations(
        tx,
        'diseases_translations',
        'disease_id',
        'diseases_translations_unique_locale',
        created.disease_id,
        dto.translations,
        ['name', 'description'],
      );

      return created;
    });

    this.logMutation('create', 'diseases', disease.disease_id, actorId);

    await this.catalogCache.invalidate(CATALOG_CACHE_KEYS.DISEASES);

    return disease;
  }

  async updateDisease(
    diseaseId: number,
    dto: UpdateDiseaseDto,
    actorId: string,
    canChangeStatus = false,
  ) {
    const currentRecord = await this.ensureDiseaseExists(diseaseId);
    const statusChange = resolveCatalogStatusChange(
      currentRecord.active,
      dto.active,
      canChangeStatus,
    );
    if (statusChange === 'deactivate') {
      await this.assertCanDeactivateDisease(diseaseId);
    }
    const nextActive = statusChange === 'none' ? undefined : dto.active;

    const name = dto.name ? this.normalizeName(dto.name) : undefined;
    if (name) {
      await this.ensureDiseaseUnique(name, diseaseId);
    }

    this.translationService.validateTranslations(dto.translations);

    const disease = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.diseases.update({
        where: { disease_id: diseaseId },
        data: {
          ...(name ? { name } : {}),
          ...(typeof dto.description === 'string'
            ? { description: dto.description }
            : {}),
          ...(typeof nextActive === 'boolean' ? { active: nextActive } : {}),
          modified_at: new Date(),
        },
      });

      await this.translationService.upsertTranslations(
        tx,
        'diseases_translations',
        'disease_id',
        'diseases_translations_unique_locale',
        diseaseId,
        dto.translations,
        ['name', 'description'],
      );

      return updated;
    });

    this.logMutation('update', 'diseases', diseaseId, actorId);

    await this.catalogCache.invalidate(CATALOG_CACHE_KEYS.DISEASES);

    return disease;
  }

  async deleteDisease(diseaseId: number, actorId: string) {
    await this.ensureDiseaseExists(diseaseId);

    await this.assertCanDeactivateDisease(diseaseId);

    const disease = await this.prisma.diseases.update({
      where: { disease_id: diseaseId },
      data: {
        active: false,
        modified_at: new Date(),
      },
    });

    this.logMutation('delete', 'diseases', diseaseId, actorId);

    await this.catalogCache.invalidate(CATALOG_CACHE_KEYS.DISEASES);

    return disease;
  }

  private async assertCanDeactivateDisease(diseaseId: number): Promise<void> {
    const count = await this.prisma.users_diseases.count({
      where: {
        disease_id: diseaseId,
        active: true,
      },
    });
    if (count > 0) {
      throw catalogInUseConflict(
        ErrorCode.ADMIN_DISEASE_IN_USE,
        diseaseId,
        count,
      );
    }
  }

  async listMedicines() {
    // Small catalog table: expected to remain well under 500 rows.
    return this.prisma.medicines.findMany({
      orderBy: { name: 'asc' },
      take: 500,
      include: { translations: true },
    });
  }

  async createMedicine(dto: CreateMedicineDto, actorId: string) {
    const name = this.normalizeName(dto.name);
    this.translationService.validateTranslations(dto.translations);
    await this.ensureMedicineUnique(name);

    const medicine = await this.prisma.$transaction(async (tx) => {
      const created = await tx.medicines.create({
        data: {
          name,
          description: dto.description,
          active: dto.active ?? true,
        },
      });

      await this.translationService.upsertTranslations(
        tx,
        'medicines_translations',
        'medicine_id',
        'medicines_translations_unique_locale',
        created.medicine_id,
        dto.translations,
        ['name', 'description'],
      );

      return created;
    });

    this.logMutation('create', 'medicines', medicine.medicine_id, actorId);

    await this.catalogCache.invalidate(CATALOG_CACHE_KEYS.MEDICINES);

    return medicine;
  }

  async updateMedicine(
    medicineId: number,
    dto: UpdateMedicineDto,
    actorId: string,
    canChangeStatus = false,
  ) {
    const currentRecord = await this.ensureMedicineExists(medicineId);
    const statusChange = resolveCatalogStatusChange(
      currentRecord.active,
      dto.active,
      canChangeStatus,
    );
    if (statusChange === 'deactivate') {
      await this.assertCanDeactivateMedicine(medicineId);
    }
    const nextActive = statusChange === 'none' ? undefined : dto.active;

    const name = dto.name ? this.normalizeName(dto.name) : undefined;
    if (name) {
      await this.ensureMedicineUnique(name, medicineId);
    }

    this.translationService.validateTranslations(dto.translations);

    const medicine = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.medicines.update({
        where: { medicine_id: medicineId },
        data: {
          ...(name ? { name } : {}),
          ...(typeof dto.description === 'string'
            ? { description: dto.description }
            : {}),
          ...(typeof nextActive === 'boolean' ? { active: nextActive } : {}),
          modified_at: new Date(),
        },
      });

      await this.translationService.upsertTranslations(
        tx,
        'medicines_translations',
        'medicine_id',
        'medicines_translations_unique_locale',
        medicineId,
        dto.translations,
        ['name', 'description'],
      );

      return updated;
    });

    this.logMutation('update', 'medicines', medicineId, actorId);

    await this.catalogCache.invalidate(CATALOG_CACHE_KEYS.MEDICINES);

    return medicine;
  }

  async deleteMedicine(medicineId: number, actorId: string) {
    await this.ensureMedicineExists(medicineId);

    await this.assertCanDeactivateMedicine(medicineId);

    const medicine = await this.prisma.medicines.update({
      where: { medicine_id: medicineId },
      data: {
        active: false,
        modified_at: new Date(),
      },
    });

    this.logMutation('delete', 'medicines', medicineId, actorId);

    await this.catalogCache.invalidate(CATALOG_CACHE_KEYS.MEDICINES);

    return medicine;
  }

  private async assertCanDeactivateMedicine(medicineId: number): Promise<void> {
    const count = await this.prisma.users_medicines.count({
      where: {
        medicine_id: medicineId,
        active: true,
      },
    });
    if (count > 0) {
      throw catalogInUseConflict(
        ErrorCode.ADMIN_MEDICINE_IN_USE,
        medicineId,
        count,
      );
    }
  }

  async listEcclesiasticalYears() {
    // One record per year: expected to grow by at most one row per year.
    // Admin view: inactive years are listed too so the panel can show and
    // reactivate them. Public selectors read through CatalogsService.
    return this.prisma.ecclesiastical_years.findMany({
      orderBy: { start_date: 'desc' },
      take: 100,
    });
  }

  async listClubIdeals() {
    // Static catalog defined per club type: expected to remain under 200 rows.
    return this.prisma.club_ideals.findMany({
      orderBy: [{ club_type_id: 'asc' }, { ideal_order: 'asc' }],
      take: 200,
      include: { translations: true },
    });
  }

  // ========================================
  // CLUB TYPES
  // ========================================

  async listClubTypes() {
    return this.prisma.club_types.findMany({
      orderBy: { name: 'asc' },
      take: 50,
      include: { translations: true },
    });
  }

  async createClubType(dto: CreateClubTypeDto, actorId: string) {
    const name = this.normalizeName(dto.name);
    this.translationService.validateTranslations(dto.translations);
    await this.ensureClubTypeUnique(name);

    const clubType = await this.prisma.$transaction(async (tx) => {
      const created = await tx.club_types.create({
        data: {
          name,
          active: dto.active ?? true,
        },
      });

      await this.translationService.upsertTranslations(
        tx,
        'club_types_translations',
        'club_type_id',
        'club_types_translations_unique_locale',
        created.club_type_id,
        dto.translations,
        ['name'],
      );

      return created;
    });

    forgetReferenceData(this.prisma, 'clubs');

    this.logMutation('create', 'club_types', clubType.club_type_id, actorId);
    await this.catalogCache.invalidate(CATALOG_CACHE_KEYS.CLUB_TYPES);
    await this.catalogCache.bumpEpoch(HONORS_CACHE_NAMESPACE);
    await this.catalogCache.bumpEpoch(CLASSES_CACHE_NAMESPACE);

    return clubType;
  }

  async updateClubType(
    clubTypeId: number,
    dto: UpdateClubTypeDto,
    actorId: string,
    canChangeStatus = false,
  ) {
    const currentRecord = await this.ensureClubTypeExists(clubTypeId);
    const statusChange = resolveCatalogStatusChange(
      currentRecord.active,
      dto.active,
      canChangeStatus,
    );
    if (statusChange === 'deactivate') {
      await this.assertCanDeactivateClubType(clubTypeId);
    }
    const nextActive = statusChange === 'none' ? undefined : dto.active;

    const name = dto.name ? this.normalizeName(dto.name) : undefined;
    if (name) {
      await this.ensureClubTypeUnique(name, clubTypeId);
    }

    this.translationService.validateTranslations(dto.translations);

    const clubType = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.club_types.update({
        where: { club_type_id: clubTypeId },
        data: {
          ...(name ? { name } : {}),
          ...(typeof nextActive === 'boolean' ? { active: nextActive } : {}),
          modified_at: new Date(),
        },
      });

      await this.translationService.upsertTranslations(
        tx,
        'club_types_translations',
        'club_type_id',
        'club_types_translations_unique_locale',
        clubTypeId,
        dto.translations,
        ['name'],
      );

      return updated;
    });

    forgetReferenceData(this.prisma, 'clubs');
    await this.coordinatorScopeCache.invalidateAll();

    this.logMutation('update', 'club_types', clubTypeId, actorId);
    await this.catalogCache.invalidate(CATALOG_CACHE_KEYS.CLUB_TYPES);
    await this.catalogCache.bumpEpoch(HONORS_CACHE_NAMESPACE);
    await this.catalogCache.bumpEpoch(CLASSES_CACHE_NAMESPACE);

    return clubType;
  }

  async deleteClubType(clubTypeId: number, actorId: string) {
    await this.ensureClubTypeExists(clubTypeId);

    await this.assertCanDeactivateClubType(clubTypeId);

    const clubType = await this.prisma.club_types.update({
      where: { club_type_id: clubTypeId },
      data: {
        active: false,
        modified_at: new Date(),
      },
    });

    forgetReferenceData(this.prisma, 'clubs');
    await this.coordinatorScopeCache.invalidateAll();

    this.logMutation('delete', 'club_types', clubTypeId, actorId);
    await this.catalogCache.invalidate(CATALOG_CACHE_KEYS.CLUB_TYPES);
    await this.catalogCache.bumpEpoch(HONORS_CACHE_NAMESPACE);
    await this.catalogCache.bumpEpoch(CLASSES_CACHE_NAMESPACE);

    return clubType;
  }

  private async assertCanDeactivateClubType(clubTypeId: number): Promise<void> {
    const count = await this.prisma.club_sections.count({
      where: { club_type_id: clubTypeId, active: true },
    });
    if (count > 0) {
      throw catalogInUseConflict(
        ErrorCode.ADMIN_CLUB_TYPE_IN_USE,
        clubTypeId,
        count,
      );
    }
  }

  private async ensureClubTypeExists(clubTypeId: number) {
    const entity = await this.prisma.club_types.findUnique({
      where: { club_type_id: clubTypeId },
    });

    if (!entity) {
      throw new AppNotFoundException(ErrorCode.ADMIN_CLUB_TYPE_NOT_FOUND, {
        id: clubTypeId,
      });
    }

    return entity;
  }

  private async ensureClubTypeUnique(name: string, excludeId?: number) {
    const existing = await this.prisma.club_types.findFirst({
      where: {
        name: { equals: name, mode: 'insensitive' },
        ...(excludeId ? { NOT: { club_type_id: excludeId } } : {}),
      },
    });

    if (existing) {
      throw new AppConflictException(ErrorCode.ADMIN_CLUB_TYPE_NAME_CONFLICT);
    }
  }

  // ========================================
  // CLUB IDEALS (admin CRUD)
  // ========================================

  async createClubIdeal(dto: CreateClubIdealDto, actorId: string) {
    const name = this.normalizeName(dto.name);

    // Ensure referenced club type exists
    await this.ensureClubTypeExists(dto.club_type_id);

    this.translationService.validateTranslations(dto.translations);

    const clubIdeal = await this.prisma.$transaction(async (tx) => {
      const created = await tx.club_ideals.create({
        data: {
          name,
          club_type_id: dto.club_type_id,
          ideal_order: dto.ideal_order,
          ideal: dto.ideal ?? null,
          active: dto.active ?? true,
        },
      });

      // CRITICAL: club_ideals uses ['name', 'ideal'] — NOT the default ['name', 'description']
      await this.translationService.upsertTranslations(
        tx,
        'club_ideals_translations',
        'club_ideal_id',
        'club_ideals_translations_unique_locale',
        created.club_ideal_id,
        dto.translations,
        ['name', 'ideal'],
      );

      return created;
    });

    this.logMutation('create', 'club_ideals', clubIdeal.club_ideal_id, actorId);
    await this.catalogCache.invalidate(
      CATALOG_CACHE_KEYS.CLUB_IDEALS(dto.club_type_id),
    );
    await this.catalogCache.invalidate(CATALOG_CACHE_KEYS.CLUB_IDEALS());

    return clubIdeal;
  }

  async updateClubIdeal(
    clubIdealId: number,
    dto: UpdateClubIdealDto,
    actorId: string,
    canChangeStatus = false,
  ) {
    const existing = await this.ensureClubIdealExists(clubIdealId);
    const statusChange = resolveCatalogStatusChange(
      existing.active,
      dto.active,
      canChangeStatus,
    );
    const nextActive = statusChange === 'none' ? undefined : dto.active;

    const name = dto.name ? this.normalizeName(dto.name) : undefined;

    this.translationService.validateTranslations(dto.translations);

    const clubIdeal = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.club_ideals.update({
        where: { club_ideal_id: clubIdealId },
        data: {
          ...(name ? { name } : {}),
          ...(typeof dto.ideal_order === 'number'
            ? { ideal_order: dto.ideal_order }
            : {}),
          ...(typeof dto.ideal === 'string' ? { ideal: dto.ideal } : {}),
          ...(typeof nextActive === 'boolean' ? { active: nextActive } : {}),
          modified_at: new Date(),
        },
      });

      // CRITICAL: club_ideals uses ['name', 'ideal'] — NOT the default ['name', 'description']
      await this.translationService.upsertTranslations(
        tx,
        'club_ideals_translations',
        'club_ideal_id',
        'club_ideals_translations_unique_locale',
        clubIdealId,
        dto.translations,
        ['name', 'ideal'],
      );

      return updated;
    });

    this.logMutation('update', 'club_ideals', clubIdealId, actorId);
    await this.catalogCache.invalidate(
      CATALOG_CACHE_KEYS.CLUB_IDEALS(existing.club_type_id),
    );
    await this.catalogCache.invalidate(CATALOG_CACHE_KEYS.CLUB_IDEALS());

    return clubIdeal;
  }

  async deleteClubIdeal(clubIdealId: number, actorId: string) {
    const existing = await this.ensureClubIdealExists(clubIdealId);

    const clubIdeal = await this.prisma.club_ideals.update({
      where: { club_ideal_id: clubIdealId },
      data: {
        active: false,
        modified_at: new Date(),
      },
    });

    this.logMutation('delete', 'club_ideals', clubIdealId, actorId);
    await this.catalogCache.invalidate(
      CATALOG_CACHE_KEYS.CLUB_IDEALS(existing.club_type_id),
    );
    await this.catalogCache.invalidate(CATALOG_CACHE_KEYS.CLUB_IDEALS());

    return clubIdeal;
  }

  private async ensureClubIdealExists(clubIdealId: number) {
    const entity = await this.prisma.club_ideals.findUnique({
      where: { club_ideal_id: clubIdealId },
    });

    if (!entity) {
      throw new AppNotFoundException(ErrorCode.ADMIN_CLUB_IDEAL_NOT_FOUND, {
        id: clubIdealId,
      });
    }

    return entity;
  }

  private async activeYearIds(
    tx: Prisma.TransactionClient,
    exceptYearId?: number,
  ): Promise<number[]> {
    const rows = await tx.ecclesiastical_years.findMany({
      where: {
        active: true,
        ...(exceptYearId === undefined
          ? {}
          : { NOT: { year_id: exceptYearId } }),
      },
      select: { year_id: true },
    });
    return Array.isArray(rows) ? rows.map((row) => row.year_id) : [];
  }

  private async lockEcclesiasticalYears(
    tx: Prisma.TransactionClient,
    yearIds: number[],
  ): Promise<void> {
    for (const yearId of [...new Set(yearIds)].sort(
      (left, right) => left - right,
    )) {
      await lockInvestitureAuthorizationYear(tx, yearId);
    }
  }

  async createEcclesiasticalYear(
    dto: CreateEcclesiasticalYearDto,
    actorId: string,
  ) {
    const startDate = this.parseCatalogDate(dto.start_date);
    const endDate = this.parseCatalogDate(dto.end_date);
    this.validateDateRange(startDate, endDate);
    this.assertEcclesiasticalYearShape(startDate, endDate);

    const data = {
      start_date: startDate,
      end_date: endDate,
      active: dto.active ?? false,
    };

    const year = await this.withEcclesiasticalYearOverlapGuard(() =>
      this.prisma.$transaction(async (tx) => {
        await this.assertNoEcclesiasticalYearOverlap(tx, startDate, endDate);
        await this.assertNoEcclesiasticalYearGap(tx, startDate, endDate);
        if (data.active) {
          await this.lockEcclesiasticalYears(tx, await this.activeYearIds(tx));
          await tx.ecclesiastical_years.updateMany({
            where: { active: true },
            data: { active: false, modified_at: new Date() },
          });
        }

        const created = await tx.ecclesiastical_years.create({ data });
        if (
          await this.activateIfClosingWaits(tx, {
            year_id: created.year_id,
            start_date: startDate,
            end_date: endDate,
            active: data.active,
          })
        ) {
          return { ...created, active: true };
        }
        return created;
      }),
    );

    this.logMutation('create', 'ecclesiastical_years', year.year_id, actorId);

    await this.catalogCache.invalidateMany([
      CATALOG_CACHE_KEYS.ECCLESIASTICAL_YEARS,
      CATALOG_CACHE_KEYS.ECCLESIASTICAL_YEARS_CURRENT,
    ]);
    // The public classes list filters by the active year's availability window.
    await this.catalogCache.bumpEpoch(CLASSES_CACHE_NAMESPACE);
    this.ecclesiasticalYears.invalidateCurrentYearCache();

    return year;
  }

  async updateEcclesiasticalYear(
    yearId: number,
    dto: UpdateEcclesiasticalYearDto,
    actorId: string,
    canChangeStatus = false,
  ) {
    const current = await this.ensureEcclesiasticalYearExists(yearId);
    const statusChange = resolveCatalogStatusChange(
      current.active,
      dto.active,
      canChangeStatus,
    );
    if (statusChange === 'deactivate') {
      await this.assertCanDeactivateEcclesiasticalYear(yearId);
    }
    const nextActive = statusChange === 'none' ? undefined : dto.active;

    const startDate = dto.start_date
      ? this.parseCatalogDate(dto.start_date)
      : current.start_date;
    const endDate = dto.end_date
      ? this.parseCatalogDate(dto.end_date)
      : current.end_date;
    this.validateDateRange(startDate, endDate);
    const datesChange =
      startDate.getTime() !== current.start_date.getTime() ||
      endDate.getTime() !== current.end_date.getTime();
    if (datesChange) {
      await this.assertEcclesiasticalYearDatesEditable(yearId);
      this.assertEcclesiasticalYearShape(startDate, endDate);
    }

    const year = await this.withEcclesiasticalYearOverlapGuard(() =>
      this.prisma.$transaction(async (tx) => {
        await this.assertNoEcclesiasticalYearOverlap(
          tx,
          startDate,
          endDate,
          yearId,
        );
        if (datesChange) {
          await this.assertNoEcclesiasticalYearGap(
            tx,
            startDate,
            endDate,
            yearId,
          );
        }
        const closing = [yearId];
        if (nextActive === true) {
          closing.push(...(await this.activeYearIds(tx, yearId)));
        }
        await this.lockEcclesiasticalYears(tx, closing);
        if (nextActive === true) {
          await tx.ecclesiastical_years.updateMany({
            where: { active: true, NOT: { year_id: yearId } },
            data: { active: false, modified_at: new Date() },
          });
        }

        return tx.ecclesiastical_years.update({
          where: { year_id: yearId },
          data: {
            ...(dto.start_date ? { start_date: startDate } : {}),
            ...(dto.end_date ? { end_date: endDate } : {}),
            ...(typeof nextActive === 'boolean' ? { active: nextActive } : {}),
            modified_at: new Date(),
          },
        });
      }),
    );

    this.logMutation('update', 'ecclesiastical_years', yearId, actorId);

    await this.catalogCache.invalidateMany([
      CATALOG_CACHE_KEYS.ECCLESIASTICAL_YEARS,
      CATALOG_CACHE_KEYS.ECCLESIASTICAL_YEARS_CURRENT,
    ]);
    // The public classes list filters by the active year's availability window.
    await this.catalogCache.bumpEpoch(CLASSES_CACHE_NAMESPACE);
    this.ecclesiasticalYears.invalidateCurrentYearCache();

    return year;
  }

  async deleteEcclesiasticalYear(yearId: number, actorId: string) {
    await this.ensureEcclesiasticalYearExists(yearId);

    await this.assertCanDeactivateEcclesiasticalYear(yearId);

    const year = await this.prisma.$transaction(async (tx) => {
      await lockInvestitureAuthorizationYear(tx, yearId);
      return tx.ecclesiastical_years.update({
        where: { year_id: yearId },
        data: {
          active: false,
          modified_at: new Date(),
        },
      });
    });

    this.logMutation('delete', 'ecclesiastical_years', yearId, actorId);

    await this.catalogCache.invalidateMany([
      CATALOG_CACHE_KEYS.ECCLESIASTICAL_YEARS,
      CATALOG_CACHE_KEYS.ECCLESIASTICAL_YEARS_CURRENT,
    ]);
    // The public classes list filters by the active year's availability window.
    await this.catalogCache.bumpEpoch(CLASSES_CACHE_NAMESPACE);
    this.ecclesiasticalYears.invalidateCurrentYearCache();

    return year;
  }

  private async assertCanDeactivateEcclesiasticalYear(
    yearId: number,
  ): Promise<void> {
    const count = await this.prisma.club_role_assignments.count({
      where: {
        ecclesiastical_year_id: yearId,
        active: true,
      },
    });
    if (count > 0) {
      throw catalogInUseConflict(
        ErrorCode.ADMIN_ECCLESIASTICAL_YEAR_HAS_ACTIVE_ASSIGNMENTS,
        yearId,
        count,
      );
    }
  }

  async listHonorCategories(
    query: HonorCategoryListQueryDto = new HonorCategoryListQueryDto(),
  ) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const search = query.search?.trim();
    const args = {
      orderBy: { name: 'asc' as const },
      include: {
        _count: {
          select: { honors: true },
        },
        translations: {
          select: { locale: true, name: true, description: true },
        },
      },
    };

    // Accent-insensitive search cannot be expressed as a Prisma filter. The
    // catalog is tiny, so it is filtered and paginated here.
    if (search) {
      const matches = filterBySearch(
        await this.prisma.honors_categories.findMany(args),
        search,
        (category) => [category.name],
      );
      return {
        items: matches.slice((page - 1) * limit, page * limit),
        total: matches.length,
        page,
        limit,
      };
    }

    const [items, total] = await Promise.all([
      this.prisma.honors_categories.findMany({
        ...args,
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.honors_categories.count(),
    ]);

    return {
      items,
      total,
      page,
      limit,
    };
  }

  async getHonorCategory(id: number): Promise<HonorCategoryRecord> {
    return this.prisma.honors_categories.findUniqueOrThrow({
      where: { honor_category_id: id },
      include: {
        _count: {
          select: { honors: true },
        },
      },
    });
  }

  async createHonorCategory(
    dto: CreateHonorCategoryDto,
    actorId: string,
  ): Promise<HonorCategoryRecord> {
    this.translationService.validateTranslations(dto.translations);
    const name = this.normalizeName(dto.name);
    await this.ensureHonorCategoryUnique(name);

    const { translations, ...mainData } = dto;

    const category = await this.prisma.$transaction(async (tx) => {
      const record = await tx.honors_categories.create({
        data: {
          name,
          description: mainData.description,
          icon: mainData.icon ?? null,
          active: mainData.active ?? true,
        },
        include: {
          _count: {
            select: { honors: true },
          },
        },
      });

      await this.translationService.upsertTranslations(
        tx,
        'honors_categories_translations',
        'honor_category_id',
        'honor_category_id_locale',
        record.honor_category_id,
        translations,
      );

      return record;
    });

    this.logMutation(
      'create',
      'honors_categories',
      category.honor_category_id,
      actorId,
    );
    await this.catalogCache.bumpEpoch(HONORS_CACHE_NAMESPACE);
    return category;
  }

  async updateHonorCategory(
    id: number,
    dto: UpdateHonorCategoryDto,
    actorId: string,
    canChangeStatus = false,
  ): Promise<HonorCategoryRecord> {
    this.translationService.validateTranslations(dto.translations);
    const currentRecord = await this.ensureHonorCategoryExists(id);
    const statusChange = resolveCatalogStatusChange(
      currentRecord.active,
      dto.active,
      canChangeStatus,
    );
    if (statusChange === 'deactivate') {
      await this.assertCanDeactivateHonorCategory(id);
    }
    const nextActive = statusChange === 'none' ? undefined : dto.active;

    const name = dto.name ? this.normalizeName(dto.name) : undefined;
    if (name) {
      await this.ensureHonorCategoryUnique(name, id);
    }

    const { translations, ...mainDto } = dto;

    const category = await this.prisma.$transaction(async (tx) => {
      const record = await tx.honors_categories.update({
        where: { honor_category_id: id },
        data: {
          ...(name ? { name } : {}),
          ...(typeof mainDto.description === 'string'
            ? { description: mainDto.description }
            : {}),
          ...(mainDto.icon !== undefined ? { icon: mainDto.icon } : {}),
          ...(typeof nextActive === 'boolean' ? { active: nextActive } : {}),
          modified_at: new Date(),
        },
        include: {
          _count: {
            select: { honors: true },
          },
        },
      });

      await this.translationService.upsertTranslations(
        tx,
        'honors_categories_translations',
        'honor_category_id',
        'honor_category_id_locale',
        id,
        translations,
      );

      return record;
    });

    this.logMutation('update', 'honors_categories', id, actorId);
    await this.catalogCache.bumpEpoch(HONORS_CACHE_NAMESPACE);
    return category;
  }

  async deleteHonorCategory(
    id: number,
    actorId: string,
  ): Promise<HonorCategoryRecord> {
    await this.ensureHonorCategoryExists(id);

    await this.assertCanDeactivateHonorCategory(id);

    const category = await this.prisma.honors_categories.update({
      where: { honor_category_id: id },
      data: {
        active: false,
        modified_at: new Date(),
      },
      include: {
        _count: {
          select: { honors: true },
        },
      },
    });

    this.logMutation('delete', 'honors_categories', id, actorId);
    await this.catalogCache.bumpEpoch(HONORS_CACHE_NAMESPACE);
    return category;
  }

  private async assertCanDeactivateHonorCategory(id: number): Promise<void> {
    const count = await this.prisma.honors.count({
      where: {
        honors_category_id: id,
        active: true,
      },
    });
    if (count > 0) {
      throw catalogInUseConflict(
        ErrorCode.ADMIN_HONOR_CATEGORY_IN_USE,
        id,
        count,
      );
    }
  }

  private parseCatalogDate(value: string): Date {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
    if (!match) {
      return new Date(value);
    }
    return new Date(
      Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
    );
  }

  private async assertNoEcclesiasticalYearOverlap(
    tx: Prisma.TransactionClient,
    startDate: Date,
    endDate: Date,
    excludeYearId?: number,
  ) {
    const overlap = await tx.ecclesiastical_years.findFirst({
      where: {
        start_date: { lte: endDate },
        end_date: { gte: startDate },
        ...(excludeYearId ? { year_id: { not: excludeYearId } } : {}),
      },
      select: { year_id: true },
    });
    if (overlap) {
      throw new AppConflictException(
        ErrorCode.ADMIN_ECCLESIASTICAL_YEAR_OVERLAP,
        { id: overlap.year_id },
      );
    }
  }

  /**
   * Quarters and the monthly report per calendar month only add up when the
   * year starts on day 1 of a month, ends on the last day of a month and lasts
   * exactly 12 months.
   */
  private assertEcclesiasticalYearShape(startDate: Date, endDate: Date) {
    const dayAfterEnd = new Date(endDate.getTime() + 24 * 60 * 60 * 1000);
    if (startDate.getUTCDate() !== 1 || dayAfterEnd.getUTCDate() !== 1) {
      throw new AppBadRequestException(
        ErrorCode.ADMIN_ECCLESIASTICAL_YEAR_MONTH_BOUNDS,
      );
    }
    const twelveMonthsLater = new Date(
      Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth() + 12, 1),
    );
    if (dayAfterEnd.getTime() !== twelveMonthsLater.getTime()) {
      throw new AppBadRequestException(
        ErrorCode.ADMIN_ECCLESIASTICAL_YEAR_LENGTH,
      );
    }
  }

  /**
   * Consecutive years leave no gap: the previous year (if any) ends the day
   * before `startDate` and the next one (if any) starts the day after
   * `endDate`.
   */
  private async assertNoEcclesiasticalYearGap(
    tx: Prisma.TransactionClient,
    startDate: Date,
    endDate: Date,
    excludeYearId?: number,
  ) {
    const notSelf = excludeYearId ? { year_id: { not: excludeYearId } } : {};
    const [previous, next] = await Promise.all([
      tx.ecclesiastical_years.findFirst({
        where: { start_date: { lt: startDate }, ...notSelf },
        orderBy: { start_date: 'desc' },
        select: { year_id: true, end_date: true },
      }),
      tx.ecclesiastical_years.findFirst({
        where: { start_date: { gt: startDate }, ...notSelf },
        orderBy: { start_date: 'asc' },
        select: { year_id: true, start_date: true },
      }),
    ]);
    const dayMs = 24 * 60 * 60 * 1000;
    if (
      previous &&
      previous.end_date.getTime() + dayMs !== startDate.getTime()
    ) {
      throw new AppBadRequestException(
        ErrorCode.ADMIN_ECCLESIASTICAL_YEAR_GAP,
        {
          id: previous.year_id,
        },
      );
    }
    if (next && endDate.getTime() + dayMs !== next.start_date.getTime()) {
      throw new AppBadRequestException(
        ErrorCode.ADMIN_ECCLESIASTICAL_YEAR_GAP,
        {
          id: next.year_id,
        },
      );
    }
  }

  /**
   * A year whose closing is running or done keeps its dates: its reports,
   * quarters and closing were computed with them.
   */
  private async assertEcclesiasticalYearDatesEditable(yearId: number) {
    const closure = await this.prisma.year_end_closures.findUnique({
      where: { year_id: yearId },
      select: { status: true },
    });
    if (closure && ['running', 'completed'].includes(closure.status)) {
      throw new AppConflictException(
        ErrorCode.ADMIN_ECCLESIASTICAL_YEAR_CLOSED_LOCKED,
      );
    }
  }

  /**
   * A year created after its predecessor already closed is activated at once
   * when it covers today: the closing could not activate it then (contract
   * §4, "the closing happens anyway; activation waits").
   */
  private async activateIfClosingWaits(
    tx: Prisma.TransactionClient,
    year: {
      year_id: number;
      start_date: Date;
      end_date: Date;
      active: boolean;
    },
  ): Promise<boolean> {
    const today = calendarDateIn(ECCLESIASTICAL_YEAR_TIMEZONE);
    if (
      year.active ||
      year.start_date.getTime() > today.getTime() ||
      year.end_date.getTime() < today.getTime()
    ) {
      return false;
    }
    const previousEnd = new Date(year.start_date.getTime() - 86_400_000);
    const previous = await tx.ecclesiastical_years.findFirst({
      where: { end_date: previousEnd },
      select: { year_id: true },
    });
    if (!previous) return false;
    const closure = await tx.year_end_closures.findUnique({
      where: { year_id: previous.year_id },
      select: { status: true, next_year_id: true },
    });
    if (closure?.status !== 'completed' || closure.next_year_id !== null) {
      return false;
    }
    const now = new Date();
    await tx.ecclesiastical_years.updateMany({
      where: { active: true, NOT: { year_id: year.year_id } },
      data: { active: false, modified_at: now },
    });
    await tx.ecclesiastical_years.update({
      where: { year_id: year.year_id },
      data: { active: true, modified_at: now },
    });
    await tx.year_end_closures.update({
      where: { year_id: previous.year_id },
      data: { next_year_id: year.year_id, next_year_activated_at: now },
    });
    return true;
  }

  private async withEcclesiasticalYearOverlapGuard<T>(
    operation: () => Promise<T>,
  ): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (this.isEcclesiasticalYearOverlapError(error)) {
        throw new AppConflictException(
          ErrorCode.ADMIN_ECCLESIASTICAL_YEAR_OVERLAP,
        );
      }
      throw error;
    }
  }

  private isEcclesiasticalYearOverlapError(error: unknown): boolean {
    if (!error || typeof error !== 'object') {
      return false;
    }
    const message =
      'message' in error && typeof error.message === 'string'
        ? error.message
        : '';
    return (
      message.includes('23P01') ||
      message.includes('ecclesiastical_years_no_overlap')
    );
  }

  private validateDateRange(startDate: Date, endDate: Date) {
    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
      throw new AppBadRequestException(
        ErrorCode.ADMIN_ECCLESIASTICAL_YEAR_DATE_INVALID,
      );
    }

    if (startDate >= endDate) {
      throw new AppBadRequestException(
        ErrorCode.ADMIN_ECCLESIASTICAL_YEAR_DATE_INVALID,
      );
    }
  }

  private async ensureRelationshipTypeExists(relationshipTypeId: string) {
    const entity = await this.prisma.relationship_types.findUnique({
      where: { relationship_type_id: relationshipTypeId },
    });

    if (!entity) {
      throw new AppNotFoundException(
        ErrorCode.ADMIN_RELATIONSHIP_TYPE_NOT_FOUND,
        { id: relationshipTypeId },
      );
    }

    return entity;
  }

  private async ensureRelationshipTypeUnique(
    name: string,
    relationshipTypeId?: string,
  ) {
    const existing = await this.prisma.relationship_types.findFirst({
      where: {
        name: { equals: name, mode: 'insensitive' },
        ...(relationshipTypeId
          ? { NOT: { relationship_type_id: relationshipTypeId } }
          : {}),
      },
    });

    if (existing) {
      throw new AppConflictException(
        ErrorCode.ADMIN_RELATIONSHIP_TYPE_NAME_CONFLICT,
      );
    }
  }

  private async ensureAllergyExists(allergyId: number) {
    const entity = await this.prisma.allergies.findUnique({
      where: { allergy_id: allergyId },
    });

    if (!entity) {
      throw new AppNotFoundException(ErrorCode.ADMIN_ALLERGY_NOT_FOUND, {
        id: allergyId,
      });
    }

    return entity;
  }

  private async ensureAllergyUnique(name: string, allergyId?: number) {
    const existing = await this.prisma.allergies.findFirst({
      where: {
        name: { equals: name, mode: 'insensitive' },
        ...(allergyId ? { NOT: { allergy_id: allergyId } } : {}),
      },
    });

    if (existing) {
      throw new AppConflictException(ErrorCode.ADMIN_ALLERGY_NAME_CONFLICT);
    }
  }

  private async ensureDiseaseExists(diseaseId: number) {
    const entity = await this.prisma.diseases.findUnique({
      where: { disease_id: diseaseId },
    });

    if (!entity) {
      throw new AppNotFoundException(ErrorCode.ADMIN_DISEASE_NOT_FOUND, {
        id: diseaseId,
      });
    }

    return entity;
  }

  private async ensureDiseaseUnique(name: string, diseaseId?: number) {
    const existing = await this.prisma.diseases.findFirst({
      where: {
        name: { equals: name, mode: 'insensitive' },
        ...(diseaseId ? { NOT: { disease_id: diseaseId } } : {}),
      },
    });

    if (existing) {
      throw new AppConflictException(ErrorCode.ADMIN_DISEASE_NAME_CONFLICT);
    }
  }

  private async ensureMedicineExists(medicineId: number) {
    const entity = await this.prisma.medicines.findUnique({
      where: { medicine_id: medicineId },
    });

    if (!entity) {
      throw new AppNotFoundException(ErrorCode.ADMIN_MEDICINE_NOT_FOUND, {
        id: medicineId,
      });
    }

    return entity;
  }

  private async ensureMedicineUnique(name: string, medicineId?: number) {
    const existing = await this.prisma.medicines.findFirst({
      where: {
        name: { equals: name, mode: 'insensitive' },
        ...(medicineId ? { NOT: { medicine_id: medicineId } } : {}),
      },
    });

    if (existing) {
      throw new AppConflictException(ErrorCode.ADMIN_MEDICINE_NAME_CONFLICT);
    }
  }

  private async ensureEcclesiasticalYearExists(yearId: number) {
    const entity = await this.prisma.ecclesiastical_years.findUnique({
      where: { year_id: yearId },
    });

    if (!entity) {
      throw new AppNotFoundException(
        ErrorCode.ADMIN_ECCLESIASTICAL_YEAR_NOT_FOUND,
        { id: yearId },
      );
    }

    return entity;
  }

  private async ensureHonorCategoryExists(honorCategoryId: number) {
    const entity = await this.prisma.honors_categories.findUnique({
      where: { honor_category_id: honorCategoryId },
    });

    if (!entity) {
      throw new AppNotFoundException(ErrorCode.ADMIN_HONOR_CATEGORY_NOT_FOUND, {
        id: honorCategoryId,
      });
    }

    return entity;
  }

  private async ensureHonorCategoryUnique(
    name: string,
    honorCategoryId?: number,
  ) {
    const existing = await this.prisma.honors_categories.findFirst({
      where: {
        name: { equals: name, mode: 'insensitive' },
        ...(honorCategoryId
          ? { NOT: { honor_category_id: honorCategoryId } }
          : {}),
      },
    });

    if (existing) {
      throw new AppConflictException(
        ErrorCode.ADMIN_HONOR_CATEGORY_NAME_CONFLICT,
      );
    }
  }
}
