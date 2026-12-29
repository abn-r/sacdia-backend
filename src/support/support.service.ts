import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { escapeLikeWildcards } from '../common/utils/escape-like';
import {
  hasTerritorialRecorte,
  memberInLocalFieldWhere,
  resolveActorTerritoryScope,
  toTerritoryId,
  usersWhereForActor,
} from '../common/authorization/actor-territory-scope';
import { MemberTerritoryScopeService } from '../common/authorization/member-territory-scope.service';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import { CoordinationService } from '../coordination/coordination.service';
import {
  AppForbiddenException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { CreateSupportReportDto } from './dto/create-support-report.dto';
import { SupportReportResponseDto } from './dto/support-report-response.dto';
import * as Sentry from '@sentry/node';
import {
  QuerySupportReportsDto,
  SupportReportStatus,
} from './dto/query-support-reports.dto';
import {
  AdminSupportReportDto,
  AdminSupportReportsPageDto,
} from './dto/admin-support-report.dto';
import { GlobalRole } from '../common/authorization/roles';
import { signMemberPhoto } from '../common/services/member-photo';
import { signingOncePerPhoto } from '../common/services/member-photo-signer';
import {
  FILE_STORAGE_SERVICE,
  type FileStorageService,
} from '../common/services/file-storage.service';

type SupportReportWithUser = Prisma.support_reportsGetPayload<{
  include: {
    user: {
      select: {
        user_id: true;
        email: true;
        name: true;
        paternal_last_name: true;
        maternal_last_name: true;
        user_image: true;
      };
    };
  };
}>;

@Injectable()
export class SupportService {
  private readonly logger = new Logger(SupportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly authorizationContext: AuthorizationContextService,
    private readonly coordinationService: CoordinationService,
    private readonly memberScope: MemberTerritoryScopeService,
    @Inject(FILE_STORAGE_SERVICE)
    private readonly fileStorage: FileStorageService,
  ) {}

  /**
   * Crea un nuevo reporte de soporte.
   *
   * El rate-limit (5/h/usuario) se aplica a nivel controller vía
   * `@Throttle` — aquí solo persistimos.
   *
   * Sentry breadcrumb opcional: registra el evento en el contexto del usuario
   * actual para facilitar triage cuando el reporte referencia un crash reciente.
   */
  async createReport(
    userId: string,
    dto: CreateSupportReportDto,
  ): Promise<SupportReportResponseDto> {
    const created = await this.prisma.support_reports.create({
      data: {
        user_id: userId,
        category: dto.category,
        title: dto.title,
        description: dto.description,
        // Prisma 7 tightened InputJsonValue — Record<string, unknown> is not
        // directly assignable because TS can't verify values are JSON-safe
        // (could contain Symbols/functions). Cast at service layer following
        // the same pattern used across the codebase (clubs, activities, honors).
        device_info: dto.deviceInfo as Prisma.InputJsonValue,
        user_context:
          dto.userContext !== undefined
            ? (dto.userContext as Prisma.InputJsonValue)
            : Prisma.JsonNull,
      },
      select: {
        id: true,
        created_at: true,
      },
    });

    this.logger.log(
      `Support report ${created.id} created by user ${userId} (${dto.category})`,
    );

    try {
      Sentry.addBreadcrumb({
        category: 'support',
        message: `Report submitted (${dto.category})`,
        level: 'info',
        data: {
          reportId: created.id,
          userId,
          title: dto.title,
        },
      });
    } catch (e) {
      // Sentry nunca debe romper el flujo — si el SDK no está inicializado
      // en este entorno, simplemente lo ignoramos.
      this.logger.debug(
        `Sentry breadcrumb failed (non-fatal): ${(e as Error).message}`,
      );
    }

    return {
      reportId: created.id,
      createdAt: created.created_at.toISOString(),
    };
  }

  async listReports(
    actorUserId: string,
    query: QuerySupportReportsDto,
  ): Promise<AdminSupportReportsPageDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where = {
      AND: [
        this.buildReportWhere(query),
        await this.buildCoordinatorReporterWhere(actorUserId),
      ],
    };

    const [items, total] = await this.prisma.$transaction([
      this.prisma.support_reports.findMany({
        where,
        include: this.adminReportInclude(),
        orderBy: [{ created_at: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.support_reports.count({ where }),
    ]);

    return {
      total,
      page,
      limit,
      items: await this.toAdminReports(items),
    };
  }

  async getReport(
    actorUserId: string,
    reportId: string,
  ): Promise<AdminSupportReportDto> {
    return this.toAdminReport(await this.loadReport(actorUserId, reportId));
  }

  private async loadReport(
    actorUserId: string,
    reportId: string,
  ): Promise<SupportReportWithUser> {
    const report = await this.prisma.support_reports.findFirst({
      where: {
        AND: [
          { id: reportId },
          await this.buildCoordinatorReporterWhere(actorUserId),
        ],
      },
      include: this.adminReportInclude(),
    });

    if (!report) {
      throw new AppNotFoundException(ErrorCode.RECORD_NOT_FOUND);
    }

    return report;
  }

  async updateReportStatus(
    actorUserId: string,
    reportId: string,
    status: SupportReportStatus,
  ): Promise<AdminSupportReportDto> {
    await this.loadReport(actorUserId, reportId);

    const updated = await this.prisma.support_reports.update({
      where: { id: reportId },
      data: { status },
      include: this.adminReportInclude(),
    });

    this.logger.log(`Support report ${reportId} status updated to ${status}`);

    return this.toAdminReport(updated);
  }

  private async buildCoordinatorReporterWhere(
    actorUserId: string,
  ): Promise<Prisma.support_reportsWhereInput> {
    const resolved =
      await this.authorizationContext.resolveUserAuthorization(actorUserId);
    const roleNames = new Set(
      resolved.authorization.grants.global_roles.map((grant) =>
        grant.role_name.toLowerCase(),
      ),
    );

    if (roleNames.has(GlobalRole.SUPER_ADMIN)) {
      return {};
    }

    // Admin / assistant-admin are territorial: reporters inside their anchor.
    if (
      roleNames.has(GlobalRole.ADMIN) ||
      roleNames.has(GlobalRole.ASSISTANT_ADMIN)
    ) {
      const territory = resolveActorTerritoryScope(resolved);
      if (!hasTerritorialRecorte(territory)) {
        throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
      }
      return {
        user: usersWhereForActor(
          territory,
          await this.memberScope.effectiveAssignmentForScope(territory),
        ),
      };
    }

    if (
      roleNames.has(GlobalRole.DIRECTOR_LF) ||
      roleNames.has(GlobalRole.ASSISTANT_LF)
    ) {
      const actorFieldId = toTerritoryId(
        resolved.authorization.effective.scope.global.local_field?.id,
      );
      if (actorFieldId === undefined) {
        throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
      }

      return {
        user: memberInLocalFieldWhere(
          actorFieldId,
          await this.memberScope.effectiveAssignmentForLocalField(actorFieldId),
        ),
      };
    }

    if (
      roleNames.has(GlobalRole.COORDINATOR) ||
      roleNames.has(GlobalRole.ZONE_COORDINATOR) ||
      roleNames.has(GlobalRole.GENERAL_COORDINATOR)
    ) {
      const sectionIds =
        await this.coordinationService.getEffectiveCoordinatorSectionIds(
          actorUserId,
        );
      if (sectionIds.length === 0) {
        throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
      }

      return {
        user: {
          club_role_assignments: {
            some: {
              club_section_id: { in: sectionIds },
              active: true,
            },
          },
        },
      };
    }

    throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
  }

  private buildReportWhere(
    query: QuerySupportReportsDto,
  ): Prisma.support_reportsWhereInput {
    const where: Prisma.support_reportsWhereInput = {};

    if (query.status) {
      where.status = query.status;
    }

    if (query.category) {
      where.category = query.category;
    }

    if (query.userId) {
      where.user_id = query.userId;
    }

    const rawSearch = query.search?.trim();
    if (rawSearch) {
      const search = escapeLikeWildcards(rawSearch);
      where.OR = [
        { title: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
        { user: { email: { contains: search, mode: 'insensitive' } } },
        { user: { name: { contains: search, mode: 'insensitive' } } },
        {
          user: {
            paternal_last_name: { contains: search, mode: 'insensitive' },
          },
        },
        {
          user: {
            maternal_last_name: { contains: search, mode: 'insensitive' },
          },
        },
      ];
    }

    return where;
  }

  private adminReportInclude() {
    return {
      user: {
        select: {
          user_id: true,
          email: true,
          name: true,
          paternal_last_name: true,
          maternal_last_name: true,
          user_image: true,
        },
      },
    } satisfies Prisma.support_reportsInclude;
  }

  private toAdminReports(
    reports: SupportReportWithUser[],
  ): Promise<AdminSupportReportDto[]> {
    const signer = signingOncePerPhoto(this.fileStorage);
    return Promise.all(
      reports.map((report) => this.toAdminReport(report, signer)),
    );
  }

  private async toAdminReport(
    report: SupportReportWithUser,
    signer: ReturnType<typeof signingOncePerPhoto> = this.fileStorage,
  ): Promise<AdminSupportReportDto> {
    return {
      id: report.id,
      category: report.category,
      title: report.title,
      description: report.description,
      status: report.status,
      user: {
        userId: report.user.user_id,
        email: report.user.email,
        name: this.formatUserName(report.user),
        imageUrl: await signMemberPhoto(signer, report.user.user_image),
      },
      deviceInfo: report.device_info,
      userContext: report.user_context,
      createdAt: report.created_at.toISOString(),
      updatedAt: report.updated_at.toISOString(),
    };
  }

  private formatUserName(reportUser: SupportReportWithUser['user']) {
    const parts = [
      reportUser.name,
      reportUser.paternal_last_name,
      reportUser.maternal_last_name,
    ]
      .map((part) => part?.trim())
      .filter((part): part is string => Boolean(part));

    return parts.length > 0 ? parts.join(' ') : null;
  }
}
