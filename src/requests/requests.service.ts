import { clubRoleLabel } from '../common/constants/club-directiva-roles';
import { findSectionServiceRoles } from '../common/authorization/active-member-sections';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  AppBadRequestException,
  AppConflictException,
  AppForbiddenException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import {
  type ActorSectionScopePermissions,
  clubSectionScopeWhere,
  isActorSectionScopeEmpty,
} from '../common/authorization/actor-section-scope';
import { ActorSectionScopeService } from '../coordination/actor-section-scope.service';
import { ClubRoleEligibilityService } from '../club-role-eligibility/club-role-eligibility.service';
import { assertAssignmentActivationAllowed } from '../membership-requests/assignment-activation-gate';
import { ClubRole } from '../common/authorization/roles';
import { businessToday } from '../common/clock/business-today';

/**
 * Reading other people's requests: club staff who approve them
 * (`requests:review`), coordinators of the section and territorial roles.
 */
export const REQUESTS_READ_SCOPE: ActorSectionScopePermissions = {
  club: 'requests:review',
  global: 'requests:read',
};

/** Creating or deciding requests: approvers only. */
export const REQUESTS_REVIEW_SCOPE: ActorSectionScopePermissions = {
  club: 'requests:review',
  global: 'requests:review',
};

@Injectable()
export class RequestsService {
  private readonly logger = new Logger(RequestsService.name);
  private static readonly CANONICAL_ROLE_SLOT_LIMITS_BY_NAME: Record<
    string,
    number
  > = {
    director: 1,
    [ClubRole.DEPUTY_DIRECTOR]: 2,
    secretary: 1,
    treasurer: 1,
    [ClubRole.SECRETARY_TREASURER]: 1,
  };

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly authorizationContext: AuthorizationContextService,
    private readonly roleEligibility: ClubRoleEligibilityService,
    private readonly actorSectionScope: ActorSectionScopeService,
  ) {}

  // ========================================
  // CLUB TRANSFERS
  // ========================================

  async createTransferRequest(
    userId: string,
    fromSectionId: number | null,
    toSectionId: number,
    reason?: string,
  ) {
    const userAssignment = await this.resolveTransferSourceAssignment(
      userId,
      fromSectionId,
    );
    const resolvedFromSectionId = userAssignment.club_section_id;
    if (resolvedFromSectionId === null) {
      throw new AppBadRequestException(
        ErrorCode.REQUEST_TRANSFER_USER_NOT_IN_SECTION,
      );
    }

    if (resolvedFromSectionId === toSectionId) {
      throw new AppBadRequestException(ErrorCode.REQUEST_TRANSFER_SAME_SECTION);
    }

    const toSection = await this.prisma.club_sections.findUnique({
      where: { club_section_id: toSectionId },
      select: {
        club_section_id: true,
        club_type_id: true,
      },
    });

    if (!toSection) {
      throw new AppNotFoundException(
        ErrorCode.REQUEST_TRANSFER_SECTION_NOT_FOUND,
      );
    }

    if (
      userAssignment.club_sections?.club_type_id !== null &&
      userAssignment.club_sections?.club_type_id !== undefined &&
      userAssignment.club_sections.club_type_id !== toSection.club_type_id
    ) {
      throw new AppBadRequestException(
        ErrorCode.REQUEST_TRANSFER_TYPE_MISMATCH,
      );
    }

    // Check no pending request already exists for this user
    const pendingRequest = await this.prisma.club_transfer_requests.findFirst({
      where: {
        user_id: userId,
        status: 'pending',
      },
    });

    if (pendingRequest) {
      throw new AppConflictException(ErrorCode.REQUEST_TRANSFER_PENDING_EXISTS);
    }

    const requester = await this.prisma.users.findUnique({
      where: { user_id: userId },
      select: {
        name: true,
        paternal_last_name: true,
      },
    });

    const result = await this.prisma.club_transfer_requests.create({
      data: {
        user_id: userId,
        from_section_id: resolvedFromSectionId,
        to_section_id: toSectionId,
        reason,
      },
    });

    // Notify destination directors: they decide whether the member can join.
    try {
      const requesterName = [requester?.name, requester?.paternal_last_name]
        .filter(Boolean)
        .join(' ')
        .trim();

      void this.notifications.sendToSectionRole(
        toSectionId,
        ['director'],
        'Alguien quiere unirse a tu club',
        `${requesterName || 'Un miembro'} está esperando revisión para integrarse a tu club`,
        {
          // Members > Requests of the destination section, never the
          // requester's own detail screen.
          type: 'transfer_request_created',
          entity_id: result.transfer_request_id,
          status: 'pending',
          clubSectionId: String(toSectionId),
        },
        'requests:transfer_created',
      );
    } catch (error: unknown) {
      this.logger.warn(
        `Notification failed for transfer request ${result.transfer_request_id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    return result;
  }

  private async resolveTransferSourceAssignment(
    userId: string,
    fromSectionId: number | null,
  ) {
    const activeContext = await this.prisma.users_pr.findUnique({
      where: { user_id: userId },
      select: { active_club_assignment_id: true },
    });

    const baseWhere = {
      user_id: userId,
      active: true,
      status: 'active',
      club_section_id: { not: null },
    } satisfies Prisma.club_role_assignmentsWhereInput;

    const select = {
      assignment_id: true,
      club_section_id: true,
      club_sections: {
        select: {
          club_type_id: true,
        },
      },
    } satisfies Prisma.club_role_assignmentsSelect;

    const byExplicitSection =
      fromSectionId !== null
        ? await this.prisma.club_role_assignments.findFirst({
            where: {
              ...baseWhere,
              club_section_id: fromSectionId,
            },
            select,
          })
        : null;

    if (fromSectionId !== null) {
      if (!byExplicitSection?.club_section_id) {
        throw new AppBadRequestException(
          ErrorCode.REQUEST_TRANSFER_USER_NOT_IN_SECTION,
        );
      }
      return byExplicitSection;
    }

    const byActiveContext = activeContext?.active_club_assignment_id
      ? await this.prisma.club_role_assignments.findFirst({
          where: {
            ...baseWhere,
            assignment_id: activeContext.active_club_assignment_id,
          },
          select,
        })
      : null;

    const fallback =
      byActiveContext ??
      (await this.prisma.club_role_assignments.findFirst({
        where: baseWhere,
        orderBy: { start_date: 'desc' },
        select,
      }));

    if (!fallback?.club_section_id) {
      throw new AppBadRequestException(
        ErrorCode.REQUEST_TRANSFER_USER_NOT_IN_SECTION,
      );
    }

    return fallback;
  }

  async reviewTransfer(
    requestId: string,
    reviewerId: string,
    action: 'approved' | 'rejected',
    comment?: string,
  ) {
    const request = await this.prisma.club_transfer_requests.findUnique({
      where: { transfer_request_id: requestId },
      include: {
        user: { select: { user_id: true, name: true } },
      },
    });

    if (
      !request ||
      !(await this.canActOnSection(
        reviewerId,
        request.to_section_id,
        REQUESTS_REVIEW_SCOPE,
      ))
    ) {
      throw new AppNotFoundException(ErrorCode.REQUEST_TRANSFER_NOT_FOUND);
    }

    if (request.status !== 'pending') {
      throw new AppConflictException(
        ErrorCode.REQUEST_TRANSFER_ALREADY_REVIEWED,
      );
    }

    let result;
    let affectedAuthorizationUserIds: string[] = [];

    if (action === 'approved') {
      // Move the section context only. The user's current class/enrollment is
      // intentionally preserved; a club transfer must not recalculate the
      // progressive class by age.
      const approved = await this.prisma.$transaction(async (tx) => {
        // Safety net: a moved assignment must stay valid in the destination
        // section (e.g. pre-existing violators). Hard-fails, nothing moves.
        const toMove = await tx.club_role_assignments.findMany({
          where: {
            user_id: request.user_id,
            club_section_id: request.from_section_id,
            active: true,
            status: 'active',
          },
          select: { roles: { select: { role_name: true } } },
        });
        for (const { roles } of toMove) {
          await this.roleEligibility.assertAssignment({
            userId: request.user_id,
            roleName: roles.role_name,
            clubSectionId: request.to_section_id,
            db: tx,
          });
        }
        // The membership becomes active in ANOTHER section: a dependent needs
        // verified guardian consent there too (family-profiles).
        await assertAssignmentActivationAllowed(tx, request.user_id);

        // Update all active role assignments from old section to new section
        const affectedAssignments =
          await tx.club_role_assignments.updateManyAndReturn({
            where: {
              user_id: request.user_id,
              club_section_id: request.from_section_id,
              active: true,
              status: 'active',
            },
            data: {
              club_section_id: request.to_section_id,
              modified_at: new Date(),
            },
            select: { user_id: true },
          });
        const userIds = [
          ...new Set(affectedAssignments.map(({ user_id }) => user_id)),
        ];

        // Update the transfer request status
        const updated = await tx.club_transfer_requests.update({
          where: { transfer_request_id: requestId },
          data: {
            status: 'approved',
            reviewed_by: reviewerId,
            review_comment: comment,
            reviewed_at: new Date(),
          },
          include: {
            user: {
              select: {
                user_id: true,
                name: true,
                paternal_last_name: true,
              },
            },
            from_section: {
              include: { club_types: { select: { name: true } } },
            },
            to_section: {
              include: { club_types: { select: { name: true } } },
            },
            reviewer: {
              select: {
                user_id: true,
                name: true,
                paternal_last_name: true,
              },
            },
          },
        });

        this.logger.log(
          `Transfer approved: user ${request.user_id} moved from section ${request.from_section_id} to ${request.to_section_id}`,
        );

        return { updated, userIds };
      });
      result = approved.updated;
      affectedAuthorizationUserIds = approved.userIds;
    } else {
      // Rejected
      result = await this.prisma.club_transfer_requests.update({
        where: { transfer_request_id: requestId },
        data: {
          status: 'rejected',
          reviewed_by: reviewerId,
          review_comment: comment,
          reviewed_at: new Date(),
        },
        include: {
          user: {
            select: {
              user_id: true,
              name: true,
              paternal_last_name: true,
            },
          },
          from_section: {
            include: { club_types: { select: { name: true } } },
          },
          to_section: {
            include: { club_types: { select: { name: true } } },
          },
          reviewer: {
            select: {
              user_id: true,
              name: true,
              paternal_last_name: true,
            },
          },
        },
      });
    }

    await Promise.all(
      affectedAuthorizationUserIds.map((userId) =>
        this.authorizationContext.invalidateUserAuthorizationCache(userId),
      ),
    );

    // Notify the member about the transfer decision
    try {
      const title =
        action === 'approved'
          ? 'Tu traslado fue aprobado'
          : 'Tu traslado fue rechazado';
      const body =
        action === 'approved'
          ? 'Ya puedes continuar tu camino en el nuevo club.'
          : comment
            ? `Motivo: ${comment}`
            : 'Puedes ver los detalles en Cambiar de club.';

      void this.notifications.notifySafe(
        request.user_id,
        title,
        body,
        {
          type: 'transfer',
          entity_id: requestId,
          action,
          route: `/transfer/${requestId}`,
        },
        `requests:transfer_${action}`,
      );
    } catch (error: unknown) {
      this.logger.warn(
        `Notification failed for transfer review ${requestId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    return result;
  }

  /**
   * `where` of the transfer list for one actor. Shared by the list and by
   * `countPendingVisible` so a queue count can never drift from its list.
   */
  private async buildTransferListWhere(filters: {
    userId: string;
    status?: string;
    sectionId?: number;
    mine?: boolean;
  }): Promise<Record<string, unknown>> {
    const where: Record<string, unknown> = {};

    if (filters?.status) {
      where.status = filters.status;
    }

    // What the person asked for themselves: a director must not find the
    // requests of their club listed as their own.
    if (filters?.mine) {
      where.user_id = filters.userId;
      return where;
    }

    if (filters?.sectionId) {
      if (
        !(await this.canActOnSection(
          filters.userId,
          filters.sectionId,
          REQUESTS_READ_SCOPE,
        ))
      ) {
        throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
      }
      where.OR = [
        { from_section_id: filters.sectionId },
        { to_section_id: filters.sectionId },
      ];
    } else {
      // Own requests plus those whose origin or destination section is in
      // the actor's scope (same visibility as role assignment requests), so
      // admin and territorial reviewers see what the dashboard counts.
      const scope = await this.actorSectionScope.resolve(
        filters.userId,
        REQUESTS_READ_SCOPE,
      );
      if (isActorSectionScopeEmpty(scope)) {
        where.user_id = filters.userId;
      } else if (!scope.all) {
        const sectionWhere = clubSectionScopeWhere(scope);
        where.OR = [
          { user_id: filters.userId },
          { from_section: sectionWhere },
          { to_section: sectionWhere },
        ];
      }
    }

    return where;
  }

  async getTransferRequests(filters: {
    userId: string;
    status?: string;
    sectionId?: number;
    mine?: boolean;
  }) {
    const where = await this.buildTransferListWhere(filters);

    const requests = await this.prisma.club_transfer_requests.findMany({
      where,
      include: {
        user: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
          },
        },
        from_section: {
          include: {
            club_types: { select: { name: true } },
            clubs: { select: { name: true } },
          },
        },
        to_section: {
          include: {
            club_types: { select: { name: true } },
            clubs: { select: { name: true } },
          },
        },
        reviewer: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
          },
        },
      },
      orderBy: { created_at: 'desc' },
    });
    return this.withFromRoles(requests);
  }

  /**
   * `from_roles`: the service roles the person still holds in the section they
   * are leaving, so the reviewer knows what the club loses. [] = only member.
   */
  private async withFromRoles<
    T extends { user_id: string; from_section_id: number },
  >(requests: T[]): Promise<Array<T & { from_roles: string[] }>> {
    const rows = requests.length
      ? await findSectionServiceRoles(
          this.prisma,
          requests.map((request) => ({
            user_id: request.user_id,
            club_section_id: request.from_section_id,
          })),
        )
      : [];
    return requests.map((request) => ({
      ...request,
      from_roles: [
        ...new Set(
          rows
            .filter(
              (row) =>
                row.user_id === request.user_id &&
                row.club_section_id === request.from_section_id,
            )
            .map((row) => row.roles?.role_name)
            .filter((name): name is string => Boolean(name)),
        ),
      ],
    }));
  }

  /**
   * Pending requests the actor can DECIDE: transfers by destination section
   * (as `reviewTransfer`) and role assignments by their section (as
   * `reviewAssignment`), both through REQUESTS_REVIEW_SCOPE.
   */
  async countReviewable(
    userId: string,
  ): Promise<{ transfers: number; role_assignments: number }> {
    const scope = await this.actorSectionScope.resolve(
      userId,
      REQUESTS_REVIEW_SCOPE,
    );
    if (!scope.all && isActorSectionScopeEmpty(scope)) {
      return { transfers: 0, role_assignments: 0 };
    }
    const sectionWhere = scope.all ? undefined : clubSectionScopeWhere(scope);

    const [transfers, role_assignments] = await Promise.all([
      this.prisma.club_transfer_requests.count({
        where: {
          status: 'pending',
          ...(sectionWhere ? { to_section: sectionWhere } : {}),
        },
      }),
      this.prisma.role_assignment_requests.count({
        where: {
          status: 'pending',
          ...(sectionWhere ? { club_section: sectionWhere } : {}),
        },
      }),
    ]);

    return { transfers, role_assignments };
  }

  async getTransferRequest(requestId: string, viewerId: string) {
    const request = await this.prisma.club_transfer_requests.findUnique({
      where: { transfer_request_id: requestId },
      include: {
        user: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
          },
        },
        from_section: {
          include: {
            club_types: { select: { name: true } },
            clubs: { select: { name: true } },
          },
        },
        to_section: {
          include: {
            club_types: { select: { name: true } },
            clubs: { select: { name: true } },
          },
        },
        reviewer: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
          },
        },
      },
    });

    if (!request || !(await this.canReadTransfer(viewerId, request))) {
      throw new AppNotFoundException(ErrorCode.REQUEST_TRANSFER_NOT_FOUND);
    }

    const [view] = await this.withFromRoles([request]);
    return view;
  }

  /** Owner, or staff whose read scope covers the origin or destination. */
  private async canReadTransfer(
    viewerId: string,
    request: {
      user_id: string;
      from_section_id: number;
      to_section_id: number;
    },
  ): Promise<boolean> {
    if (request.user_id === viewerId) {
      return true;
    }

    const scope = await this.actorSectionScope.resolve(
      viewerId,
      REQUESTS_READ_SCOPE,
    );
    return (
      (await this.actorSectionScope.includesSection(
        scope,
        request.to_section_id,
      )) ||
      (await this.actorSectionScope.includesSection(
        scope,
        request.from_section_id,
      ))
    );
  }

  private async canActOnSection(
    actorId: string,
    sectionId: number,
    permissions: ActorSectionScopePermissions,
  ): Promise<boolean> {
    const scope = await this.actorSectionScope.resolve(actorId, permissions);
    return this.actorSectionScope.includesSection(scope, sectionId);
  }

  // ========================================
  // ROLE ASSIGNMENTS
  // ========================================

  async createAssignmentRequest(
    sectionId: number,
    userId: string,
    roleId: string,
    requestedBy: string,
  ) {
    // Only an approver of the section may request a role there. Outside the
    // scope the section does not exist for this actor (no enumeration).
    if (
      !(await this.canActOnSection(
        requestedBy,
        sectionId,
        REQUESTS_REVIEW_SCOPE,
      ))
    ) {
      throw new AppNotFoundException(ErrorCode.REQUEST_SECTION_NOT_FOUND);
    }

    // Validate section exists
    const section = await this.prisma.club_sections.findUnique({
      where: { club_section_id: sectionId },
    });

    if (!section) {
      throw new AppNotFoundException(ErrorCode.REQUEST_SECTION_NOT_FOUND);
    }

    // Validate user exists
    const user = await this.prisma.users.findUnique({
      where: { user_id: userId },
      select: { user_id: true },
    });

    if (!user) {
      throw new AppNotFoundException(ErrorCode.REQUEST_USER_NOT_FOUND);
    }

    // Validate role exists
    const role = await this.prisma.roles.findUnique({
      where: { role_id: roleId },
      select: { role_id: true, role_name: true },
    });

    if (!role) {
      throw new AppNotFoundException(ErrorCode.REQUEST_ROLE_NOT_FOUND);
    }

    // Fail fast: the target user must be eligible for this role in this section.
    await this.roleEligibility.assertAssignment({
      userId,
      roleName: role.role_name,
      clubSectionId: sectionId,
    });

    // Check role_slot_limits before creating request.
    // Resolve year first so the count excludes prior-year or designated directors.
    const createRequestYearId = await this.getActiveEcclesiasticalYearId();
    await this.validateRoleSlotForRequest(sectionId, roleId, {
      includePendingRequests: true,
      ecclesiasticalYearId: createRequestYearId,
    });

    // Check no pending request for same user + role + section
    const pendingRequest = await this.prisma.role_assignment_requests.findFirst(
      {
        where: {
          club_section_id: sectionId,
          user_id: userId,
          role_id: roleId,
          status: 'pending',
        },
      },
    );

    if (pendingRequest) {
      throw new AppConflictException(
        ErrorCode.REQUEST_ASSIGNMENT_PENDING_EXISTS,
      );
    }

    const result = await this.prisma.role_assignment_requests.create({
      data: {
        club_section_id: sectionId,
        user_id: userId,
        role_id: roleId,
        requested_by: requestedBy,
      },
      include: {
        user: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
          },
        },
        role: { select: { role_id: true, role_name: true } },
        requester: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
          },
        },
        club_section: {
          include: { club_types: { select: { name: true } } },
        },
      },
    });

    // Notify directors (approvers) of the section about the new assignment request
    try {
      const userName = `${result.user.name} ${result.user.paternal_last_name}`;
      void this.notifications.sendToSectionRole(
        sectionId,
        ['director'],
        'Hay un rol pendiente por revisar',
        `Revisa la solicitud para asignar ${clubRoleLabel(result.role.role_name)} a ${userName}`,
        { type: 'assignment', entity_id: result.request_id, status: 'pending' },
        'requests:assignment_created',
      );
    } catch (error: unknown) {
      this.logger.warn(
        `Notification failed for assignment request ${result.request_id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    return result;
  }

  /**
   * Mirrors the post-registration guard (POST_REG_DUPLICATE_MEMBERSHIP): the
   * user must not already have another active=true assignment that is pending,
   * or active in a section of the same club type.
   */
  private async assertNoDuplicateMembership(
    tx: Prisma.TransactionClient,
    userId: string,
    clubSectionId: number,
  ): Promise<void> {
    const targetSection = await tx.club_sections.findUnique({
      where: { club_section_id: clubSectionId },
      select: { club_type_id: true },
    });
    if (!targetSection) {
      throw new AppNotFoundException(ErrorCode.REQUEST_SECTION_NOT_FOUND);
    }

    const conflicting = await tx.club_role_assignments.findFirst({
      where: {
        user_id: userId,
        active: true,
        OR: [
          { status: 'pending' },
          {
            status: 'active',
            club_sections: { club_type_id: targetSection.club_type_id },
          },
        ],
      },
      select: { assignment_id: true },
    });

    if (conflicting) {
      throw new AppConflictException(
        ErrorCode.REQUEST_ASSIGNMENT_DUPLICATE_MEMBERSHIP,
      );
    }
  }

  async reviewAssignment(
    requestId: string,
    approverId: string,
    action: 'approved' | 'rejected',
    comment?: string,
  ) {
    const request = await this.prisma.role_assignment_requests.findUnique({
      where: { request_id: requestId },
      include: {
        role: { select: { role_id: true, role_name: true } },
      },
    });

    if (
      !request ||
      !(await this.canActOnSection(
        approverId,
        request.club_section_id,
        REQUESTS_REVIEW_SCOPE,
      ))
    ) {
      throw new AppNotFoundException(ErrorCode.REQUEST_ASSIGNMENT_NOT_FOUND);
    }

    if (request.status !== 'pending') {
      throw new AppConflictException(
        ErrorCode.REQUEST_ASSIGNMENT_ALREADY_REVIEWED,
      );
    }

    let result;
    let affectedAuthorizationUserIds: string[] = [];

    if (action === 'approved') {
      const approved = await this.prisma.$transaction(async (tx) => {
        // Resolve the active ecclesiastical year first so the slot check
        // can scope its count to the current year and exclude designated directors.
        const ecclesiasticalYearId =
          await this.getActiveEcclesiasticalYearId(tx);

        // Re-validate role limits/exclusivity at approval time in case section
        // leadership changed after the request was created.
        await this.validateRoleSlotForRequest(
          request.club_section_id,
          request.role_id,
          { client: tx, includePendingRequests: false, ecclesiasticalYearId },
        );

        // Re-evaluate eligibility: GM status may have changed since the request.
        await this.roleEligibility.assertAssignment({
          userId: request.user_id,
          roleName: request.role.role_name,
          clubSectionId: request.club_section_id,
          db: tx,
        });

        // A dependent needs verified guardian consent before any active role.
        await assertAssignmentActivationAllowed(tx, request.user_id);

        // Same rule as post-registration: a user cannot hold two memberships of
        // the same club type. Only the `member` role is a membership; leadership
        // roles are not affected.
        if (request.role.role_name === ClubRole.MEMBER) {
          await this.assertNoDuplicateMembership(
            tx,
            request.user_id,
            request.club_section_id,
          );
        }

        // Create the club_role_assignment
        const assignment = await tx.club_role_assignments.create({
          data: {
            user_id: request.user_id,
            role_id: request.role_id,
            club_section_id: request.club_section_id,
            ecclesiastical_year_id: ecclesiasticalYearId,
            start_date: businessToday(),
            active: true,
            status: 'active',
          },
          select: { user_id: true },
        });

        // Update the request status
        const updated = await tx.role_assignment_requests.update({
          where: { request_id: requestId },
          data: {
            status: 'approved',
            approved_by: approverId,
            comment,
            reviewed_at: new Date(),
          },
          include: {
            user: {
              select: {
                user_id: true,
                name: true,
                paternal_last_name: true,
              },
            },
            role: { select: { role_id: true, role_name: true } },
            requester: {
              select: {
                user_id: true,
                name: true,
                paternal_last_name: true,
              },
            },
            approver: {
              select: {
                user_id: true,
                name: true,
                paternal_last_name: true,
              },
            },
            club_section: {
              include: { club_types: { select: { name: true } } },
            },
          },
        });

        this.logger.log(
          `Role assignment approved: user ${request.user_id} assigned role ${request.role_id} in section ${request.club_section_id}`,
        );

        return { updated, userId: assignment.user_id };
      });
      result = approved.updated;
      affectedAuthorizationUserIds = [approved.userId];
    } else {
      // Rejected
      result = await this.prisma.role_assignment_requests.update({
        where: { request_id: requestId },
        data: {
          status: 'rejected',
          approved_by: approverId,
          comment,
          reviewed_at: new Date(),
        },
        include: {
          user: {
            select: {
              user_id: true,
              name: true,
              paternal_last_name: true,
            },
          },
          role: { select: { role_id: true, role_name: true } },
          requester: {
            select: {
              user_id: true,
              name: true,
              paternal_last_name: true,
            },
          },
          approver: {
            select: {
              user_id: true,
              name: true,
              paternal_last_name: true,
            },
          },
          club_section: {
            include: { club_types: { select: { name: true } } },
          },
        },
      });
    }

    await Promise.all(
      affectedAuthorizationUserIds.map((userId) =>
        this.authorizationContext.invalidateUserAuthorizationCache(userId),
      ),
    );

    // Notify the requester and the target user about the decision
    try {
      const roleName = clubRoleLabel(request.role.role_name);
      const title = action === 'approved' ? 'Rol aprobado' : 'Rol rechazado';
      const body =
        action === 'approved'
          ? `La asignación del rol ${roleName} fue aprobada`
          : `La asignación del rol ${roleName} fue rechazada${comment ? ': ' + comment : '.'}`;
      const notifData = { type: 'assignment', entity_id: requestId, action };

      const assignmentSource = `requests:assignment_${action}`;

      // Notify the requester (assistant-lf or whoever requested)
      void this.notifications.notifySafe(
        request.requested_by,
        title,
        body,
        notifData,
        assignmentSource,
      );

      // Notify the target user (the person being assigned)
      if (request.user_id !== request.requested_by) {
        void this.notifications.notifySafe(
          request.user_id,
          title,
          body,
          notifData,
          assignmentSource,
        );
      }
    } catch (error: unknown) {
      this.logger.warn(
        `Notification failed for assignment review ${requestId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    return result;
  }

  /** `where` of the assignment list for one actor (shared with the count). */
  private async buildAssignmentListWhere(filters: {
    actorId: string;
    status?: string;
    sectionId?: number;
  }): Promise<Prisma.role_assignment_requestsWhereInput> {
    const scope = await this.actorSectionScope.resolve(
      filters.actorId,
      REQUESTS_READ_SCOPE,
    );
    // Own requests (as target or requester) plus those of sections in scope.
    const visibility: Prisma.role_assignment_requestsWhereInput = scope.all
      ? {}
      : {
          OR: [
            { user_id: filters.actorId },
            { requested_by: filters.actorId },
            ...(isActorSectionScopeEmpty(scope)
              ? []
              : [{ club_section: clubSectionScopeWhere(scope) }]),
          ],
        };

    return {
      ...visibility,
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.sectionId ? { club_section_id: filters.sectionId } : {}),
    };
  }

  /**
   * Pending transfers and role assignments the actor sees in the two lists
   * (READ scope, same `where` as `getTransferRequests` /
   * `getAssignmentRequests` with `status=pending`).
   */
  async countPendingVisible(
    actorId: string,
  ): Promise<{ transfers: number; role_assignments: number }> {
    const [transferWhere, assignmentWhere] = await Promise.all([
      this.buildTransferListWhere({ userId: actorId, status: 'pending' }),
      this.buildAssignmentListWhere({ actorId, status: 'pending' }),
    ]);
    const [transfers, role_assignments] = await Promise.all([
      this.prisma.club_transfer_requests.count({
        where: transferWhere,
      }),
      this.prisma.role_assignment_requests.count({ where: assignmentWhere }),
    ]);
    return { transfers, role_assignments };
  }

  /**
   * Oldest pending item of each list, from the same `where` as
   * `countPendingVisible` (one aggregate per queue, no rows listed).
   */
  async oldestPendingVisible(
    actorId: string,
  ): Promise<{ transfers: Date | null; role_assignments: Date | null }> {
    const [transferWhere, assignmentWhere] = await Promise.all([
      this.buildTransferListWhere({ userId: actorId, status: 'pending' }),
      this.buildAssignmentListWhere({ actorId, status: 'pending' }),
    ]);
    const [transfers, assignments] = await Promise.all([
      this.prisma.club_transfer_requests.aggregate({
        where: transferWhere,
        _min: { created_at: true },
      }),
      this.prisma.role_assignment_requests.aggregate({
        where: assignmentWhere,
        _min: { created_at: true },
      }),
    ]);
    return {
      transfers: transfers._min.created_at,
      role_assignments: assignments._min.created_at,
    };
  }

  async getAssignmentRequests(filters: {
    actorId: string;
    status?: string;
    sectionId?: number;
  }) {
    const where = await this.buildAssignmentListWhere(filters);

    return this.prisma.role_assignment_requests.findMany({
      where,
      include: {
        user: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
          },
        },
        role: { select: { role_id: true, role_name: true } },
        requester: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
          },
        },
        approver: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
          },
        },
        club_section: {
          include: {
            club_types: { select: { name: true } },
            clubs: { select: { name: true } },
          },
        },
      },
      orderBy: { created_at: 'desc' },
    });
  }

  async getAssignmentRequest(requestId: string, viewerId: string) {
    const request = await this.prisma.role_assignment_requests.findUnique({
      where: { request_id: requestId },
      include: {
        user: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
          },
        },
        role: { select: { role_id: true, role_name: true } },
        requester: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
          },
        },
        approver: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
          },
        },
        club_section: {
          include: {
            club_types: { select: { name: true } },
            clubs: { select: { name: true } },
          },
        },
      },
    });

    const isParty =
      request?.user_id === viewerId || request?.requested_by === viewerId;
    if (
      !request ||
      (!isParty &&
        !(await this.canActOnSection(
          viewerId,
          request.club_section_id,
          REQUESTS_READ_SCOPE,
        )))
    ) {
      throw new AppNotFoundException(ErrorCode.REQUEST_ASSIGNMENT_NOT_FOUND);
    }

    return request;
  }

  // ========================================
  // HELPERS
  // ========================================

  private async validateRoleSlotForRequest(
    sectionId: number,
    roleId: string,
    options: {
      client?: PrismaService | Prisma.TransactionClient;
      includePendingRequests?: boolean;
      ecclesiasticalYearId: number;
    },
  ): Promise<void> {
    const client = options.client ?? this.prisma;
    const role = await client.roles.findUnique({
      where: { role_id: roleId },
      select: { role_name: true },
    });

    if (!role) return;

    const roleName = role.role_name.toLowerCase();
    const slotLimit = await client.role_slot_limits.findUnique({
      where: { role_id: roleId },
    });
    const maxPerSection = this.getEffectiveMaxPerSection(
      roleName,
      slotLimit?.max_per_section,
    );

    if (maxPerSection != null) {
      // Count current active assignments (scope to year + status='active' to
      // avoid counting designated directors from N+1 or prior-year directors).
      const currentCount = await client.club_role_assignments.count({
        where: {
          club_section_id: sectionId,
          role_id: roleId,
          active: true,
          status: 'active',
          ecclesiastical_year_id: options.ecclesiasticalYearId,
        },
      });

      // Also count pending requests for same role+section
      const pendingCount = options.includePendingRequests
        ? await client.role_assignment_requests.count({
            where: {
              club_section_id: sectionId,
              role_id: roleId,
              status: 'pending',
            },
          })
        : 0;

      if (currentCount + pendingCount >= maxPerSection) {
        throw new AppConflictException(
          ErrorCode.REQUEST_ROLE_SLOT_LIMIT_REACHED,
        );
      }
    }

    await this.validateRoleExclusivityForRequest(
      client,
      sectionId,
      roleName,
      options.ecclesiasticalYearId,
    );
  }

  private async validateRoleExclusivityForRequest(
    client: PrismaService | Prisma.TransactionClient,
    sectionId: number,
    roleName: string,
    ecclesiasticalYearId: number,
  ): Promise<void> {
    const conflictingRoleNames =
      roleName === ClubRole.SECRETARY || roleName === ClubRole.TREASURER
        ? [ClubRole.SECRETARY_TREASURER]
        : roleName === ClubRole.SECRETARY_TREASURER
          ? [ClubRole.SECRETARY, ClubRole.TREASURER]
          : [];

    if (conflictingRoleNames.length === 0) return;

    const conflictingRoles = await client.roles.findMany({
      where: { role_name: { in: conflictingRoleNames }, active: true },
      select: { role_id: true },
    });

    if (conflictingRoles.length === 0) return;

    const existingConflict = await client.club_role_assignments.findFirst({
      where: {
        club_section_id: sectionId,
        role_id: { in: conflictingRoles.map((item) => item.role_id) },
        active: true,
        status: 'active',
        ecclesiastical_year_id: ecclesiasticalYearId,
      },
    });

    if (existingConflict) {
      throw new AppConflictException(ErrorCode.CLUB_ROLE_EXCLUSIVE_CONFLICT);
    }
  }

  private getEffectiveMaxPerSection(
    roleName: string,
    configuredMax: number | null | undefined,
  ): number | null {
    return (
      configuredMax ??
      RequestsService.CANONICAL_ROLE_SLOT_LIMITS_BY_NAME[roleName] ??
      null
    );
  }

  private async getActiveEcclesiasticalYearId(
    tx?: Parameters<Parameters<PrismaService['$transaction']>[0]>[0],
  ): Promise<number> {
    const prisma = tx ?? this.prisma;
    const today = businessToday();
    const currentYear = await prisma.ecclesiastical_years.findFirst({
      where: {
        start_date: { lte: today },
        end_date: { gte: today },
      },
      select: { year_id: true },
    });

    if (!currentYear) {
      throw new AppBadRequestException(ErrorCode.REQUEST_NO_ACTIVE_YEAR);
    }

    return currentYear.year_id;
  }
}
