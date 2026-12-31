import { Injectable, Logger } from '@nestjs/common';
import {
  COORDINATOR_GLOBAL_ROLE_NAMES,
  coordinatorScopeIncludesSection,
} from '../common/authorization/coordinator-section-scope';
import { ClubRole } from '../common/authorization/roles';
import { findActiveMemberSections } from '../common/authorization/active-member-sections';
import { getAuditActingFor } from '../audit-logs/audit-request-context';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { GUARDIAN_LINKED_SOURCE } from './guardian-security-notifications.service';
import { ACTIVE_USER_GUARDIAN } from './guardianship-queries';

export type DependentEvidenceKind =
  'class_section' | 'honor' | 'honor_requirement';

export interface DependentEvidenceUploadedInput {
  /** Whose evidence it is. */
  dependentUserId: string;
  kind: DependentEvidenceKind;
  /** Optional human label (class / honor name) for the body. */
  entityLabel?: string;
  /** Who uploaded, when known; that person is never notified about themself. */
  actorUserId?: string;
}

const KIND_TEXT: Record<DependentEvidenceKind, string> = {
  class_section: 'de una clase',
  honor: 'de una especialidad',
  honor_requirement: 'de un requisito de especialidad',
};

export const EVIDENCE_UPLOADED_SOURCE = 'family:evidence_uploaded';
export const CONSENT_VERIFIED_SOURCE = 'family:consent_verified';

export const CONSENT_FORM_UPLOADED_SOURCE = 'family:consent_form_uploaded';
export const CONSENT_RETURNED_SOURCE = 'family:consent_returned';

/** Club roles that verify consent forms (same set as new-request notices). */
const CONSENT_REVIEWER_CLUB_ROLES = [
  ClubRole.DIRECTOR,
  ClubRole.DEPUTY_DIRECTOR,
  ClubRole.SECRETARY,
  ClubRole.SECRETARY_TREASURER,
];

export interface DependentConsentReturnedInput {
  dependentUserId: string;
  /** Why the signed form was returned; shown to the guardians. */
  reason: string;
  /** The reviewer; never notified about their own action. */
  reviewerUserId: string;
}

export interface DependentConsentVerifiedInput {
  dependentUserId: string;
  /** The director who verified; never notified about their own action. */
  verifierUserId: string;
}

/**
 * Tells a dependent's guardians that evidence was uploaded FOR the child.
 *
 * A guardian acting for the child is the one uploading, so this is a no-op in
 * that case (nobody needs to be told about their own action); the same goes for
 * a supervised teen's own uploads. A child's linked device (3b) and staff
 * uploads DO notify every verified guardian, after each successful upload. It
 * is one-way and informational: there is no chat or messaging between users,
 * ever.
 */
@Injectable()
export class GuardianNotificationsService {
  private readonly logger = new Logger(GuardianNotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * Best effort: it never throws, so a notification problem cannot fail an
   * upload that already succeeded. Call it AFTER the upload committed.
   */
  async onDependentEvidenceUploaded(
    input: DependentEvidenceUploadedInput,
  ): Promise<void> {
    try {
      // A guardian acting for this very child already knows, and a supervised
      // teen's own uploads are covered by the guardian summary, not by a push
      // (Phase 3a, P3-A11). Both set the audit subject to the child.
      //
      // A LINKED DEVICE also sets the subject to the child, but it is the one
      // case where the guardian does NOT know: every successful device upload
      // notifies every verified guardian (Phase 3b, FP3-47). So the check is on
      // the principal KIND, never on the subject alone.
      const acting = getAuditActingFor();
      if (
        acting?.subjectUserId === input.dependentUserId &&
        (acting.kind === 'guardian_acting' || acting.kind === 'supervised_user')
      ) {
        return;
      }

      const dependent = await this.prisma.users.findFirst({
        where: {
          user_id: input.dependentUserId,
          active: true,
          // An account is allowed (a linked teen has one): the profile is what
          // makes the user someone's dependent.
          dependent_profile: { is: { frozen_at: null, purged_at: null } },
        },
        select: {
          name: true,
          guardianships_as_dependent: {
            // VERIFIED only (ruling 3): a pending link, e.g. a stranger holding
            // a leaked code, grants no notices until the director verifies.
            where: { ...ACTIVE_USER_GUARDIAN, consent_status: 'verified' },
            select: { guardian_user_id: true },
          },
        },
      });
      if (!dependent) {
        return; // not a dependent (or frozen / purged / inactive)
      }

      const recipients = [
        ...new Set(
          dependent.guardianships_as_dependent
            .map((row) => row.guardian_user_id)
            .filter(
              (id): id is string => id !== null && id !== input.actorUserId,
            ),
        ),
      ];
      if (recipients.length === 0) {
        return;
      }

      const first = (dependent.name ?? '').trim().split(/\s+/)[0] || 'Tu menor';
      const label = input.entityLabel ? `: ${input.entityLabel}` : '';
      const title = `${first} subió evidencia`;
      const body = `Se subió evidencia ${KIND_TEXT[input.kind]}${label}.`;

      await Promise.allSettled(
        recipients.map((guardianId) =>
          this.notifications.sendToUser(
            {
              userId: guardianId,
              title,
              body,
              data: {
                type: 'dependent_evidence_uploaded',
                dependent_user_id: input.dependentUserId,
              },
            },
            'system',
            EVIDENCE_UPLOADED_SOURCE,
          ),
        ),
      );
    } catch (error) {
      this.logger.warn(
        `Evidence-upload notification failed for ${input.dependentUserId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
  /**
   * Tells every active guardian that the director verified the consent, so the
   * child can now enroll in classes and honors, and tells a teen with an own
   * login that the account is complete (the «linked guardian» notice told them
   * to wait for this). One-way and informational (no chat). Best effort: it never throws, call it AFTER the verification
   * committed.
   */
  async onConsentVerified(input: DependentConsentVerifiedInput): Promise<void> {
    try {
      const dependent = await this.prisma.users.findFirst({
        where: {
          user_id: input.dependentUserId,
          active: true,
          // An account is allowed (a linked teen has one): the profile is what
          // makes the user someone's dependent.
          dependent_profile: { is: { frozen_at: null, purged_at: null } },
        },
        select: {
          name: true,
          supervised_login: { select: { disabled_at: true } },
          guardianships_as_dependent: {
            where: ACTIVE_USER_GUARDIAN,
            select: { guardian_user_id: true },
          },
        },
      });
      if (!dependent) {
        return;
      }

      const login = dependent.supervised_login;
      if (login && login.disabled_at === null) {
        await this.notifyTeenAccountComplete(input.dependentUserId);
      }

      const recipients = [
        ...new Set(
          dependent.guardianships_as_dependent
            .map((row) => row.guardian_user_id)
            .filter(
              (id): id is string => id !== null && id !== input.verifierUserId,
            ),
        ),
      ];
      if (recipients.length === 0) {
        return;
      }

      const first = (dependent.name ?? '').trim().split(/\s+/)[0] || 'Tu menor';
      await Promise.allSettled(
        recipients.map((guardianId) =>
          this.notifications.sendToUser(
            {
              userId: guardianId,
              title: `${first} · consentimiento verificado`,
              body: 'El club verificó la ficha de consentimiento firmada.',
              data: {
                type: 'dependent_consent_verified',
                dependent_user_id: input.dependentUserId,
              },
            },
            'system',
            CONSENT_VERIFIED_SOURCE,
          ),
        ),
      );
    } catch (error) {
      this.logger.warn(
        `Consent-verified notification failed for ${input.dependentUserId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /** Never throws: a failed notice to the teen must not hide the guardians'. */
  private async notifyTeenAccountComplete(teenUserId: string): Promise<void> {
    try {
      await this.notifications.sendToUser(
        {
          userId: teenUserId,
          title: 'Tu cuenta ya está completa',
          body: 'El club verificó tu ficha de consentimiento. Ya puedes usar todas las funciones de tu cuenta.',
          data: {
            type: 'teen_guardian_linked',
            event: 'teen_consent_verified',
          },
        },
        'system',
        GUARDIAN_LINKED_SOURCE,
      );
    } catch (error) {
      this.logger.warn(
        `Teen consent-verified notification failed for ${teenUserId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /**
   * A signed form arrived for a minor who is ALREADY an active member: no
   * membership request exists to announce it, so the club reviewers and the
   * coordinators covering the section are told here. Pending requests keep
   * their own notice. Best effort: never throws.
   */
  async onConsentFormAwaitingReview(dependentUserId: string): Promise<void> {
    try {
      const assignments = await findActiveMemberSections(
        this.prisma,
        dependentUserId,
      );
      const notified = new Set<number>();
      for (const assignment of assignments) {
        const sectionId = assignment.club_section_id;
        if (sectionId === null || notified.has(sectionId)) continue;
        notified.add(sectionId);

        const title = 'Ficha de consentimiento por verificar';
        const body =
          'Se subió la ficha firmada de un menor que ya es miembro. Revísala y verifícala.';
        const data = {
          type: 'consent_form_uploaded',
          userId: dependentUserId,
          assignmentId: assignment.assignment_id,
          clubSectionId: String(sectionId),
        };
        await this.notifications.sendToSectionRole(
          sectionId,
          CONSENT_REVIEWER_CLUB_ROLES,
          title,
          body,
          data,
          CONSENT_FORM_UPLOADED_SOURCE,
        );

        const localFieldId =
          assignment.club_sections?.clubs?.local_field_id ?? null;
        if (localFieldId === null) continue;
        for (const userId of await this.coordinatorsOfSection(
          localFieldId,
          sectionId,
        )) {
          await this.notifications.sendToUser(
            { userId, title, body, data },
            'system',
            CONSENT_FORM_UPLOADED_SOURCE,
          );
        }
      }
    } catch (error) {
      this.logger.warn(
        `Consent-form notification failed for ${dependentUserId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /** Coordinators whose active assignment covers the section and may verify. */
  private async coordinatorsOfSection(
    localFieldId: number,
    sectionId: number,
  ): Promise<string[]> {
    const rows = await this.prisma.coordinator_assignments.findMany({
      where: {
        local_field_id: localFieldId,
        active: true,
        users: {
          users_roles: {
            some: {
              active: true,
              roles: {
                role_name: { in: [...COORDINATOR_GLOBAL_ROLE_NAMES] },
                role_permissions: {
                  some: {
                    active: true,
                    permissions: { permission_name: 'consent:verify' },
                  },
                },
              },
            },
          },
        },
      },
      select: { user_id: true },
    });
    const covering: string[] = [];
    for (const userId of new Set(rows.map((row) => row.user_id))) {
      if (
        await coordinatorScopeIncludesSection(this.prisma, userId, sectionId)
      ) {
        covering.push(userId);
      }
    }
    return covering;
  }

  /**
   * Tells every active guardian that the signed form was returned, with the
   * reason, so they upload another one. Best effort: never throws, call it
   * AFTER the return committed.
   */
  async onConsentReturned(input: DependentConsentReturnedInput): Promise<void> {
    try {
      const dependent = await this.prisma.users.findFirst({
        where: {
          user_id: input.dependentUserId,
          active: true,
          dependent_profile: { is: { purged_at: null } },
        },
        select: {
          name: true,
          guardianships_as_dependent: {
            where: ACTIVE_USER_GUARDIAN,
            select: { guardian_user_id: true },
          },
        },
      });
      if (!dependent) {
        return;
      }

      const recipients = [
        ...new Set(
          dependent.guardianships_as_dependent
            .map((row) => row.guardian_user_id)
            .filter(
              (id): id is string => id !== null && id !== input.reviewerUserId,
            ),
        ),
      ];
      const first = (dependent.name ?? '').trim().split(/\s+/)[0] || 'Tu menor';
      await Promise.allSettled(
        recipients.map((guardianId) =>
          this.notifications.sendToUser(
            {
              userId: guardianId,
              title: `${first} · ficha devuelta`,
              body: `El club devolvió la ficha de consentimiento: ${input.reason.trim().replace(/[.\s]+$/, '')}. Sube una nueva.`,
              data: {
                type: 'dependent_consent_returned',
                dependent_user_id: input.dependentUserId,
                reason: input.reason,
              },
            },
            'system',
            CONSENT_RETURNED_SOURCE,
          ),
        ),
      );
    } catch (error) {
      this.logger.warn(
        `Consent-returned notification failed for ${input.dependentUserId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
