import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CountryAgePolicyService } from '../common/age/country-age-policy.service';
import { ageToday } from '../common/age/age.util';
import { MembershipRequestsService } from '../membership-requests/membership-requests.service';
import { CompleteClubSelectionDto } from './dto/complete-club-selection.dto';
import { CompleteGuardianOnlyDto } from './dto/complete-guardian-only.dto';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import {
  ClassAssignmentResolverService,
  ClassResolutionYear,
} from '../common/services/class-assignment-resolver.service';
import {
  AppBadRequestException,
  AppConflictException,
  AppException,
  AppInternalServerErrorException,
  AppUnprocessableEntityException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { ClubRoleEligibilityService } from '../club-role-eligibility/club-role-eligibility.service';
import { ActingForCache } from '../auth/acting-for/acting-for.cache';
import { PostRegistrationRowService } from '../common/services/post-registration-row.service';
import { ClubRole } from '../common/authorization/roles';
import type { OnboardingMode } from '../common/authorization/onboarding-mode';
import { OnboardingModeService } from './onboarding/onboarding-mode.service';
import { businessToday } from '../common/clock/business-today';

export type PostRegistrationActorContext = {
  actorUserId: string;
  isOwner: boolean;
};

type ClubInstanceField = 'club_section_id';

type ResolvedClubSection = {
  club_section_id: number;
  club_type_id: number;
  /** Territory of the section's club: the source of truth for the user's geo. */
  country_id: number;
  union_id: number;
  local_field_id: number;
};

type ResolvedMemberAssignment = {
  assignment_id: string;
  user_id: string;
  club_section_id: number | null;
  active: boolean;
  status: string | null;
};

type ResolveMemberAssignmentResult = {
  assignment: ResolvedMemberAssignment;
  shouldNotifyReviewers: boolean;
};

const ASSIGNMENT_SELECT = {
  assignment_id: true,
  user_id: true,
  club_section_id: true,
  active: true,
  status: true,
} satisfies Prisma.club_role_assignmentsSelect;

@Injectable()
export class PostRegistrationService {
  private readonly logger = new Logger(PostRegistrationService.name);

  constructor(
    private prisma: PrismaService,
    private countryAgePolicy: CountryAgePolicyService,
    private classAssignmentResolver: ClassAssignmentResolverService,
    private membershipRequestsService: MembershipRequestsService,
    private authorizationContext: AuthorizationContextService,
    private roleEligibility: ClubRoleEligibilityService,
    private actingForCache: ActingForCache,
    private postRegistrationRow: PostRegistrationRowService,
    private onboardingMode: OnboardingModeService,
  ) {}

  async getStatus(
    userId: string,
    actor: PostRegistrationActorContext = this.createOwnerContext(userId),
  ) {
    // Users created outside register (seeds, legacy, admin) have no row yet:
    // start them from "nothing completed". Only a missing/deactivated user is
    // "not initiated".
    let userPr = await this.postRegistrationRow.ensure(userId);

    if (!userPr) {
      throw new AppBadRequestException(ErrorCode.POST_REG_NOT_INITIATED);
    }

    // The mode is derived on every read (never stored). A club-exempt user
    // whose two steps are done but whose `complete` is still false (restored
    // session, admin override, older client) is healed here.
    const mode = await this.onboardingMode.resolveMode(userId);
    if (await this.onboardingMode.reconcile(userId, mode)) {
      userPr = (await this.postRegistrationRow.ensure(userId)) ?? userPr;
    }

    const nextStep = this.nextStepFor(mode, userPr);

    const response = {
      status: 'success',
      data: {
        complete: userPr.complete,
        steps: {
          profilePicture: userPr.profile_picture_complete,
          personalInfo: userPr.personal_info_complete,
          clubSelection: userPr.club_selection_complete,
        },
        nextStep,
        dateCompleted: userPr.date_completed,
        onboarding_mode: mode,
      },
    };

    if (actor.isOwner) {
      return response;
    }

    return {
      status: 'success',
      data: {
        complete: response.data.complete,
        steps: response.data.steps,
        dateCompleted: response.data.dateCompleted,
        onboarding_mode: mode,
      },
    };
  }

  /**
   * `club`: photo -> personal info -> club selection. `club_exempt`: photo ->
   * personal info -> null (club selection is never offered). `panel_only`:
   * null. Step 3 and the guardian-only exit stay callable in every mode.
   */
  private nextStepFor(
    mode: OnboardingMode,
    row: {
      profile_picture_complete: boolean;
      personal_info_complete: boolean;
      club_selection_complete: boolean;
    },
  ): string | null {
    if (mode === 'panel_only') {
      return null;
    }
    if (!row.profile_picture_complete) {
      return 'profilePicture';
    }
    if (!row.personal_info_complete) {
      return 'personalInfo';
    }
    if (mode === 'club' && !row.club_selection_complete) {
      return 'clubSelection';
    }
    return null;
  }

  /**
   * After step 1 or 2 (also the admin override, which runs through the same
   * methods): a club-exempt user with both steps done completes. Never throws.
   */
  private async reconcileAfterStep(userId: string): Promise<void> {
    try {
      const mode = await this.onboardingMode.resolveMode(userId);
      await this.onboardingMode.reconcile(userId, mode);
    } catch (error) {
      this.logger.warn(
        `Could not reconcile post-registration after a step for ${userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async getPhotoStatus(userId: string) {
    const user = await this.prisma.users.findUnique({
      where: { user_id: userId },
      select: { user_image: true },
    });

    return {
      has_photo: !!user?.user_image,
    };
  }

  async completeStep1(
    userId: string,
    actor: PostRegistrationActorContext = this.createOwnerContext(userId),
  ) {
    try {
      // Verificar que el usuario tenga foto
      const user = await this.prisma.users.findUnique({
        where: { user_id: userId },
        select: { user_image: true },
      });

      if (!user?.user_image) {
        throw new AppBadRequestException(ErrorCode.POST_REG_PHOTO_REQUIRED);
      }

      await this.requireRow(userId);
      await this.prisma.users_pr.update({
        where: { user_id: userId },
        data: { profile_picture_complete: true },
      });

      this.logger.log(`Step 1 (profile picture) completed for user ${userId}`);
      await this.reconcileAfterStep(userId);

      return actor.isOwner
        ? {
            status: 'success',
            message: 'Paso 1 completado: Foto de perfil',
          }
        : {
            status: 'success',
            message: 'Paso 1 completado',
          };
    } catch (error) {
      throw this.sanitizeAdministrativeValidationError(
        error,
        actor,
        'No se puede completar el paso 1 para este usuario',
      );
    }
  }

  async completeStep2(
    userId: string,
    actor: PostRegistrationActorContext = this.createOwnerContext(userId),
  ) {
    try {
      // Validar que tenga info personal completa
      const user = await this.prisma.users.findUnique({
        where: { user_id: userId },
        select: {
          gender: true,
          birthday: true,
          baptism: true,
        },
      });

      if (!user) {
        throw new AppBadRequestException(ErrorCode.POST_REG_USER_NOT_FOUND);
      }

      if (!user.gender || !user.birthday || user.baptism === null) {
        throw new AppBadRequestException(
          ErrorCode.POST_REG_PERSONAL_INFO_INCOMPLETE,
        );
      }

      // Validar contactos de emergencia (al menos 1)
      const contactsCount = await this.prisma.emergency_contacts.count({
        where: {
          owner_id: userId,
          active: true,
        },
      });

      if (contactsCount === 0) {
        throw new AppBadRequestException(
          ErrorCode.POST_REG_EMERGENCY_CONTACT_REQUIRED,
        );
      }

      await this.requireRow(userId);
      await this.prisma.users_pr.update({
        where: { user_id: userId },
        data: { personal_info_complete: true },
      });

      this.logger.log(`Step 2 (personal info) completed for user ${userId}`);
      await this.reconcileAfterStep(userId);

      return actor.isOwner
        ? {
            status: 'success',
            message: 'Paso 2 completado: Información personal',
          }
        : {
            status: 'success',
            message: 'Paso 2 completado',
          };
    } catch (error) {
      throw this.sanitizeAdministrativeValidationError(
        error,
        actor,
        'No se puede completar el paso 2 para este usuario',
      );
    }
  }

  async completeStep3(
    userId: string,
    dto: CompleteClubSelectionDto,
    actor: PostRegistrationActorContext = this.createOwnerContext(userId),
  ) {
    try {
      const completion = await this.prisma.$transaction(async (tx) => {
        await this.requireRow(userId, tx);
        const now = new Date();
        const currentYear = await this.resolveActiveEcclesiasticalYear(tx, now);
        const memberRoleId = await this.resolveMemberRoleId(tx);
        const clubInstanceField: ClubInstanceField = 'club_section_id';

        const selectedClub = await this.resolveSelectedClub(tx, dto);
        const existingRole = await this.findActiveRoleInSection(tx, {
          userId,
          clubSectionId: dto.club_section_id,
        });
        // The age limit is for people joining as members. Leaders are adults
        // in an AV/CQ section: their active role already places them there.
        if (!existingRole) {
          await this.classAssignmentResolver.assertAgeWithinClubTypeRange(tx, {
            userId,
            clubTypeId: selectedClub.club_type_id,
            currentYear,
          });
        }
        const resolvedClassId =
          await this.classAssignmentResolver.resolveClassIdForUserClubType(tx, {
            userId,
            requestedClassId: dto.class_id,
            clubTypeId: selectedClub.club_type_id,
            currentYear,
          });

        const authorityUser = await tx.users.update({
          where: { user_id: userId },
          data: {
            country_id: selectedClub.country_id,
            union_id: selectedClub.union_id,
            local_field_id: selectedClub.local_field_id,
          },
          select: { user_id: true },
        });

        const membershipRequest: ResolveMemberAssignmentResult = existingRole
          ? { assignment: existingRole, shouldNotifyReviewers: false }
          : await this.resolveMemberAssignment(tx, {
              userId,
              roleId: memberRoleId,
              clubInstanceField,
              clubInstanceId: dto.club_section_id,
              ecclesiasticalYearId: currentYear.year_id,
              assignmentStartDate: currentYear.start_date,
            });

        // A leader studying Guía Mayor keeps that class: only one regular class
        // can be active per year, and the club's class would switch it off.
        const guideMajorInProgress = existingRole
          ? await tx.enrollments.findFirst({
              where: {
                user_id: userId,
                ecclesiastical_year_id: currentYear.year_id,
                active: true,
                cross_type_enrollment: false,
                record_kind: 'OPERATIONAL',
                classes: { asset_code: 'GM-01' },
              },
              select: { class_id: true },
            })
          : null;
        const enrolledClassId =
          guideMajorInProgress?.class_id ?? resolvedClassId;

        if (!guideMajorInProgress) {
          await tx.enrollments.updateMany({
            where: {
              user_id: userId,
              ecclesiastical_year_id: currentYear.year_id,
              active: true,
              cross_type_enrollment: false,
              // Imported certificates are permanent records and must stay
              // active (enrollments_historical_certificate_shape).
              record_kind: { not: 'HISTORICAL_CERTIFICATE' },
              NOT: { class_id: resolvedClassId },
            },
            data: {
              active: false,
            },
          });

          await this.resolveOperationalEnrollment(tx, {
            userId,
            classId: resolvedClassId,
            ecclesiasticalYearId: currentYear.year_id,
          });
        }

        await tx.users_pr.update({
          where: { user_id: userId },
          data: {
            club_selection_complete: true,
            complete: true,
            date_completed: now,
          },
        });

        this.logger.log(
          `Step 3 (club selection) completed for user ${userId} - Post-registration COMPLETE`,
        );

        const response = {
          status: 'success',
          message: 'Post-registro completado exitosamente',
          data: {
            clubSectionId: dto.club_section_id,
            classId: enrolledClassId,
            ecclesiasticalYear: currentYear.year_id,
          },
        };

        if (actor.isOwner) {
          return {
            response,
            membershipRequest,
            affectedAuthorizationUserId: authorityUser.user_id,
          };
        }

        return {
          response: {
            status: 'success',
            message: 'Paso 3 completado',
          },
          membershipRequest,
          affectedAuthorizationUserId: authorityUser.user_id,
        };
      });

      await this.authorizationContext.invalidateUserAuthorizationCache(
        completion.affectedAuthorizationUserId,
      );
      // The principal kind reads `users_pr.complete` (unknown-age restriction):
      // re-resolve it on the next request. Never throws.
      await this.actingForCache.bump(userId);

      if (completion.membershipRequest.shouldNotifyReviewers) {
        await this.membershipRequestsService.notifyNewRequestCreated({
          userId,
          clubSectionId:
            completion.membershipRequest.assignment.club_section_id ??
            dto.club_section_id,
          assignmentId: completion.membershipRequest.assignment.assignment_id,
        });
      }

      return completion.response;
    } catch (error) {
      throw this.sanitizeAdministrativeValidationError(
        error,
        actor,
        'No se puede completar el paso 3 para este usuario',
      );
    }
  }

  /**
   * "Solo soy tutor de menores": an adult guardian closes their own
   * post-registration without joining a club. Owner only (the controller
   * route has no @ActingScope, so a guardian acting for a dependent is denied
   * before reaching here). No dependent has to exist yet.
   */
  async completeGuardianOnly(
    userId: string,
    dto: CompleteGuardianOnlyDto,
    actor: PostRegistrationActorContext = this.createOwnerContext(userId),
  ) {
    // Third parties (admins) never close this exit on someone else's behalf.
    if (!actor.isOwner) {
      throw new AppBadRequestException(ErrorCode.POST_REG_NOT_INITIATED);
    }

    const user = await this.prisma.users.findUnique({
      where: { user_id: userId },
      select: {
        birthday: true,
        country_id: true,
        account: { select: { id: true }, take: 1 },
      },
    });

    // Only a person with their own login (Better Auth account) can be a
    // guardian; a dependent (no account) can never take this exit.
    if (!user || user.account.length === 0 || !user.birthday) {
      throw new AppUnprocessableEntityException(
        ErrorCode.POST_REG_GUARDIAN_ONLY_REQUIRES_ADULT,
      );
    }

    const policy = await this.countryAgePolicy.getPolicy(
      dto.country_id ?? user.country_id,
    );
    if (ageToday(user.birthday, policy.timeZone) < policy.ageOfMajority) {
      throw new AppUnprocessableEntityException(
        ErrorCode.POST_REG_GUARDIAN_ONLY_REQUIRES_ADULT,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await this.requireRow(userId, tx);

      const geo: Prisma.usersUncheckedUpdateInput = {};
      if (dto.country_id !== undefined) geo.country_id = dto.country_id;
      if (dto.union_id !== undefined) geo.union_id = dto.union_id;
      if (dto.local_field_id !== undefined) {
        geo.local_field_id = dto.local_field_id;
      }
      if (Object.keys(geo).length > 0) {
        await tx.users.update({ where: { user_id: userId }, data: geo });
      }

      await tx.users_pr.update({
        where: { user_id: userId },
        data: {
          club_selection_complete: true,
          complete: true,
          date_completed: new Date(),
        },
      });
    });

    await this.authorizationContext.invalidateUserAuthorizationCache(userId);
    await this.actingForCache.bump(userId);

    this.logger.log(
      `Guardian-only exit completed for user ${userId} - Post-registration COMPLETE`,
    );

    return {
      status: 'success',
      message: 'Post-registro completado',
      data: { mode: 'guardian_only' },
    };
  }

  async cancelPendingMembershipRequest(
    userId: string,
    actor: PostRegistrationActorContext = this.createOwnerContext(userId),
  ) {
    try {
      // cancelPendingForUser resets the users_pr row with a plain update.
      await this.requireRow(userId);
      // A club-exempt registration never depended on the club: keep `complete`.
      const preserveCompletion =
        (await this.onboardingMode.resolveModeWithoutPending(userId)) ===
        'club_exempt';
      await this.membershipRequestsService.cancelPendingForUser(
        userId,
        actor.actorUserId,
        { preserveCompletion },
      );

      return actor.isOwner
        ? {
            status: 'success',
            message:
              'Solicitud de membresía cancelada. Puedes elegir club y sección nuevamente.',
          }
        : {
            status: 'success',
            message: 'Solicitud de membresía cancelada',
          };
    } catch (error) {
      throw this.sanitizeAdministrativeValidationError(
        error,
        actor,
        'No se puede cancelar la solicitud de membresía para este usuario',
      );
    }
  }

  private async resolveActiveEcclesiasticalYear(
    tx: Prisma.TransactionClient,
    at: Date,
  ): Promise<ClassResolutionYear> {
    const today = businessToday(at);
    const currentYear = await tx.ecclesiastical_years.findFirst({
      where: {
        start_date: { lte: today },
        end_date: { gte: today },
      },
      select: {
        year_id: true,
        start_date: true,
      },
    });

    if (!currentYear) {
      throw new AppInternalServerErrorException(
        ErrorCode.POST_REG_NO_ACTIVE_YEAR,
      );
    }

    return currentYear;
  }

  private async resolveMemberRoleId(
    tx: Prisma.TransactionClient,
  ): Promise<string> {
    const memberRole = await tx.roles.findFirst({
      where: {
        role_name: ClubRole.MEMBER,
        role_category: 'CLUB',
      },
      select: {
        role_id: true,
      },
    });

    if (!memberRole) {
      throw new AppInternalServerErrorException(
        ErrorCode.POST_REG_MEMBER_ROLE_NOT_FOUND,
      );
    }

    return memberRole.role_id;
  }

  private async resolveSelectedClub(
    tx: Prisma.TransactionClient,
    dto: CompleteClubSelectionDto,
  ): Promise<ResolvedClubSection> {
    const section = await tx.club_sections.findUnique({
      where: { club_section_id: dto.club_section_id },
      select: {
        club_section_id: true,
        club_type_id: true,
        clubs: {
          select: {
            local_field_id: true,
            local_fields: {
              select: {
                union_id: true,
                unions: { select: { country_id: true } },
              },
            },
          },
        },
      },
    });

    const localField = section?.clubs?.local_fields;
    if (!section || !section.clubs || !localField) {
      throw new AppBadRequestException(ErrorCode.POST_REG_CLUB_NOT_FOUND);
    }

    const resolved: ResolvedClubSection = {
      club_section_id: section.club_section_id,
      club_type_id: section.club_type_id,
      country_id: localField.unions.country_id,
      union_id: localField.union_id,
      local_field_id: section.clubs.local_field_id,
    };

    // The body values are optional and only checked: the user's country,
    // union and local field always come from the chosen section.
    if (
      (dto.country_id != null && dto.country_id !== resolved.country_id) ||
      (dto.union_id != null && dto.union_id !== resolved.union_id) ||
      (dto.local_field_id != null &&
        dto.local_field_id !== resolved.local_field_id)
    ) {
      throw new AppBadRequestException(
        ErrorCode.POST_REG_CLUB_LOCATION_MISMATCH,
      );
    }

    return resolved;
  }

  /**
   * A user who already holds an ACTIVE role in the selected section (e.g. a
   * director created by a seed or by an admin, who never went through
   * post-registration) has already joined that club: the existing role
   * satisfies the club selection. No member request is created and nobody is
   * notified. Choosing another section of the same club type still conflicts
   * in `resolveMemberAssignment`.
   */
  private findActiveRoleInSection(
    tx: Prisma.TransactionClient,
    params: { userId: string; clubSectionId: number },
  ) {
    return tx.club_role_assignments.findFirst({
      where: {
        user_id: params.userId,
        active: true,
        status: 'active',
        club_section_id: params.clubSectionId,
      },
      select: ASSIGNMENT_SELECT,
      orderBy: { start_date: 'desc' },
    });
  }

  private async resolveMemberAssignment(
    tx: Prisma.TransactionClient,
    params: {
      userId: string;
      roleId: string;
      clubInstanceField: ClubInstanceField;
      clubInstanceId: number;
      ecclesiasticalYearId: number;
      assignmentStartDate: Date;
    },
  ): Promise<ResolveMemberAssignmentResult> {
    // --- Multi-club same-type validation ---
    const targetSection = await tx.club_sections.findUnique({
      where: { club_section_id: params.clubInstanceId },
      select: { club_type_id: true },
    });

    if (!targetSection) {
      throw new AppBadRequestException(ErrorCode.POST_REG_CLUB_NOT_FOUND);
    }

    const currentAssignmentIdentity = {
      role_id: params.roleId,
      ecclesiastical_year_id: params.ecclesiasticalYearId,
      [params.clubInstanceField]: params.clubInstanceId,
      start_date: params.assignmentStartDate,
    };

    const existingConflictingMembership =
      await tx.club_role_assignments.findFirst({
        where: {
          user_id: params.userId,
          active: true,
          OR: [
            { status: 'pending' },
            {
              status: 'active',
              club_sections: {
                club_type_id: targetSection.club_type_id,
              },
            },
          ],
          NOT: currentAssignmentIdentity,
        },
      });

    if (existingConflictingMembership) {
      throw new AppConflictException(ErrorCode.POST_REG_DUPLICATE_MEMBERSHIP);
    }

    // --- Role eligibility (rule 3: GM-eligible user cannot be a member of AV/CQ) ---
    await this.roleEligibility.assertAssignment({
      userId: params.userId,
      roleName: ClubRole.MEMBER,
      clubSectionId: params.clubInstanceId,
      db: tx,
    });

    // --- Create or reactivate assignment with pending status ---
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 8);

    const where: Prisma.club_role_assignmentsWhereInput = {
      user_id: params.userId,
      ...currentAssignmentIdentity,
    };

    const existingAssignment = await tx.club_role_assignments.findFirst({
      where,
      select: ASSIGNMENT_SELECT,
    });

    if (existingAssignment) {
      if (
        !existingAssignment.active ||
        existingAssignment.status !== 'pending'
      ) {
        const updatedAssignment = await tx.club_role_assignments.update({
          where: {
            assignment_id: existingAssignment.assignment_id,
          },
          data: {
            active: true,
            status: 'pending',
            expires_at: expiresAt,
            end_date: null,
          },
          select: ASSIGNMENT_SELECT,
        });

        return {
          assignment: updatedAssignment,
          shouldNotifyReviewers: true,
        };
      }

      return {
        assignment: existingAssignment,
        shouldNotifyReviewers: false,
      };
    }

    try {
      const createdAssignment = await tx.club_role_assignments.create({
        data: {
          user_id: params.userId,
          role_id: params.roleId,
          [params.clubInstanceField]: params.clubInstanceId,
          ecclesiastical_year_id: params.ecclesiasticalYearId,
          start_date: params.assignmentStartDate,
          active: true,
          status: 'pending',
          expires_at: expiresAt,
        },
        select: ASSIGNMENT_SELECT,
      });

      return {
        assignment: createdAssignment,
        shouldNotifyReviewers: true,
      };
    } catch (error) {
      if (!this.isUniqueConstraintError(error)) {
        throw error;
      }

      const recoveredAssignment = await tx.club_role_assignments.findFirst({
        where,
        select: ASSIGNMENT_SELECT,
      });

      if (!recoveredAssignment) {
        throw new AppInternalServerErrorException(
          ErrorCode.POST_REG_ASSIGNMENT_FAILED,
        );
      }

      if (
        !recoveredAssignment.active ||
        recoveredAssignment.status !== 'pending'
      ) {
        const updatedRecoveredAssignment =
          await tx.club_role_assignments.update({
            where: {
              assignment_id: recoveredAssignment.assignment_id,
            },
            data: {
              active: true,
              status: 'pending',
              expires_at: expiresAt,
              end_date: null,
            },
            select: ASSIGNMENT_SELECT,
          });

        return {
          assignment: updatedRecoveredAssignment,
          shouldNotifyReviewers: true,
        };
      }

      return {
        assignment: recoveredAssignment,
        shouldNotifyReviewers: false,
      };
    }
  }

  private async resolveOperationalEnrollment(
    tx: Prisma.TransactionClient,
    params: {
      userId: string;
      classId: number;
      ecclesiasticalYearId: number;
    },
  ) {
    const enrollmentWhere = {
      user_id_class_id_ecclesiastical_year_id: {
        user_id: params.userId,
        class_id: params.classId,
        ecclesiastical_year_id: params.ecclesiasticalYearId,
      },
    };

    const existingEnrollment = await tx.enrollments.findUnique({
      where: enrollmentWhere,
      select: {
        enrollment_id: true,
        active: true,
        record_kind: true,
      },
    });

    if (existingEnrollment) {
      if (existingEnrollment.record_kind === 'HISTORICAL_CERTIFICATE') {
        throw new AppConflictException(ErrorCode.CLASS_ALREADY_ENROLLED);
      }

      if (!existingEnrollment.active) {
        await tx.enrollments.update({
          where: {
            enrollment_id: existingEnrollment.enrollment_id,
          },
          data: {
            active: true,
          },
        });
      }

      return;
    }

    await this.rejectSecondGuideMajor(tx, params);

    try {
      await tx.enrollments.create({
        data: {
          user_id: params.userId,
          class_id: params.classId,
          ecclesiastical_year_id: params.ecclesiasticalYearId,
        },
      });
    } catch (error) {
      if (!this.isUniqueConstraintError(error)) {
        throw error;
      }

      const recoveredEnrollment = await tx.enrollments.findUnique({
        where: enrollmentWhere,
        select: {
          enrollment_id: true,
        },
      });

      if (!recoveredEnrollment) {
        throw new AppInternalServerErrorException(
          ErrorCode.POST_REG_ENROLLMENT_FAILED,
        );
      }
    }
  }

  private async rejectSecondGuideMajor(
    tx: Prisma.TransactionClient,
    params: { userId: string; classId: number },
  ): Promise<void> {
    const target = await tx.classes.findUnique({
      where: { class_id: params.classId },
      select: { asset_code: true },
    });
    if (target?.asset_code !== 'GM-01') {
      return;
    }

    const other = await tx.enrollments.findFirst({
      where: {
        user_id: params.userId,
        class_id: params.classId,
      },
      select: { enrollment_id: true },
    });
    if (other) {
      throw new AppConflictException(ErrorCode.CLASS_ALREADY_ENROLLED);
    }
  }

  /**
   * Lazily creates the `users_pr` row for a user that never got one, so the
   * `update`s below cannot hit P2025. A missing or deactivated user keeps the
   * historical POST_REG_NOT_INITIATED.
   */
  private async requireRow(
    userId: string,
    db?: Prisma.TransactionClient,
  ): Promise<void> {
    const row = await this.postRegistrationRow.ensure(userId, db);
    if (!row) {
      throw new AppBadRequestException(ErrorCode.POST_REG_NOT_INITIATED);
    }
  }

  private isUniqueConstraintError(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: string }).code === 'P2002'
    );
  }

  private createOwnerContext(userId: string): PostRegistrationActorContext {
    return {
      actorUserId: userId,
      isOwner: true,
    };
  }

  private sanitizeAdministrativeValidationError(
    error: unknown,
    actor: PostRegistrationActorContext,
    _genericMessage: string,
  ): Error {
    // Owner always sees the real error (specific code or message)
    if (actor.isOwner) {
      return error as Error;
    }
    // Non-owner: hide specific validation details — return a generic AppException
    // that produces a 400 without exposing business logic
    if (error instanceof AppException) {
      return new AppBadRequestException(ErrorCode.POST_REG_NOT_INITIATED);
    }
    // Legacy fallback for any remaining plain NestJS exceptions
    if (
      error instanceof Error &&
      error.constructor.name.includes('Exception')
    ) {
      return new AppBadRequestException(ErrorCode.POST_REG_NOT_INITIATED);
    }
    // Unknown errors propagate as-is
    return error as Error;
  }
}
