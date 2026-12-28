import { Inject, Injectable, Logger } from '@nestjs/common';
import 'multer';
import {
  AppBadRequestException,
  AppConflictException,
  AppForbiddenException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import {
  assertNoPendingInvestitureAuthorization,
  lockInvestitureAuthorizationEnrollment,
} from '../investiture-requests/investiture-request-lock';
import { PrismaService } from '../prisma/prisma.service';
import {
  assertClassProgressMutable,
  assertEnrollmentNotTerminalInTransaction,
} from './class-progress-mutable';
import { Prisma, evidence_validation_enum } from '@prisma/client';
import { TranslationService } from '../common/services/translation.service';
import { AchievementsService } from '../achievements/achievements.service';
import {
  PaginationDto,
  PaginatedResult,
  createPaginatedResult,
} from '../common/dto/pagination.dto';
import {
  FILE_STORAGE_SERVICE,
  StorageBucketAlias,
} from '../common/services/file-storage.service';
import type { FileStorageService } from '../common/services/file-storage.service';
import {
  buildEvidenceDisplayNameForFile,
  resolveEvidenceFileExtension,
} from '../common/utils/evidence-file-names';
import { ClassProgressAccessService } from './class-progress-access.service';
import { ClassEnrollmentPolicyService } from './class-enrollment-policy.service';
import {
  ClassRequirementEligibilityService,
  type ClassRequirementEligibilityResult,
} from './class-requirement-eligibility.service';
import pLimit from 'p-limit';
import { GuardianNotificationsService } from '../guardianships/guardian-notifications.service';
import {
  CatalogCacheService,
  CATALOG_CACHE_KEYS,
  CLASSES_CACHE_NAMESPACE,
  HONORS_CACHE_NAMESPACE,
} from '../catalogs/catalog-cache.service';
import { businessToday } from '../common/clock/business-today';

// Concurrency cap for the evidence URL presign fan-out in getUserProgress.
// Worst case: 10 sections × 20 evidence files = 200 concurrent HMAC presigns
// against the private CLASS_EVIDENCE bucket. Cap matches the pattern established
// in camporees.service.ts (PROFILE_URL_LIMITER = pLimit(20)).
/** Product decision: max evidence files per class requirement (section). */
export const CLASS_REQUIREMENT_MAX_FILES = 10;
export const EVIDENCE_URL_LIMITER = pLimit(20);
const GUIDE_MAJOR_ASSET_CODE = 'GM-01';

const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
]);

@Injectable()
export class ClassesService {
  private readonly logger = new Logger(ClassesService.name);
  private siblingTypeIdsCache: Promise<number[]> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(FILE_STORAGE_SERVICE)
    private readonly fileStorage: FileStorageService,
    private readonly achievementsService: AchievementsService,
    private readonly translationService: TranslationService,
    private readonly classProgressAccess: ClassProgressAccessService,
    private readonly requirementEligibility: ClassRequirementEligibilityService,
    private readonly classEnrollmentPolicy: ClassEnrollmentPolicyService,
    private readonly guardianNotifications: GuardianNotificationsService,
    private readonly catalogCache: CatalogCacheService,
  ) {}

  private async lockPendingInvestitureProgress(
    store: Prisma.TransactionClient,
    enrollmentId: number,
  ): Promise<void> {
    await lockInvestitureAuthorizationEnrollment(store, enrollmentId);
    await assertNoPendingInvestitureAuthorization(store, enrollmentId);
  }

  private assertProgressMutable(enrollment: {
    investitureStatus: string;
    lockedForValidation: boolean;
  }) {
    assertClassProgressMutable(enrollment);
  }

  private async assertOperationalProgressWrite(
    enrollmentYearId: number,
  ): Promise<void> {
    await this.classEnrollmentPolicy.assertOperationalYearWrite(
      enrollmentYearId,
    );
  }

  private getSiblingClubTypeIds(): Promise<number[]> {
    if (!this.siblingTypeIdsCache) {
      this.siblingTypeIdsCache = this.prisma.club_types
        .findMany({
          where: {
            OR: [
              { name: { contains: 'venturer', mode: 'insensitive' } },
              { name: { contains: 'conquistador', mode: 'insensitive' } },
            ],
          },
          select: { club_type_id: true },
        })
        .then((rows) => rows.map((ct) => ct.club_type_id));
    }
    return this.siblingTypeIdsCache;
  }

  private async readCertificateProgressArchive(enrollmentId: number) {
    const rows = await this.prisma.class_section_progress.findMany({
      where: { enrollment_id: enrollmentId, active: true },
      select: {
        section_id: true,
        score: true,
        status: true,
      },
    });
    const sections =
      rows.length === 0
        ? []
        : await this.prisma.class_sections.findMany({
            where: {
              section_id: { in: rows.map((row) => row.section_id) },
            },
            select: {
              section_id: true,
              name: true,
              class_modules: { select: { name: true } },
            },
          });
    const sectionById = new Map(
      sections.map((section) => [section.section_id, section]),
    );
    return {
      enrollment_id: enrollmentId,
      record_kind: 'HISTORICAL_CERTIFICATE' as const,
      course_open: false,
      overall_progress: null,
      progress_archive: rows.map((row) => {
        const section = sectionById.get(row.section_id);
        return {
          section_name: section?.name ?? null,
          module_name: section?.class_modules.name ?? null,
          score: row.score,
          status: row.status,
        };
      }),
    };
  }

  private assertOperationalProgressEnrollment(recordKind: string) {
    if (recordKind === 'HISTORICAL_CERTIFICATE') {
      throw new AppConflictException(ErrorCode.CLASS_PROGRESS_LOCKED);
    }
  }

  private async resolveProgressEnrollment(params: {
    userId: string;
    classId: number;
    enrollmentId?: number;
  }): Promise<{
    enrollmentId: number;
    ecclesiasticalYearId: number;
    investitureStatus: string;
    lockedForValidation: boolean;
    recordKind: string;
  }> {
    if (params.enrollmentId !== undefined) {
      const enrollment = await this.prisma.enrollments.findUnique({
        where: {
          enrollment_id: params.enrollmentId,
        },
        select: {
          enrollment_id: true,
          user_id: true,
          class_id: true,
          ecclesiastical_year_id: true,
          investiture_status: true,
          locked_for_validation: true,
          record_kind: true,
        },
      });

      if (
        !enrollment ||
        enrollment.user_id !== params.userId ||
        enrollment.class_id !== params.classId
      ) {
        throw new AppNotFoundException(ErrorCode.CLASS_ENROLLMENT_NOT_FOUND);
      }

      return {
        enrollmentId: enrollment.enrollment_id,
        ecclesiasticalYearId: enrollment.ecclesiastical_year_id,
        investitureStatus: enrollment.investiture_status,
        lockedForValidation: enrollment.locked_for_validation,
        recordKind: enrollment.record_kind,
      };
    }

    const today = businessToday();
    const activeYear = await this.prisma.ecclesiastical_years.findFirst({
      where: {
        start_date: { lte: today },
        end_date: { gte: today },
      },
      select: {
        year_id: true,
      },
    });

    if (!activeYear) {
      throw new AppNotFoundException(ErrorCode.CLASS_ACTIVE_YEAR_NOT_FOUND);
    }

    const enrollments = await this.prisma.enrollments.findMany({
      where: {
        user_id: params.userId,
        class_id: params.classId,
        ecclesiastical_year_id: activeYear.year_id,
        active: true,
        record_kind: 'OPERATIONAL',
      },
      select: {
        enrollment_id: true,
        ecclesiastical_year_id: true,
        investiture_status: true,
        locked_for_validation: true,
        record_kind: true,
      },
    });

    if (enrollments.length === 0) {
      throw new AppNotFoundException(ErrorCode.CLASS_ACTIVE_YEAR_NOT_FOUND);
    }

    if (enrollments.length > 1) {
      throw new AppConflictException(ErrorCode.CLASS_ENROLLMENT_AMBIGUOUS);
    }

    return {
      enrollmentId: enrollments[0].enrollment_id,
      ecclesiasticalYearId: enrollments[0].ecclesiastical_year_id,
      investitureStatus: enrollments[0].investiture_status,
      lockedForValidation: enrollments[0].locked_for_validation,
      recordKind: enrollments[0].record_kind ?? 'OPERATIONAL',
    };
  }

  private async findCurrentEcclesiasticalYear(): Promise<{
    year_id: number;
    start_date: Date;
  }> {
    const today = businessToday();
    const yearByCurrentDate = await this.prisma.ecclesiastical_years.findFirst({
      where: {
        start_date: { lte: today },
        end_date: { gte: today },
      },
      select: {
        year_id: true,
        start_date: true,
      },
      orderBy: { start_date: 'desc' },
    });

    const activeYear =
      yearByCurrentDate ??
      (await this.prisma.ecclesiastical_years.findFirst({
        where: { active: true },
        select: {
          year_id: true,
          start_date: true,
        },
        orderBy: { start_date: 'desc' },
      }));

    if (!activeYear) {
      throw new AppNotFoundException(ErrorCode.CLASS_ACTIVE_YEAR_NOT_FOUND);
    }

    return activeYear;
  }

  private buildAvailabilityWhere(
    targetYearStartDate: Date,
  ): Prisma.classesWhereInput {
    return {
      AND: [
        {
          OR: [
            { available_from_year_id: null },
            {
              available_from_year: {
                start_date: { lte: targetYearStartDate },
              },
            },
          ],
        },
        {
          OR: [
            { available_until_year_id: null },
            {
              available_until_year: {
                start_date: { gte: targetYearStartDate },
              },
            },
          ],
        },
      ],
    };
  }

  private isClassAvailableForYear(params: {
    targetYearStartDate: Date;
    available_from_year?: { start_date: Date } | null;
    available_until_year?: { start_date: Date } | null;
  }): boolean {
    const { targetYearStartDate, available_from_year, available_until_year } =
      params;

    const startsAfterFrom =
      !available_from_year ||
      available_from_year.start_date <= targetYearStartDate;
    const startsBeforeUntil =
      !available_until_year ||
      available_until_year.start_date >= targetYearStartDate;

    return startsAfterFrom && startsBeforeUntil;
  }

  // ========================================
  // CLASSES
  // ========================================

  async findAll(
    clubTypeId?: number,
    pagination?: PaginationDto,
  ): Promise<PaginatedResult<any>> {
    const locale = this.translationService.getCurrentLocale();
    const epoch = await this.catalogCache.getEpoch(CLASSES_CACHE_NAMESPACE);
    const key = CATALOG_CACHE_KEYS.CLASSES_LIST({
      epoch,
      locale,
      day: businessToday().toISOString().slice(0, 10),
      clubTypeId,
      skip: pagination?.skip ?? 0,
      take: pagination?.take ?? 50,
    });
    return this.catalogCache.getOrSet(key, () =>
      this.loadClassesPage(locale, clubTypeId, pagination),
    );
  }

  private async loadClassesPage(
    locale: string,
    clubTypeId?: number,
    pagination?: PaginationDto,
  ): Promise<PaginatedResult<any>> {
    const activeYear = await this.findCurrentEcclesiasticalYear();
    const where: Prisma.classesWhereInput = {
      active: true,
      ...(clubTypeId && { club_type_id: clubTypeId }),
      ...this.buildAvailabilityWhere(activeYear.start_date),
    };

    const [data, total] = await Promise.all([
      this.prisma.classes.findMany({
        where,
        include: {
          club_types: { select: { name: true } },
          _count: { select: { class_modules: true } },
          translations: {
            where: { locale },
            select: { locale: true, name: true, description: true },
          },
        },
        orderBy: [{ club_type_id: 'asc' }, { display_order: 'asc' }],
        skip: pagination?.skip ?? 0,
        take: pagination?.take ?? 50,
      }),
      this.prisma.classes.count({ where }),
    ]);

    const translated = this.translationService.translateMany(
      data,
      locale,
      ['name', 'description'],
      'translations',
    );

    return createPaginatedResult(
      translated,
      total,
      pagination ?? new PaginationDto(),
    );
  }

  async findOne(classId: number) {
    const locale = this.translationService.getCurrentLocale();
    const [epoch, honorsEpoch] = await Promise.all([
      this.catalogCache.getEpoch(CLASSES_CACHE_NAMESPACE),
      this.catalogCache.getEpoch(HONORS_CACHE_NAMESPACE),
    ]);
    return this.catalogCache.getOrSet(
      CATALOG_CACHE_KEYS.CLASS_DETAIL({ epoch, honorsEpoch, locale, classId }),
      () => this.loadClassDetail(classId, locale),
    );
  }

  private async loadClassDetail(classId: number, locale: string) {
    const classData = await this.prisma.classes.findUnique({
      where: { class_id: classId },
      include: {
        club_types: { select: { name: true } },
        translations: {
          where: { locale },
          select: { locale: true, name: true, description: true },
        },
        prerequisites: {
          where: { active: true },
          include: {
            prerequisite: {
              select: { class_id: true, name: true },
            },
          },
          orderBy: { class_prerequisite_id: 'asc' },
        },
        class_modules: {
          where: { active: true },
          include: {
            translations: {
              where: { locale },
              select: { locale: true, name: true, description: true },
            },
            class_sections: {
              where: { active: true },
              include: {
                translations: {
                  where: { locale },
                  select: { locale: true, name: true, description: true },
                },
              },
              orderBy: [{ display_order: 'asc' }, { section_id: 'asc' }],
            },
            class_honors: {
              where: { active: true, honor: { active: true } },
              include: {
                honor: {
                  select: {
                    honor_id: true,
                    name: true,
                    honor_image: true,
                    material_url: true,
                    honors_category_id: true,
                    skill_level: true,
                  },
                },
              },
              orderBy: [{ relation_type: 'asc' }, { honor: { name: 'asc' } }],
            },
          },
          orderBy: { module_id: 'asc' },
        },
      },
    });

    if (!classData) {
      throw new AppNotFoundException(ErrorCode.CLASS_NOT_FOUND);
    }

    // Translate the top-level class
    const translatedClass = this.translationService.translateMany(
      [classData],
      locale,
      ['name', 'description'],
      'translations',
    )[0];

    // Translate nested modules and sections
    if (translatedClass.class_modules) {
      // translateMany strips the `translations` key — cast to keep the
      // surrounding structure assignable to the Prisma-inferred type.
      (translatedClass as any).class_modules =
        this.translationService.translateMany(
          translatedClass.class_modules,
          locale,
          ['name', 'description'],
          'translations',
        );
      for (const mod of (translatedClass as any).class_modules) {
        if (mod.class_sections) {
          mod.class_sections = this.translationService.translateMany(
            mod.class_sections as Record<string, unknown>[],
            locale,
            ['name', 'description'],
            'translations',
          );
        }
        const rawHonors = Array.isArray(mod.class_honors)
          ? mod.class_honors
          : [];
        mod.honors = rawHonors.map(
          (relation: {
            class_honor_id: number;
            relation_type: string;
            module_id: number | null;
            honor: unknown;
          }) => ({
            class_honor_id: relation.class_honor_id,
            relation_type: relation.relation_type,
            module_id: relation.module_id ?? null,
            module_name: mod.name ?? null,
            honor: relation.honor,
          }),
        );
        delete mod.class_honors;
      }
    }

    const prerequisites =
      (
        (translatedClass as any).prerequisites as
          | Array<{ prerequisite: { class_id: number; name: string } }>
          | undefined
      )?.map((row) => ({
        class_id: row.prerequisite.class_id,
        name: row.prerequisite.name,
      })) ?? [];

    const { prerequisites: _rawPrerequisites, ...rest } =
      translatedClass as typeof translatedClass & {
        prerequisites?: unknown;
      };

    return {
      ...rest,
      prerequisites,
    };
  }

  async getModules(classId: number) {
    const classData = await this.findOne(classId);
    return classData.class_modules;
  }

  async getClassHonors(classId: number, userId?: string) {
    const classExists = await this.prisma.classes.findFirst({
      where: { class_id: classId, active: true },
      select: { class_id: true },
    });
    if (!classExists) {
      throw new AppNotFoundException(ErrorCode.CLASS_NOT_FOUND);
    }

    const relations = await this.prisma.class_honors.findMany({
      where: { class_id: classId, active: true, honor: { active: true } },
      include: {
        honor: {
          select: {
            honor_id: true,
            name: true,
            honor_image: true,
            material_url: true,
            honors_category_id: true,
            skill_level: true,
          },
        },
        module: {
          select: { module_id: true, name: true },
        },
      },
      orderBy: [{ relation_type: 'asc' }, { honor: { name: 'asc' } }],
    });

    let userHonorsByHonorId = new Map<number, string>();
    if (userId && relations.length > 0) {
      const userHonors = await this.prisma.users_honors.findMany({
        where: {
          user_id: userId,
          honor_id: { in: relations.map((r) => r.honor_id) },
        },
        select: { honor_id: true, validation_status: true },
      });
      userHonorsByHonorId = new Map(
        userHonors.map((uh) => [uh.honor_id, uh.validation_status]),
      );
    }

    return relations.map((relation) => ({
      class_honor_id: relation.class_honor_id,
      relation_type: relation.relation_type,
      module_id: relation.module_id ?? null,
      module_name: relation.module?.name ?? null,
      honor: relation.honor,
      user_status: userHonorsByHonorId.get(relation.honor_id) ?? null,
    }));
  }

  // ========================================
  // ENROLLMENTS
  // ========================================

  async enrollUser(
    userId: string,
    classId: number,
    ecclesiasticalYearId: number,
  ) {
    const enrollment = await this.prisma.$transaction(async (tx) => {
      // 1. Get target class with its club type name so we can classify the pool
      //    without relying on hardcoded exact-match strings that break under
      //    encoding/collation differences in the DB.
      const targetClass = await tx.classes.findUnique({
        where: { class_id: classId },
        include: {
          club_types: { select: { name: true } },
          available_from_year: { select: { start_date: true } },
          available_until_year: { select: { start_date: true } },
        },
      });
      if (!targetClass) {
        throw new AppNotFoundException(ErrorCode.CLASS_NOT_FOUND);
      }
      if (targetClass.active === false) {
        throw new AppNotFoundException(ErrorCode.CLASS_NOT_FOUND);
      }

      const targetYear = await tx.ecclesiastical_years.findUnique({
        where: { year_id: ecclesiasticalYearId },
        select: { start_date: true, end_date: true },
      });
      if (!targetYear) {
        throw new AppNotFoundException(ErrorCode.CLASS_ACTIVE_YEAR_NOT_FOUND);
      }

      if (
        !this.isClassAvailableForYear({
          targetYearStartDate: targetYear.start_date,
          available_from_year: targetClass.available_from_year,
          available_until_year: targetClass.available_until_year,
        })
      ) {
        throw new AppBadRequestException(
          ErrorCode.CLASS_NOT_AVAILABLE_FOR_YEAR,
        );
      }

      const clubTypeName = targetClass.club_types?.name?.toLowerCase() ?? '';

      // Classify the pool using case-insensitive partial matching.
      // "guía" / "guia" covers both accented and unaccented variants.
      const isGm =
        clubTypeName.includes('guia') || clubTypeName.includes('guía');
      const isAventuConquis =
        clubTypeName.includes('aventurer') ||
        clubTypeName.includes('conquistador');

      // 2. Check GM investiture pre-condition
      if (targetClass.requires_invested_gm) {
        const hasInvestiture = await tx.enrollments.findFirst({
          where: {
            user_id: userId,
            investiture_status: 'INVESTIDO',
            classes: {
              club_types: {
                name: { contains: 'uía', mode: 'insensitive' },
              },
            },
          },
        });
        if (!hasInvestiture) {
          throw new AppForbiddenException(
            ErrorCode.CLASS_GM_INVESTITURE_REQUIRED,
          );
        }
      }

      // 2b. Explicit class prerequisites: every active prerequisite must be
      // INVESTIDO for this user, regardless of year.
      const prerequisites = await tx.class_prerequisites.findMany({
        where: { class_id: classId, active: true },
        include: {
          prerequisite: { select: { class_id: true, name: true } },
        },
      });

      if (prerequisites.length > 0) {
        const investedClassIds = new Set(
          (
            await tx.enrollments.findMany({
              where: {
                user_id: userId,
                investiture_status: 'INVESTIDO',
                class_id: {
                  in: prerequisites.map((p) => p.prerequisite_class_id),
                },
              },
              select: { class_id: true },
            })
          ).map((enrollment) => enrollment.class_id),
        );

        const missing = prerequisites.filter(
          (p) => !investedClassIds.has(p.prerequisite_class_id),
        );

        if (missing.length > 0) {
          throw new AppForbiddenException(ErrorCode.CLASS_PREREQUISITE_NOT_MET);
        }
      }

      // 3. Display-order progression restriction
      // maxAllowedOrder = highest display_order enrollment (any investiture status,
      // cross_type_enrollment=false) in the same club type.
      // Advances by +1 only when the target year's start_date is strictly later
      // than the last enrollment's year start_date. Same year: no advancement.
      // No prior enrollment → allow (first-ever, set during post-registration).
      await this.validateDisplayOrderProgression(tx, {
        userId,
        targetClass,
        ecclesiasticalYearId,
        targetYearStartDate: targetYear.start_date,
      });

      // 4. Enrollment limit by club type, plus invested-GM cross-type privilege.
      const { club_type_id } = targetClass;
      let isCrossTypeEnrollment = false;

      if (isAventuConquis) {
        const [investedGuiaMayor, investedInTargetClass] = await Promise.all([
          tx.enrollments.findFirst({
            where: {
              user_id: userId,
              investiture_status: 'INVESTIDO',
              classes: { asset_code: GUIDE_MAJOR_ASSET_CODE },
            },
            select: { enrollment_id: true },
          }),
          tx.enrollments.findFirst({
            where: {
              user_id: userId,
              class_id: classId,
              investiture_status: 'INVESTIDO',
            },
            select: { enrollment_id: true },
          }),
        ]);

        if (investedGuiaMayor && investedInTargetClass) {
          throw new AppConflictException(ErrorCode.CLASS_ALREADY_INVESTED);
        }

        const siblingIds = await this.getSiblingClubTypeIds();

        const activeCount = await tx.enrollments.count({
          where: {
            user_id: userId,
            ecclesiastical_year_id: ecclesiasticalYearId,
            active: true,
            record_kind: 'OPERATIONAL',
            classes: {
              club_type_id: { in: siblingIds },
            },
          },
        });
        if (activeCount >= 1) {
          throw new AppConflictException(
            ErrorCode.CLASS_MAX_AVENTU_CONQUIS_ACTIVE,
          );
        }

        if (investedGuiaMayor) {
          isCrossTypeEnrollment = true;
        } else {
          const anyActiveThisYear = await tx.enrollments.count({
            where: {
              user_id: userId,
              ecclesiastical_year_id: ecclesiasticalYearId,
              active: true,
              record_kind: 'OPERATIONAL',
            },
          });
          if (anyActiveThisYear >= 1) {
            throw new AppForbiddenException(
              ErrorCode.CLASS_CROSS_TYPE_GM_REQUIRED,
            );
          }
        }
      } else if (isGm) {
        const activeCount = await tx.enrollments.count({
          where: {
            user_id: userId,
            ecclesiastical_year_id: ecclesiasticalYearId,
            active: true,
            record_kind: 'OPERATIONAL',
            classes: { club_type_id },
          },
        });
        // Regular GM enrollments occupy the non-cross-type slot. A second GM
        // class in the same year is still rejected as CLASS_MAX_GM_ACTIVE.
        if (activeCount >= 1) {
          throw new AppConflictException(ErrorCode.CLASS_MAX_GM_ACTIVE);
        }
      }

      if (targetClass.asset_code === GUIDE_MAJOR_ASSET_CODE) {
        const priorGuideMajor = await tx.enrollments.findFirst({
          where: {
            user_id: userId,
            class_id: classId,
          },
          select: { enrollment_id: true },
        });
        if (priorGuideMajor) {
          throw new AppConflictException(ErrorCode.CLASS_ALREADY_ENROLLED);
        }
      }

      // 5. Duplicate check + create/reactivate
      const existing = await tx.enrollments.findUnique({
        where: {
          user_id_class_id_ecclesiastical_year_id: {
            user_id: userId,
            class_id: classId,
            ecclesiastical_year_id: ecclesiasticalYearId,
          },
        },
      });

      if (existing) {
        if (
          existing.active ||
          existing.record_kind === 'HISTORICAL_CERTIFICATE'
        ) {
          throw new AppConflictException(ErrorCode.CLASS_ALREADY_ENROLLED);
        }

        return tx.enrollments.update({
          where: { enrollment_id: existing.enrollment_id },
          data: {
            active: true,
            cross_type_enrollment: isCrossTypeEnrollment,
          },
          include: {
            classes: { select: { name: true, club_type_id: true } },
            ecclesiastical_year: {
              select: { start_date: true, end_date: true },
            },
          },
        });
      }

      return tx.enrollments.create({
        data: {
          user_id: userId,
          class_id: classId,
          ecclesiastical_year_id: ecclesiasticalYearId,
          enrollment_date: new Date(),
          cross_type_enrollment: isCrossTypeEnrollment,
        },
        include: {
          classes: { select: { name: true, club_type_id: true } },
          ecclesiastical_year: { select: { start_date: true, end_date: true } },
        },
      });
    });

    try {
      await this.achievementsService.emitEvent({
        userId,
        eventType: 'class.started',
        payload: {
          class_id: classId,
          class_name: enrollment.classes?.name ?? null,
          club_type_id: enrollment.classes?.club_type_id ?? null,
        },
      });
    } catch (error) {
      this.logger.warn(
        `Failed to emit achievement event: ${(error as Error).message}`,
      );
    }

    return enrollment;
  }

  async getUserEnrollments(userId: string, ecclesiasticalYearId?: number) {
    const enrollments = await this.prisma.enrollments.findMany({
      where: {
        user_id: userId,
        ...(ecclesiasticalYearId && {
          ecclesiastical_year_id: ecclesiasticalYearId,
        }),
      },
      select: {
        enrollment_id: true,
        user_id: true,
        class_id: true,
        ecclesiastical_year_id: true,
        enrollment_date: true,
        investiture_status: true,
        submitted_for_validation: true,
        submitted_at: true,
        validated_by: true,
        validated_at: true,
        locked_for_validation: true,
        cross_type_enrollment: true,
        record_kind: true,
        investiture_date: true,
        // Inactive rows were superseded by a class re-selection; clients use
        // this flag to never treat them as the current class.
        active: true,
        created_at: true,
        modified_at: true,
        classes: {
          select: {
            class_id: true,
            name: true,
            description: true,
            asset_code: true,
            advanced_enabled: true,
            // Eligibility input only; stripped from the response below.
            club_type_id: true,
            club_types: { select: { name: true } },
          },
        },
        ecclesiastical_year: { select: { start_date: true, end_date: true } },
      },
      orderBy: { enrollment_date: 'desc' },
    });

    if (enrollments.length === 0) {
      return [];
    }

    const operationalEnrollments = enrollments.filter(
      (enrollment) => enrollment.record_kind !== 'HISTORICAL_CERTIFICATE',
    );
    const historicalIds = enrollments
      .filter(
        (enrollment) => enrollment.record_kind === 'HISTORICAL_CERTIFICATE',
      )
      .map((enrollment) => enrollment.enrollment_id);
    const [eligibilityEntries, proofs, archivedSections] = await Promise.all([
      // The rows above already carry the eligibility input, so each one is
      // computed from its record instead of being re-read by id first.
      Promise.all(
        operationalEnrollments.map(
          async (
            enrollment,
          ): Promise<[number, ClassRequirementEligibilityResult | null]> => [
            enrollment.enrollment_id,
            await this.requirementEligibility.calculateForEnrollmentRecord({
              enrollment_id: enrollment.enrollment_id,
              user_id: enrollment.user_id,
              class_id: enrollment.class_id,
              ecclesiastical_year_id: enrollment.ecclesiastical_year_id,
              cross_type_enrollment: enrollment.cross_type_enrollment,
              classes: {
                class_id: enrollment.classes.class_id,
                club_type_id: enrollment.classes.club_type_id,
                advanced_enabled: enrollment.classes.advanced_enabled,
              },
              ecclesiastical_year: {
                year_id: enrollment.ecclesiastical_year_id,
                start_date: enrollment.ecclesiastical_year.start_date,
              },
            }),
          ],
        ),
      ),
      this.prisma.certificate_bulk_import_items.findMany({
        where: {
          active: true,
          status: 'APPROVED',
          applied_entity_type: 'ENROLLMENT',
          applied_entity_id: {
            in: enrollments.map((row) => row.enrollment_id),
          },
        },
        select: {
          applied_entity_id: true,
          batch_id: true,
          batch: {
            select: {
              files: {
                where: { active: true, upload_status: 'CONFIRMED' },
                select: { file_id: true },
                take: 1,
              },
            },
          },
        },
      }),
      historicalIds.length === 0
        ? Promise.resolve([])
        : this.prisma.class_section_progress.findMany({
            where: { enrollment_id: { in: historicalIds }, active: true },
            select: {
              enrollment_id: true,
              section_id: true,
              score: true,
              status: true,
            },
          }),
    ]);

    const eligibilityByEnrollment = new Map<
      number,
      ClassRequirementEligibilityResult
    >(
      eligibilityEntries.filter(
        (entry): entry is [number, ClassRequirementEligibilityResult] =>
          entry[1] !== null,
      ),
    );

    const sectionIds = [
      ...new Set(
        archivedSections
          .map((row) => row.section_id)
          .filter((sectionId): sectionId is number => sectionId != null),
      ),
    ];
    const sectionCatalog =
      sectionIds.length === 0
        ? []
        : await this.prisma.class_sections.findMany({
            where: { section_id: { in: sectionIds } },
            select: {
              section_id: true,
              name: true,
              class_modules: { select: { name: true } },
            },
          });
    const sectionById = new Map(
      sectionCatalog.map((section) => [section.section_id, section]),
    );
    const proofByEnrollment = new Map(
      proofs
        .filter((proof) => proof.applied_entity_id != null)
        .map((proof) => [
          proof.applied_entity_id as number,
          {
            batch_id: proof.batch_id,
            file_id: proof.batch.files[0]?.file_id ?? null,
          },
        ]),
    );

    return enrollments.map((enrollment) => {
      const historical = enrollment.record_kind === 'HISTORICAL_CERTIFICATE';
      const eligibility = eligibilityByEnrollment.get(enrollment.enrollment_id);
      const archive = archivedSections
        .filter((row) => row.enrollment_id === enrollment.enrollment_id)
        .map((row) => {
          const section = sectionById.get(row.section_id);
          return {
            section_name: section?.name ?? null,
            module_name: section?.class_modules.name ?? null,
            score: row.score,
            status: row.status,
          };
        });

      const { club_type_id: _clubTypeId, ...classFields } = enrollment.classes;

      return {
        ...enrollment,
        classes: classFields,
        course_open: !historical,
        certificate_proof:
          proofByEnrollment.get(enrollment.enrollment_id) ?? null,
        progress_archive: historical ? archive : null,
        overall_progress: historical
          ? null
          : (eligibility?.overall_progress ?? 0),
        basic_progress: historical ? null : eligibility?.basic_progress,
        advanced_progress: historical ? null : eligibility?.advanced_progress,
        extra_progress: historical ? null : eligibility?.extra_progress,
        investiture_eligibility: historical
          ? null
          : eligibility?.investiture_eligibility,
        advanced_eligibility: historical
          ? null
          : eligibility?.advanced_eligibility,
      };
    });
  }

  // ========================================
  // PROGRESS
  // ========================================

  async getUserProgress(
    targetUserId: string,
    classId: number,
    enrollmentId?: number,
    actorUserId = targetUserId,
  ) {
    const resolvedEnrollment = await this.resolveProgressEnrollment({
      userId: targetUserId,
      classId,
      enrollmentId,
    });
    // Access first: the historical archive is someone's progress too.
    await this.classProgressAccess.assertCanAccessProgress({
      actorUserId,
      targetUserId,
      classId,
      ecclesiasticalYearId: resolvedEnrollment.ecclesiasticalYearId,
    });
    if (resolvedEnrollment.recordKind === 'HISTORICAL_CERTIFICATE') {
      return this.readCertificateProgressArchive(
        resolvedEnrollment.enrollmentId,
      );
    }

    // Get all sections for this class
    const classData = await this.findOne(classId);

    // Get user's section progress including evidence files
    const sectionProgress = await this.prisma.class_section_progress.findMany({
      where: {
        enrollment_id: resolvedEnrollment.enrollmentId,
        active: true,
      },
      include: {
        submitted_by: {
          select: {
            name: true,
            paternal_last_name: true,
            maternal_last_name: true,
          },
        },
        validated_by_user: {
          select: {
            name: true,
            paternal_last_name: true,
            maternal_last_name: true,
          },
        },
        evidence_files: {
          where: { active: true },
          select: {
            evidence_file_id: true,
            file_url: true,
            file_name: true,
            file_type: true,
            uploaded_at: true,
            uploaded_by: {
              select: {
                name: true,
                paternal_last_name: true,
                maternal_last_name: true,
              },
            },
          },
          orderBy: { uploaded_at: 'asc' },
        },
      },
    });

    // Pre-sign all evidence file URLs with a concurrency cap.
    // Without the cap, a worst-case request (10 sections × 20 files) would fire
    // 200 simultaneous HMAC presigns against the private CLASS_EVIDENCE bucket,
    // blocking the event loop for 1-4 seconds. Cap is 20, matching the pattern
    // used by PROFILE_URL_LIMITER in camporees.service.ts.
    const allEvidenceFiles = sectionProgress.flatMap((sp) => sp.evidence_files);
    const signedUrlMap = new Map<number, string>();
    await Promise.all(
      allEvidenceFiles.map((ef) =>
        EVIDENCE_URL_LIMITER(async () => {
          try {
            const signedUrl = await this.fileStorage.getSignedDownloadUrl(
              StorageBucketAlias.CLASS_EVIDENCE,
              ef.file_url,
            );
            signedUrlMap.set(ef.evidence_file_id, signedUrl);
          } catch (err) {
            this.logger.warn(
              `Failed to presign evidence URL for file ${ef.evidence_file_id} (class ${classId}, user ${targetUserId}): ${(err as Error).message}`,
            );
            signedUrlMap.set(ef.evidence_file_id, ef.file_url);
          }
        }),
      ),
    );

    const eligibility =
      await this.requirementEligibility.calculateForEnrollment(
        resolvedEnrollment.enrollmentId,
      );
    const applicableSectionIds = new Set(
      eligibility?.applicable_section_ids ??
        classData.class_modules.flatMap((module) =>
          module.class_sections.map((section) => section.section_id),
        ),
    );

    const isCompletedProgress = (
      progress: (typeof sectionProgress)[number] | undefined,
    ) =>
      // Only a reviewer's validation completes a requirement; the
      // self-reported score does not (decision 2026-11-02).
      progress?.status === evidence_validation_enum.VALIDATED;

    const modulesProgress = classData.class_modules
      .map((module) => {
        const applicableSections = module.class_sections.filter((section) =>
          applicableSectionIds.has(section.section_id),
        );
        const sectionsInModule = applicableSections.length;

        const completedInModule = applicableSections.filter((section) => {
          const progress = sectionProgress.find(
            (sp) => sp.section_id === section.section_id,
          );
          return isCompletedProgress(progress);
        }).length;

        return {
          module_id: module.module_id,
          id: module.module_id,
          class_id: classId,
          module_name: module.name,
          name: module.name,
          description: module.description ?? null,
          total_sections: sectionsInModule,
          completed_sections: completedInModule,
          progress_percentage:
            sectionsInModule > 0
              ? Math.round((completedInModule / sectionsInModule) * 100)
              : 0,
          sections: applicableSections.map((section) => {
            const progress = sectionProgress.find(
              (sp) => sp.section_id === section.section_id,
            );
            const evidenceFiles = (progress?.evidence_files ?? []).map(
              (ef) => ({
                id: String(ef.evidence_file_id),
                file_id: ef.evidence_file_id,
                file_name: ef.file_name,
                file_type: ef.file_type,
                file_url: signedUrlMap.get(ef.evidence_file_id) ?? ef.file_url,
                uploaded_at: ef.uploaded_at.toISOString(),
                uploaded_by_name: this.formatUserName(ef.uploaded_by ?? null),
              }),
            );
            return {
              section_id: section.section_id,
              id: section.section_id,
              section_name: section.name,
              name: section.name,
              description: section.description ?? null,
              module_id: module.module_id,
              requirement_track: section.requirement_track,
              required_for_investiture: section.required_for_investiture,
              display_order: section.display_order,
              completed: isCompletedProgress(progress),
              score: progress?.score || 0,
              evidences: progress?.evidences || null,
              evidence_files: evidenceFiles,
              max_files: CLASS_REQUIREMENT_MAX_FILES,
              status: progress?.status ?? evidence_validation_enum.PENDING,
              submitted_by_name: this.formatUserName(
                progress?.submitted_by ?? null,
              ),
              submitted_at: progress?.submitted_at?.toISOString() || null,
              validated_by_name: this.formatUserName(
                progress?.validated_by_user ?? null,
              ),
              validated_at: progress?.validated_at?.toISOString() || null,
              rejection_reason: progress?.rejection_reason || null,
            };
          }),
        };
      })
      .filter((module) => module.total_sections > 0);

    const totalSections =
      eligibility?.investiture_progress.total ??
      modulesProgress.reduce((sum, module) => sum + module.total_sections, 0);
    const completedSections =
      eligibility?.investiture_progress.completed ??
      modulesProgress.reduce(
        (sum, module) => sum + module.completed_sections,
        0,
      );
    const fallbackOverallProgress =
      totalSections > 0
        ? Math.round((completedSections / totalSections) * 100)
        : 0;

    return {
      enrollment_id: resolvedEnrollment.enrollmentId,
      ecclesiastical_year_id: resolvedEnrollment.ecclesiasticalYearId,
      investiture_status: resolvedEnrollment.investitureStatus,
      class_id: classId,
      id: classId,
      class_name: classData.name,
      name: classData.name,
      description: classData.description ?? null,
      club_type_id: classData.club_type_id,
      advanced_enabled: classData.advanced_enabled,
      available_from_year_id: classData.available_from_year_id,
      available_until_year_id: classData.available_until_year_id,
      min_duration_years: classData.min_duration_years,
      max_duration_years: classData.max_duration_years,
      total_sections: totalSections,
      completed_sections: completedSections,
      overall_progress:
        eligibility?.overall_progress ?? fallbackOverallProgress,
      percentage: eligibility?.overall_progress ?? fallbackOverallProgress,
      basic_progress: eligibility?.basic_progress,
      advanced_progress: eligibility?.advanced_progress,
      extra_progress: eligibility?.extra_progress,
      investiture_eligibility: eligibility?.investiture_eligibility,
      advanced_eligibility: eligibility?.advanced_eligibility,
      modules: modulesProgress,
    };
  }

  async updateSectionProgress(
    targetUserId: string,
    classId: number,
    moduleId: number,
    sectionId: number,
    score: number,
    evidences?: Record<string, unknown>,
    enrollmentId?: number,
    actorUserId = targetUserId,
  ) {
    const resolvedEnrollment = await this.resolveProgressEnrollment({
      userId: targetUserId,
      classId,
      enrollmentId,
    });
    this.assertOperationalProgressEnrollment(resolvedEnrollment.recordKind);
    await this.classProgressAccess.assertCanAccessProgress({
      actorUserId,
      targetUserId,
      classId,
      ecclesiasticalYearId: resolvedEnrollment.ecclesiasticalYearId,
    });
    await this.assertOperationalProgressWrite(
      resolvedEnrollment.ecclesiasticalYearId,
    );
    this.assertProgressMutable(resolvedEnrollment);

    const validSection = await this.prisma.class_sections.findFirst({
      where: {
        section_id: sectionId,
        module_id: moduleId,
        active: true,
        class_modules: {
          module_id: moduleId,
          class_id: classId,
          active: true,
        },
      },
      select: { section_id: true },
    });
    if (!validSection) {
      throw new AppNotFoundException(ErrorCode.CLASS_SECTION_NOT_FOUND);
    }

    return this.prisma.$transaction(async (tx) => {
      await this.lockPendingInvestitureProgress(
        tx,
        resolvedEnrollment.enrollmentId,
      );
      const existingSection = await tx.class_section_progress.findFirst({
        where: {
          enrollment_id: resolvedEnrollment.enrollmentId,
          module_id: moduleId,
          section_id: sectionId,
        },
      });

      const serializedEvidences = evidences
        ? (evidences as Prisma.InputJsonValue)
        : Prisma.JsonNull;

      const sectionProgress = existingSection
        ? await tx.class_section_progress.update({
            where: {
              section_progress_id: existingSection.section_progress_id,
            },
            data: {
              score,
              evidences: serializedEvidences,
              active: true,
              modified_at: new Date(),
            },
          })
        : await tx.class_section_progress.create({
            data: {
              user_id: targetUserId,
              class_id: classId,
              enrollment_id: resolvedEnrollment.enrollmentId,
              module_id: moduleId,
              section_id: sectionId,
              score,
              evidences: serializedEvidences,
              active: true,
            },
          });

      const moduleSections = await tx.class_section_progress.findMany({
        where: {
          enrollment_id: resolvedEnrollment.enrollmentId,
          module_id: moduleId,
          active: true,
        },
        select: {
          score: true,
        },
      });

      const moduleScore =
        moduleSections.length > 0
          ? Math.round(
              moduleSections.reduce((sum, item) => sum + item.score, 0) /
                moduleSections.length,
            )
          : 0;

      const existingModule = await tx.class_module_progress.findFirst({
        where: {
          enrollment_id: resolvedEnrollment.enrollmentId,
          module_id: moduleId,
        },
      });

      if (existingModule) {
        await tx.class_module_progress.update({
          where: {
            module_progress_id: existingModule.module_progress_id,
          },
          data: {
            score: moduleScore,
            active: true,
            modified_at: new Date(),
          },
        });
      } else {
        await tx.class_module_progress.create({
          data: {
            user_id: targetUserId,
            class_id: classId,
            enrollment_id: resolvedEnrollment.enrollmentId,
            module_id: moduleId,
            score: moduleScore,
            active: true,
          },
        });
      }

      return {
        ...sectionProgress,
        enrollment_id: resolvedEnrollment.enrollmentId,
      };
    });
  }

  // ========================================
  // CLASS SECTION FILE EVIDENCE
  // ========================================

  async uploadSectionFile(
    targetUserId: string,
    actorUserId: string,
    classId: number,
    sectionId: number,
    file: Express.Multer.File,
    enrollmentId?: number,
  ) {
    if (!file?.buffer) {
      throw new AppBadRequestException(ErrorCode.CLASS_FILE_REQUIRED);
    }

    if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
      throw new AppBadRequestException(ErrorCode.CLASS_FILE_INVALID_TYPE);
    }

    // Validate the section belongs to this class and get its module_id
    const section = await this.prisma.class_sections.findFirst({
      where: {
        section_id: sectionId,
        class_modules: { class_id: classId },
        active: true,
      },
      select: { section_id: true, module_id: true },
    });

    if (!section) {
      throw new AppNotFoundException(ErrorCode.CLASS_SECTION_NOT_FOUND);
    }

    const resolved = await this.resolveProgressEnrollment({
      userId: targetUserId,
      classId,
      enrollmentId,
    });
    this.assertOperationalProgressEnrollment(resolved.recordKind);
    await this.classProgressAccess.assertCanAccessProgress({
      actorUserId,
      targetUserId,
      classId,
      ecclesiasticalYearId: resolved.ecclesiasticalYearId,
    });
    await this.assertOperationalProgressWrite(resolved.ecclesiasticalYearId);
    this.assertProgressMutable(resolved);

    const created = await this.prisma.$transaction(async (tx) => {
      await this.lockPendingInvestitureProgress(tx, resolved.enrollmentId);
      let sectionProgress = await tx.class_section_progress.findFirst({
        where: {
          enrollment_id: resolved.enrollmentId,
          section_id: sectionId,
          active: true,
        },
      });

      if (!sectionProgress) {
        sectionProgress = await tx.class_section_progress.create({
          data: {
            user_id: targetUserId,
            class_id: classId,
            enrollment_id: resolved.enrollmentId,
            module_id: section.module_id,
            section_id: sectionId,
            score: 0,
            active: true,
          },
        });
      }

      const progressId = sectionProgress.section_progress_id;
      const extension = resolveEvidenceFileExtension(file);
      const objectKey = `${progressId}-${Date.now()}.${extension}`;
      const activeEvidenceCount = await tx.evidence_files.count({
        where: { section_progress_id: progressId, active: true },
      });
      if (activeEvidenceCount >= CLASS_REQUIREMENT_MAX_FILES) {
        throw new AppBadRequestException(
          ErrorCode.CLASS_EVIDENCE_MAX_FILES_REACHED,
          { max: String(CLASS_REQUIREMENT_MAX_FILES) },
        );
      }
      const existingEvidenceCount = await tx.evidence_files.count({
        where: { section_progress_id: progressId },
      });
      const displayName = buildEvidenceDisplayNameForFile(
        existingEvidenceCount + 1,
        file,
      );
      const uploaded = await this.fileStorage.upload(
        StorageBucketAlias.CLASS_EVIDENCE,
        objectKey,
        file.buffer,
        { contentType: file.mimetype },
      );

      try {
        return await tx.evidence_files.create({
          data: {
            section_progress_id: progressId,
            file_url: uploaded.url,
            file_name: displayName,
            file_type: this.resolveEvidenceFileType(file),
            uploaded_by_id: actorUserId,
            active: true,
          },
          include: {
            uploaded_by: {
              select: {
                name: true,
                paternal_last_name: true,
                maternal_last_name: true,
              },
            },
          },
        });
      } catch (error) {
        await this.fileStorage
          .deleteMany(StorageBucketAlias.CLASS_EVIDENCE, [objectKey])
          .catch(() => undefined);
        throw error;
      }
    });

    const signedUrl = await this.fileStorage.getSignedDownloadUrl(
      StorageBucketAlias.CLASS_EVIDENCE,
      created.file_url,
    );

    // After the upload committed. A guardian acting for the child is not told
    // about their own action (the service decides); it never throws.
    void this.guardianNotifications.onDependentEvidenceUploaded({
      dependentUserId: targetUserId,
      kind: 'class_section',
      actorUserId,
    });

    return this.mapEvidenceFile(created, signedUrl);
  }

  async submitSection(
    targetUserId: string,
    actorUserId: string,
    classId: number,
    sectionId: number,
    enrollmentId?: number,
  ) {
    const resolved = await this.resolveProgressEnrollment({
      userId: targetUserId,
      classId,
      enrollmentId,
    });
    this.assertOperationalProgressEnrollment(resolved.recordKind);
    await this.classProgressAccess.assertCanAccessProgress({
      actorUserId,
      targetUserId,
      classId,
      ecclesiasticalYearId: resolved.ecclesiasticalYearId,
    });
    await this.assertOperationalProgressWrite(resolved.ecclesiasticalYearId);

    // Find the section progress by annual enrollment owner.
    const sectionProgress = await this.prisma.class_section_progress.findFirst({
      where: {
        enrollment_id: resolved.enrollmentId,
        section_id: sectionId,
        active: true,
      },
      include: {
        evidence_files: {
          where: { active: true },
        },
      },
    });

    if (!sectionProgress) {
      throw new AppNotFoundException(
        ErrorCode.CLASS_SECTION_PROGRESS_NOT_FOUND,
      );
    }

    // Must be in PENDING or REJECTED status to submit
    if (
      sectionProgress.status !== evidence_validation_enum.PENDING &&
      sectionProgress.status !== evidence_validation_enum.REJECTED
    ) {
      throw new AppBadRequestException(
        ErrorCode.CLASS_SECTION_ALREADY_SUBMITTED,
        { status: String(sectionProgress.status) },
      );
    }

    // Must have at least one evidence file
    if (
      !sectionProgress.evidence_files ||
      sectionProgress.evidence_files.length === 0
    ) {
      throw new AppBadRequestException(ErrorCode.CLASS_SECTION_NO_EVIDENCE);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      await this.lockPendingInvestitureProgress(tx, resolved.enrollmentId);
      // BC-11 / BCR-2: solo INVESTIDO y EXPIRED bloquean el envio, y se leen
      // aqui, bajo el candado del enrollment. locked_for_validation y los
      // estados del flujo anterior no bloquean (igual que en 113d8ba).
      await assertEnrollmentNotTerminalInTransaction(tx, resolved.enrollmentId);
      return tx.class_section_progress.update({
        where: {
          section_progress_id: sectionProgress.section_progress_id,
        },
        data: {
          status: evidence_validation_enum.SUBMITTED,
          submitted_by_id: actorUserId,
          submitted_at: new Date(),
          modified_at: new Date(),
        },
      });
    });

    return {
      section_progress_id: updated.section_progress_id,
      section_id: updated.section_id,
      status: updated.status,
      submitted_at: updated.submitted_at?.toISOString() ?? null,
    };
  }

  async deleteSectionFile(
    targetUserId: string,
    actorUserId: string,
    classId: number,
    sectionId: number,
    fileId: number,
    enrollmentId?: number,
  ) {
    const resolved = await this.resolveProgressEnrollment({
      userId: targetUserId,
      classId,
      enrollmentId,
    });
    this.assertOperationalProgressEnrollment(resolved.recordKind);
    await this.classProgressAccess.assertCanAccessProgress({
      actorUserId,
      targetUserId,
      classId,
      ecclesiasticalYearId: resolved.ecclesiasticalYearId,
    });
    await this.assertOperationalProgressWrite(resolved.ecclesiasticalYearId);
    this.assertProgressMutable(resolved);

    // Resolve the section progress from the annual enrollment owner.
    const sectionProgress = await this.prisma.class_section_progress.findFirst({
      where: {
        enrollment_id: resolved.enrollmentId,
        section_id: sectionId,
        active: true,
      },
      select: { section_progress_id: true },
    });

    if (!sectionProgress) {
      throw new AppNotFoundException(ErrorCode.CLASS_EVIDENCE_FILE_NOT_FOUND);
    }

    const fileRecord = await (this.prisma as any).evidence_files.findFirst({
      where: {
        evidence_file_id: fileId,
        section_progress_id: sectionProgress.section_progress_id,
        active: true,
      },
      include: {
        uploaded_by: {
          select: {
            name: true,
            paternal_last_name: true,
            maternal_last_name: true,
          },
        },
      },
    });

    if (!fileRecord) {
      throw new AppNotFoundException(ErrorCode.CLASS_EVIDENCE_FILE_NOT_FOUND);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      await this.lockPendingInvestitureProgress(tx, resolved.enrollmentId);
      return tx.evidence_files.update({
        where: { evidence_file_id: fileId },
        data: { active: false },
        include: {
          uploaded_by: {
            select: {
              name: true,
              paternal_last_name: true,
              maternal_last_name: true,
            },
          },
        },
      });
    });

    const r2Key = this.fileStorage.extractKeyFromPublicUrl(
      StorageBucketAlias.CLASS_EVIDENCE,
      fileRecord.file_url,
    );
    if (r2Key) {
      try {
        await this.fileStorage.deleteMany(StorageBucketAlias.CLASS_EVIDENCE, [
          r2Key,
        ]);
      } catch {
        // Best-effort delete from R2; soft-delete in DB is the source of truth.
      }
    }

    return this.mapEvidenceFile(updated);
  }

  private mapEvidenceFile(
    file: {
      evidence_file_id: number;
      file_url: string;
      file_name: string;
      file_type: string;
      uploaded_at: Date;
      uploaded_by?: {
        name?: string | null;
        paternal_last_name?: string | null;
        maternal_last_name?: string | null;
      } | null;
    },
    signedUrl?: string,
  ) {
    const resolvedUrl = signedUrl ?? file.file_url;
    return {
      id: String(file.evidence_file_id),
      file_id: file.evidence_file_id,
      url: resolvedUrl,
      file_url: resolvedUrl,
      file_name: file.file_name,
      file_type: file.file_type,
      uploaded_by_name: this.formatUserName(file.uploaded_by ?? null),
      uploaded_at: file.uploaded_at.toISOString(),
    };
  }

  /**
   * Validates that the user can enroll in the target class based on
   * display_order progression rules:
   *
   * 1. Find the user's highest display_order enrollment (any investiture_status,
   *    cross_type_enrollment=false) within the same club_type_id.
   *    maxAllowedOrder = that enrollment's display_order.
   *
   * 2. If the target ecclesiastical year's start_date is strictly later than
   *    the last enrollment's year start_date, maxAllowedOrder += 1 (one advance
   *    per year). Same year: no advancement. Comparison uses start_date, not
   *    end_date and not integer year_id.
   *
   * 3. No enrollment in that club type → return early (allow, first-ever pick).
   *
   * 4. If target display_order > maxAllowedOrder → throw BadRequestException.
   */
  private async validateDisplayOrderProgression(
    tx: Prisma.TransactionClient,
    params: {
      userId: string;
      targetClass: {
        class_id: number;
        club_type_id: number;
        display_order: number;
      };
      ecclesiasticalYearId: number;
      targetYearStartDate: Date;
    },
  ): Promise<void> {
    const { userId, targetClass, targetYearStartDate } = params;

    const lastEnrollment = await tx.enrollments.findFirst({
      where: {
        user_id: userId,
        cross_type_enrollment: false,
        classes: { club_type_id: targetClass.club_type_id },
      },
      include: {
        classes: { select: { display_order: true } },
        ecclesiastical_year: { select: { start_date: true } },
      },
      orderBy: { classes: { display_order: 'desc' } },
    });

    if (!lastEnrollment) {
      return;
    }

    let maxAllowedOrder = lastEnrollment.classes.display_order;

    if (
      lastEnrollment.ecclesiastical_year &&
      targetYearStartDate > lastEnrollment.ecclesiastical_year.start_date
    ) {
      maxAllowedOrder += 1;
    }

    if (targetClass.display_order > maxAllowedOrder) {
      throw new AppBadRequestException(ErrorCode.CLASS_LEVEL_TOO_HIGH);
    }
  }

  private formatUserName(
    user?: {
      name?: string | null;
      paternal_last_name?: string | null;
      maternal_last_name?: string | null;
    } | null,
  ) {
    if (!user) return null;
    const parts = [user.name, user.paternal_last_name, user.maternal_last_name]
      .map((p) => p?.trim())
      .filter((p): p is string => Boolean(p));
    return parts.join(' ').trim() || null;
  }

  private resolveEvidenceFileType(file: Express.Multer.File) {
    return file.mimetype === 'application/pdf' ||
      file.originalname?.toLowerCase().endsWith('.pdf')
      ? 'pdf'
      : 'image';
  }

  private resolveFileExtension(file: Express.Multer.File) {
    const original = file.originalname ?? '';
    const ext = original.includes('.')
      ? original.split('.').pop()?.toLowerCase()
      : null;

    if (ext) return ext;

    if (file.mimetype === 'application/pdf') return 'pdf';
    if (file.mimetype === 'image/png') return 'png';
    if (file.mimetype === 'image/webp') return 'webp';
    if (file.mimetype === 'image/jpeg') return 'jpg';

    return 'bin';
  }
}
