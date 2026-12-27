import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  AppBadRequestException,
  AppConflictException,
  AppForbiddenException,
  AppNotFoundException,
  AppUnauthorizedException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';
import { AchievementsService } from '../achievements/achievements.service';
import { loadPdfKit } from '../common/utils/pdfkit-loader';
import QRCode from 'qrcode';
import {
  AuthorizationContextService,
  type ResolvedAuthorizationProfile,
} from '../common/services/authorization-context.service';
import { CoordinationService } from '../coordination/coordination.service';
import { EcclesiasticalYearService } from '../common/services/ecclesiastical-year.service';
import {
  clubTypeCycleRank,
  clubTypeSectionName,
} from '../clubs/section-display';
import {
  FILE_STORAGE_SERVICE,
  StorageBucketAlias,
  type FileStorageService,
} from '../common/services/file-storage.service';
import { QR_MEMBER_AUDIENCE } from '../common/constants/jwt-audiences';
import type { QrMemberTokenDto } from './dto/qr-token.dto';
import type { ScanResponseDto } from './dto/scan-qr.dto';
import { GlobalRole } from '../common/authorization/roles';
import { isBeforeActivityDay } from '../activities/activity-attendance-day';

const QR_MEMBER_VERSION = 1;
const QR_MEMBER_TTL_SECONDS = 24 * 60 * 60;
const QR_PRIVATE_ASSET_TTL_SECONDS = 300;
const QR_CARD_TITLE = 'SACDIA';
const QR_CARD_SUBTITLE = 'Credencial virtual';

const ADMIN_SCOPE_ROLES = new Set([
  GlobalRole.ADMIN,
  GlobalRole.SUPER_ADMIN,
  GlobalRole.ASSISTANT_ADMIN,
]);
const COORDINATOR_SCOPE_ROLES = [
  GlobalRole.COORDINATOR,
  GlobalRole.ZONE_COORDINATOR,
  GlobalRole.GENERAL_COORDINATOR,
];

type QrMemberPayload = {
  sub: string;
  aud: string;
  iat: number;
  exp: number;
  ver: number;
};

type QrEmergencyContact = {
  name: string;
  phone: string;
  relationship: string;
};

type CredentialClub = {
  name: string | null;
  local_fields?: {
    name: string | null;
    unions?: { name: string | null } | null;
  } | null;
};

const credentialClubSelect = {
  name: true,
  local_fields: {
    select: {
      name: true,
      unions: { select: { name: true } },
    },
  },
} as const;

type QrMemberView = {
  user_id: string;
  full_name: string;
  avatar: string | null;
  club_name: string | null;
  section_name: string | null;
  local_field_name: string | null;
  union_name: string | null;
  ecclesiastical_year: string | null;
  current_class?: string | null;
  blood_type?: string | null;
  emergency_contact?: QrEmergencyContact | null;
};

type QrCardVisual = {
  title: string;
  subtitle: string;
  primary_line: string;
  secondary_line: string;
  club_name: string | null;
  section_name: string | null;
};

export type QrMeResponse = QrMemberTokenDto & {
  member: QrMemberView;
};

export type QrCardResponse = QrMemberTokenDto & {
  member: QrMemberView;
  visual: QrCardVisual;
};

export type QrValidationResponse = {
  valid: true;
  member: QrMemberView;
  attendance: ScanResponseDto['attendance'];
  scanned_at: string;
};

type IdentityClubAssignment = {
  assignment_id: string;
  club_sections?: {
    club_types?: { name: string | null } | null;
    clubs?: CredentialClub | null;
  } | null;
};

/**
 * Credential identity is the highest JA-cycle club type among active
 * assignments (Guías Mayores > Conquistadores > Aventureros), not the
 * assignment currently selected in the section switcher.
 */
function pickIdentityClubAssignment(
  assignments: IdentityClubAssignment[],
  activeAssignmentId: string | null | undefined,
): IdentityClubAssignment | null {
  if (assignments.length === 0) return null;

  let best = assignments[0];
  let bestRank = clubTypeCycleRank(best.club_sections?.club_types?.name);

  for (const assignment of assignments) {
    const rank = clubTypeCycleRank(assignment.club_sections?.club_types?.name);
    if (rank > bestRank) {
      best = assignment;
      bestRank = rank;
    }
  }

  if (bestRank >= 0) return best;

  return (
    assignments.find((item) => item.assignment_id === activeAssignmentId) ??
    assignments[0] ??
    null
  );
}

@Injectable()
export class QrService {
  private readonly logger = new Logger(QrService.name);

  constructor(
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
    private readonly achievementsService: AchievementsService,
    private readonly authorizationContext: AuthorizationContextService,
    private readonly coordinationService: CoordinationService,
    private readonly ecclesiasticalYear: EcclesiasticalYearService,
    @Inject(FILE_STORAGE_SERVICE)
    private readonly fileStorage: FileStorageService,
  ) {}

  generateMemberToken(userId: string): QrMemberTokenDto {
    const now = Math.floor(Date.now() / 1000);
    const exp = now + QR_MEMBER_TTL_SECONDS;

    // Do NOT include `iat` or `exp` in the payload — JwtModule already sets
    // expiresIn via signOptions. Passing exp here would cause jsonwebtoken to
    // throw "Bad options.expiresIn: payload already has an exp property".
    const token = this.jwtService.sign({
      sub: userId,
      aud: QR_MEMBER_AUDIENCE,
      ver: QR_MEMBER_VERSION,
    });

    return {
      token,
      expires_at: new Date(exp * 1000).toISOString(),
      expires_in: QR_MEMBER_TTL_SECONDS,
    };
  }

  async getMyQr(userId: string): Promise<QrMeResponse> {
    const resolved =
      await this.authorizationContext.resolveUserAuthorization(userId);
    const member = await this.resolveMemberView(resolved);

    return {
      ...this.generateMemberToken(userId),
      member: this.omitFirstAidFields(member),
    };
  }

  async getMyCard(userId: string): Promise<QrCardResponse> {
    const resolved =
      await this.authorizationContext.resolveUserAuthorization(userId);

    const [member, cardExtras] = await Promise.all([
      this.resolveMemberView(resolved),
      this.resolveCardExtras(userId),
    ]);

    const enrichedMember: QrMemberView = {
      ...member,
      current_class: cardExtras.current_class,
      blood_type: cardExtras.blood_type,
      emergency_contact: null,
    };

    const cardMember: QrMemberView = {
      ...enrichedMember,
      ecclesiastical_year: await this.resolveEcclesiasticalYearLabel(),
    };

    return {
      ...this.generateMemberToken(userId),
      member: cardMember,
      visual: this.buildCardVisual(resolved, cardMember),
    };
  }

  private async resolveEcclesiasticalYearLabel(): Promise<string | null> {
    try {
      const year = await this.ecclesiasticalYear.getCurrentYear();
      return String(year.start_date.getUTCFullYear());
    } catch (error) {
      this.logger.warn(
        'No se pudo resolver el año eclesiástico de la credencial',
        error,
      );
      return null;
    }
  }

  async generateMyCardPdf(userId: string): Promise<Buffer> {
    const card = await this.getMyCard(userId);

    // Fetch avatar bytes from the signed R2 URL (best-effort — never blocks PDF)
    let avatarBuffer: Buffer | null = null;
    if (card.member.avatar) {
      avatarBuffer = await this.fetchAvatarBuffer(card.member.avatar);
    }

    const PDFDocument = loadPdfKit();
    const doc = new PDFDocument({
      // The card layout is drawn at fixed positions for A5 (419.53 x 595.28 pt).
      // A6 cut the QR and pushed every later block onto its own page.
      size: 'A5',
      layout: 'portrait',
      // Bottom margin 0: blocks near the footer are placed absolutely and
      // must not trigger pdfkit's automatic page break.
      margins: { top: 24, bottom: 0, left: 24, right: 24 },
      info: {
        Title: `${QR_CARD_TITLE} - ${card.member.full_name}`,
        Author: 'SACDIA',
        Subject: QR_CARD_SUBTITLE,
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));

    const pdfReady = new Promise<Buffer>((resolve, reject) => {
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });

    await this.drawCardPdf(doc, card, avatarBuffer);
    doc.end();

    return pdfReady;
  }

  /**
   * Fetches avatar image bytes from the given signed URL.
   * Returns null on any failure — timeout, bad content-type, oversized payload,
   * or network error — so the PDF renders the initials fallback instead.
   */
  private async fetchAvatarBuffer(url: string): Promise<Buffer | null> {
    const MAX_BYTES = 5 * 1024 * 1024; // 5 MB cap

    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(5000),
      });

      if (!response.ok) {
        this.logger.warn(
          `fetchAvatarBuffer: HTTP ${response.status} for avatar URL — skipping`,
        );
        return null;
      }

      const contentType = response.headers.get('content-type') ?? '';
      if (!contentType.startsWith('image/')) {
        this.logger.warn(
          `fetchAvatarBuffer: unexpected content-type "${contentType}" — skipping`,
        );
        return null;
      }

      // webp is not supported by pdfkit natively — skip it
      if (contentType.includes('webp')) {
        this.logger.warn(
          'fetchAvatarBuffer: webp avatar not supported by pdfkit — skipping',
        );
        return null;
      }

      // Guard against oversized payloads using Content-Length header
      const contentLength = parseInt(
        response.headers.get('content-length') ?? '0',
        10,
      );
      if (contentLength > MAX_BYTES) {
        this.logger.warn(
          `fetchAvatarBuffer: Content-Length ${contentLength} exceeds 5 MB cap — skipping`,
        );
        return null;
      }

      const arrayBuffer = await response.arrayBuffer();
      const buf = Buffer.from(arrayBuffer);

      // Secondary size check after reading (Content-Length may be absent)
      if (buf.length > MAX_BYTES) {
        this.logger.warn(
          `fetchAvatarBuffer: actual buffer ${buf.length} bytes exceeds 5 MB cap — skipping`,
        );
        return null;
      }

      return buf;
    } catch (error) {
      this.logger.warn(
        `fetchAvatarBuffer: failed to fetch avatar — ${(error as Error).message}`,
      );
      return null;
    }
  }

  /**
   * Validates a scanned QR token and optionally registers attendance on an
   * activity. Signature, audience, version and expiry are enforced before
   * any DB write. When `activityId` is supplied, the caller must also be
   * assigned to the activity's section (or an admin) — this
   * replicates the activity-scope check done by the regular attendance
   * endpoint via `@AuthorizationResource`. Coordinators may scan only
   * inside `coordinator_assignments`.
   */
  async scanMemberToken(
    token: string,
    callerUserId: string,
    activityId?: number,
  ): Promise<ScanResponseDto> {
    const validation = await this.validateMemberQr(
      token,
      callerUserId,
      activityId,
    );

    return {
      member: validation.member,
      attendance: validation.attendance,
      scanned_at: validation.scanned_at,
    };
  }

  async validateMemberQr(
    token: string,
    callerUserId: string,
    activityId?: number,
  ): Promise<QrValidationResponse> {
    const payload = this.verifyMemberToken(token);

    const user = await this.prisma.users.findUnique({
      where: { user_id: payload.sub },
      select: {
        user_id: true,
        name: true,
        paternal_last_name: true,
        maternal_last_name: true,
        user_image: true,
        club_role_assignments: {
          where: { active: true },
          orderBy: { start_date: 'desc' },
          select: {
            club_sections: {
              select: {
                club_types: { select: { name: true } },
                clubs: { select: credentialClubSelect },
              },
            },
          },
          take: 1,
        },
      },
    });

    if (!user) {
      throw new AppNotFoundException(ErrorCode.QR_MEMBER_NOT_FOUND);
    }

    const signedAvatar = await this.resolveProfilePicture(user.user_image);

    const extras = await this.resolveCardExtras(payload.sub);
    const member = this.buildMemberView({
      user_id: user.user_id,
      name: user.name,
      paternal_last_name: user.paternal_last_name,
      maternal_last_name: user.maternal_last_name,
      user_image: signedAvatar,
      club_role_assignments: user.club_role_assignments,
      email: null,
      current_class: extras.current_class,
      blood_type: extras.blood_type,
      emergency_contact: extras.emergency_contact,
    });

    let attendance: ScanResponseDto['attendance'] = null;
    if (activityId !== undefined) {
      attendance = await this.appendAttendance(
        activityId,
        payload.sub,
        callerUserId,
      );
    }

    return {
      valid: true,
      member,
      attendance,
      scanned_at: new Date().toISOString(),
    };
  }

  private verifyMemberToken(token: string): QrMemberPayload {
    let decoded: QrMemberPayload;
    try {
      decoded = this.jwtService.verify<QrMemberPayload>(token, {
        algorithms: ['HS256'],
      });
    } catch (error) {
      this.logger.debug(`QR token verify failed: ${(error as Error).message}`);
      throw new AppUnauthorizedException(ErrorCode.QR_TOKEN_INVALID);
    }

    if (decoded.aud !== QR_MEMBER_AUDIENCE) {
      throw new AppUnauthorizedException(ErrorCode.QR_TOKEN_INVALID);
    }
    if (decoded.ver !== QR_MEMBER_VERSION) {
      throw new AppUnauthorizedException(ErrorCode.QR_TOKEN_INVALID);
    }
    if (!decoded.sub) {
      throw new AppUnauthorizedException(ErrorCode.QR_TOKEN_INVALID);
    }
    return decoded;
  }

  private async appendAttendance(
    activityId: number,
    memberUserId: string,
    callerUserId: string,
  ): Promise<ScanResponseDto['attendance']> {
    const activity = await this.prisma.activities.findUnique({
      where: { activity_id: activityId },
      select: {
        activity_id: true,
        platform: true,
        attendees: true,
        activity_date: true,
        activity_type_id: true,
        is_joint: true,
        club_section_id: true,
        activity_types: { select: { code: true } },
        club_sections: {
          select: {
            club_section_id: true,
            main_club_id: true,
            clubs: { select: { local_fields: { select: { timezone: true } } } },
          },
        },
        activity_instances: {
          where: { active: true },
          select: {
            club_section_id: true,
            club_sections: { select: { main_club_id: true } },
          },
        },
      },
    });

    if (!activity) {
      throw new AppNotFoundException(ErrorCode.QR_ACTIVITY_NOT_FOUND);
    }

    if (activity.platform === 1) {
      throw new AppBadRequestException(ErrorCode.QR_ACTIVITY_VIRTUAL_NO_SCAN);
    }

    await this.assertCallerCanManageActivity(callerUserId, activity);

    const current = Array.isArray(activity.attendees)
      ? (activity.attendees as unknown[]).filter(
          (v): v is string => typeof v === 'string',
        )
      : [];

    if (current.includes(memberUserId)) {
      return {
        registered: false,
        already_present: true,
        activity_id: activityId,
      };
    }

    if (
      isBeforeActivityDay(
        activity.activity_date,
        activity.club_sections?.clubs?.local_fields?.timezone,
        new Date(),
      )
    ) {
      throw new AppConflictException(ErrorCode.ACTIVITY_ATTENDANCE_NOT_OPEN);
    }

    const next = [...current, memberUserId];
    await this.prisma.activities.update({
      where: { activity_id: activityId },
      data: {
        attendees: next,
        modified_at: new Date(),
      },
    });

    try {
      await this.achievementsService.emitEvent({
        userId: memberUserId,
        eventType: 'activity.attended',
        payload: {
          activity_id: activityId,
          activity_type:
            activity.activity_types?.code ?? activity.activity_type_id,
          club_id: activity.club_sections?.main_club_id ?? null,
          source: 'qr-scan',
        },
      });
    } catch (error) {
      this.logger.warn(
        `Failed to emit achievement event for QR scan: ${(error as Error).message}`,
      );
    }

    return {
      registered: true,
      already_present: false,
      activity_id: activityId,
    };
  }

  /**
   * Enforces the same activity-scope rule as `@AuthorizationResource(activity)`
   * used by `/activities/:id/attendance`: the caller must either (a) hold a
   * global admin role, (b) coordinate one of the activity's sections, or
   * (c) have an active club assignment in the activity's section (or any of
   * the participating sections, for joint activities).
   */
  private async assertCallerCanManageActivity(
    callerUserId: string,
    activity: {
      is_joint: boolean;
      club_section_id: number | null;
      club_sections: {
        club_section_id: number;
        main_club_id?: number | null;
      } | null;
      activity_instances: {
        club_section_id: number | null;
        club_sections?: { main_club_id: number | null } | null;
      }[];
    },
  ): Promise<void> {
    if (
      await this.authorizationContext.hasAnyGlobalRole(callerUserId, [
        ...ADMIN_SCOPE_ROLES,
      ])
    ) {
      // Super-admin is national. Admin / assistant-admin are territorial: they
      // manage the activity only when one of its clubs sits inside their
      // anchor; otherwise they fall through to the coordinator / club checks.
      if (
        await this.authorizationContext.hasAnyGlobalRole(callerUserId, [
          GlobalRole.SUPER_ADMIN,
        ])
      ) {
        return;
      }
      const clubIds = new Set<number>();
      const ownClubId = activity.club_sections?.main_club_id;
      if (typeof ownClubId === 'number') clubIds.add(ownClubId);
      for (const inst of activity.activity_instances) {
        const clubId = inst.club_sections?.main_club_id;
        if (typeof clubId === 'number') clubIds.add(clubId);
      }
      for (const clubId of clubIds) {
        if (
          await this.authorizationContext.canManageClub(callerUserId, clubId)
        ) {
          return;
        }
      }
    }

    const allowedSections = new Set<number>();
    if (activity.is_joint) {
      for (const inst of activity.activity_instances) {
        if (inst.club_section_id != null) {
          allowedSections.add(inst.club_section_id);
        }
      }
    } else {
      const sectionId =
        activity.club_sections?.club_section_id ?? activity.club_section_id;
      if (sectionId != null) allowedSections.add(sectionId);
    }

    if (allowedSections.size === 0) {
      throw new AppForbiddenException(ErrorCode.QR_ACTIVITY_SCOPE_INVALID);
    }

    if (
      await this.authorizationContext.hasAnyGlobalRole(
        callerUserId,
        COORDINATOR_SCOPE_ROLES,
      )
    ) {
      const coordinatorSectionIds =
        await this.coordinationService.getEffectiveCoordinatorSectionIds(
          callerUserId,
        );
      if (coordinatorSectionIds.some((id) => allowedSections.has(id))) {
        return;
      }
      throw new AppForbiddenException(ErrorCode.QR_ACCESS_DENIED);
    }

    const assignments = await this.prisma.club_role_assignments.findMany({
      where: { user_id: callerUserId, active: true },
      select: {
        club_section_id: true,
      },
    });

    const callerSections = new Set(
      assignments
        .map((a) => a.club_section_id)
        .filter((id): id is number => id != null),
    );

    const intersects = [...callerSections].some((id) =>
      allowedSections.has(id),
    );
    if (!intersects) {
      throw new AppForbiddenException(ErrorCode.QR_ACCESS_DENIED);
    }
  }

  /**
   * Class + first-aid extras. Blood/emergency belong on staff validate/scan,
   * not on `/qr/me`. The printable card keeps blood_type only (first aid if
   * the card is found); emergency_contact stays off the shareable artifact.
   */
  private async resolveCardExtras(userId: string): Promise<{
    current_class: string | null;
    blood_type: string | null;
    emergency_contact: QrEmergencyContact | null;
  }> {
    const [userRow, latestEnrollment, primaryContact] = await Promise.all([
      this.prisma.users.findUnique({
        where: { user_id: userId },
        select: { blood: true },
      }),
      this.prisma.enrollments.findFirst({
        where: { user_id: userId, active: true },
        orderBy: { enrollment_date: 'desc' },
        select: {
          classes: { select: { name: true } },
        },
      }),
      this.prisma.emergency_contacts.findFirst({
        where: {
          owner_id: userId,
          active: true,
        },
        orderBy: [
          // primary contacts first, then most recently created
          { primary: 'desc' },
          { created_at: 'desc' },
        ],
        select: {
          name: true,
          phone: true,
          relationship_types: { select: { name: true } },
        },
      }),
    ]);

    const bloodType = userRow?.blood ?? null;
    if (bloodType === null && !userRow) {
      this.logger.warn(
        `resolveCardExtras: user ${userId} not found — blood_type will be null`,
      );
    }

    const currentClass = latestEnrollment?.classes?.name ?? null;

    const emergencyContact = primaryContact
      ? {
          name: primaryContact.name,
          phone: primaryContact.phone,
          relationship: primaryContact.relationship_types.name,
        }
      : null;

    return {
      current_class: currentClass,
      // Prisma maps the DB enum value (e.g. "A+") directly to the string
      blood_type: bloodType as string | null,
      emergency_contact: emergencyContact,
    };
  }

  private async resolveMemberView(
    resolved: ResolvedAuthorizationProfile,
  ): Promise<QrMemberView> {
    const signedAvatar = await this.resolveProfilePicture(
      resolved.profile.user_image,
    );

    const activeAssignmentId =
      resolved.authorization.active_assignment.assignment_id;
    const assignments =
      (await this.prisma.club_role_assignments.findMany({
        where: {
          user_id: resolved.profile.user_id,
          active: true,
        },
        select: {
          assignment_id: true,
          club_sections: {
            select: {
              club_types: { select: { name: true } },
              clubs: { select: credentialClubSelect },
            },
          },
        },
      })) ?? [];

    const identityAssignment = pickIdentityClubAssignment(
      assignments,
      activeAssignmentId,
    );

    return this.buildMemberView({
      user_id: resolved.profile.user_id,
      name: resolved.profile.name,
      paternal_last_name: resolved.profile.paternal_last_name,
      maternal_last_name: resolved.profile.maternal_last_name,
      user_image: signedAvatar,
      email: resolved.profile.email,
      fallback_club_name: resolved.legacy.club?.club_name ?? null,
      fallback_section_name: resolved.legacy.club?.club_type ?? null,
      club_role_assignments: identityAssignment
        ? [
            {
              club_sections: identityAssignment.club_sections,
            },
          ]
        : [],
    });
  }

  private buildMemberView(input: {
    user_id: string;
    name: string | null;
    paternal_last_name: string | null;
    maternal_last_name: string | null;
    user_image: string | null;
    club_role_assignments: Array<{
      club_sections?: {
        club_types?: { name: string | null } | null;
        clubs?: CredentialClub | null;
      } | null;
    }>;
    email: string | null;
    fallback_club_name?: string | null;
    fallback_section_name?: string | null;
    current_class?: string | null;
    blood_type?: string | null;
    emergency_contact?: QrEmergencyContact | null;
  }): QrMemberView {
    const fullName = [
      input.name,
      input.paternal_last_name,
      input.maternal_last_name,
    ]
      .filter(Boolean)
      .join(' ')
      .trim();

    const assignment = input.club_role_assignments[0];
    const sectionName = clubTypeSectionName(
      assignment?.club_sections?.club_types?.name,
    );
    const club = assignment?.club_sections?.clubs;

    return {
      user_id: input.user_id,
      full_name: fullName || input.email || input.user_id,
      avatar: input.user_image ?? null,
      club_name: club?.name ?? input.fallback_club_name ?? null,
      section_name: sectionName ?? input.fallback_section_name ?? null,
      local_field_name: club?.local_fields?.name ?? null,
      union_name: club?.local_fields?.unions?.name ?? null,
      ecclesiastical_year: null,
      current_class: input.current_class ?? null,
      blood_type: input.blood_type ?? null,
      emergency_contact: input.emergency_contact ?? null,
    };
  }

  private omitFirstAidFields(member: QrMemberView): QrMemberView {
    return {
      ...member,
      blood_type: null,
      emergency_contact: null,
    };
  }

  private buildCardVisual(
    resolved: ResolvedAuthorizationProfile,
    member: QrMemberView,
  ): QrCardVisual {
    return {
      title: QR_CARD_TITLE,
      subtitle: QR_CARD_SUBTITLE,
      primary_line: member.full_name,
      // Dependent profiles have no email: never print an email, fall back to the club line.
      secondary_line:
        resolved.profile.email ??
        member.section_name ??
        member.club_name ??
        QR_CARD_SUBTITLE,
      club_name: member.club_name,
      section_name: member.section_name,
    };
  }

  private async resolveProfilePicture(
    userImage: string | null | undefined,
  ): Promise<string | null> {
    if (!userImage) return null;

    try {
      return await this.fileStorage.getSignedDownloadUrl(
        StorageBucketAlias.USER_PROFILES,
        userImage,
        {
          expiresInSeconds: QR_PRIVATE_ASSET_TTL_SECONDS,
        },
      );
    } catch (error) {
      this.logger.warn(
        'Failed to generate signed URL for QR profile picture. Returning null.',
        error,
      );
      return null;
    }
  }

  // ── PDF rendering ──────────────────────────────────────────────────────────

  /**
   * Derives the sectional code (AV / CQ / GM).
   * Mirrors `credencial_view_model.dart:_seccionFromCard`:
   * section name first, then club name; GM > CQ > AV inside a string.
   */
  private static resolveSeccionCode(
    clubName: string | null | undefined,
    sectionName: string | null | undefined,
  ): 'AV' | 'CQ' | 'GM' {
    return (
      QrService.seccionFromName(sectionName) ??
      QrService.seccionFromName(clubName) ??
      'CQ'
    );
  }

  private static seccionFromName(
    raw: string | null | undefined,
  ): 'AV' | 'CQ' | 'GM' | null {
    if (!raw) return null;
    const source = raw.toLowerCase();
    if (
      source.includes('guia') ||
      source.includes('guía') ||
      source.includes('mayor') ||
      source.includes('master guide')
    ) {
      return 'GM';
    }
    if (source.includes('conq') || source.includes('pathfinder')) {
      return 'CQ';
    }
    if (source.includes('avent') || source.includes('adventurer')) {
      return 'AV';
    }
    return null;
  }

  /** Palette keyed by SeccionCode. */
  private static readonly SECTION_PALETTE: Record<
    'AV' | 'CQ' | 'GM',
    { primary: string; primaryDark: string; accent: string }
  > = {
    AV: { primary: '#1F6FB5', primaryDark: '#143F66', accent: '#FFC72C' },
    CQ: { primary: '#C8102E', primaryDark: '#7A0A1C', accent: '#FFD400' },
    GM: { primary: '#0E7C3A', primaryDark: '#054021', accent: '#F2C94C' },
  };

  /**
   * Derives the folio string in the format SAC-YYYY-XXXX-XXXX.
   * Mirrors Flutter's `_folio()` fallback path (no cardIdShort on this side):
   * takes the last 8 chars of the JWT token, uppercases them, and splits
   * them 4-4 with a dash.
   */
  private static deriveFolio(token: string): string {
    const year = new Date().getFullYear();
    const suffix =
      token.length >= 8
        ? token.slice(-8).toUpperCase()
        : token.toUpperCase().padStart(8, '0');
    return `SAC-${year}-${suffix.slice(0, 4)}-${suffix.slice(4)}`;
  }

  private async drawCardPdf(
    doc: PDFKit.PDFDocument,
    card: QrCardResponse,
    avatarBuffer: Buffer | null,
  ): Promise<void> {
    const seccion = QrService.resolveSeccionCode(
      card.member.club_name,
      card.member.section_name,
    );
    const palette = QrService.SECTION_PALETTE[seccion];
    const folio = QrService.deriveFolio(card.token);

    // A5 portrait (419.53 x 595.28 pt). Inner width with 18pt margins on each side.
    const pageW = doc.page.width;
    const marginH = 18;
    const contentW = pageW - marginH * 2;

    // ── 1. Header bar ──────────────────────────────────────────────────────
    const headerH = 72;
    const accentStripW = 6;

    // Header background (primaryDark)
    doc.rect(0, 0, pageW, headerH).fill(palette.primaryDark);

    // Accent strip on the right edge
    doc
      .rect(pageW - accentStripW, 0, accentStripW, headerH)
      .fill(palette.accent);

    // 4pt accent bottom border
    doc.rect(0, headerH - 4, pageW - accentStripW, 4).fill(palette.accent);

    // Brand: "SACDIA" large + subtitle small — white, vertically centred
    doc
      .fillColor('#FFFFFF')
      .font('Helvetica-Bold')
      .fontSize(22)
      .text('SACDIA', marginH, 16, { width: contentW - accentStripW });

    doc
      .font('Helvetica')
      .fontSize(9)
      .fillColor('#FFFFFF')
      .text('Credencial virtual', marginH, 44, {
        width: contentW - accentStripW,
      });

    // Section acronym badge (top-right inside header, before accent strip)
    doc
      .font('Helvetica-Bold')
      .fontSize(11)
      .fillColor(palette.accent)
      .text(seccion, pageW - accentStripW - 36, 27, {
        width: 30,
        align: 'right',
      });

    // ── 2. Identity block ──────────────────────────────────────────────────
    let cursor = headerH + 16;

    const avatarSize = 56; // pt — circle diameter
    const avatarRadius = avatarSize / 2;
    const avatarCx = marginH + avatarRadius;
    const avatarCy = cursor + avatarRadius;

    // Text block starts to the right of the avatar with 12pt gap
    const textX = marginH + avatarSize + 12;
    const textW = contentW - avatarSize - 12;

    // ── Avatar circle (photo or initials fallback) ─────────────────────────
    if (avatarBuffer) {
      // Clip to circle, draw image, restore
      doc.save();
      doc.circle(avatarCx, avatarCy, avatarRadius).clip();
      doc.image(avatarBuffer, marginH, cursor, {
        fit: [avatarSize, avatarSize],
      });
      doc.restore();
    } else {
      // Filled circle in section primary colour
      doc.circle(avatarCx, avatarCy, avatarRadius).fill(palette.primary);

      // Compute 1- or 2-letter initials from full_name
      const words = card.member.full_name.trim().split(/\s+/);
      const initials =
        words.length >= 2
          ? `${words[0][0]}${words[words.length - 1][0]}`.toUpperCase()
          : (words[0][0] ?? '?').toUpperCase();

      const initialsSize = initials.length === 1 ? 22 : 18;
      // Vertically centre text inside the circle
      const initialsY = avatarCy - initialsSize * 0.38;
      doc
        .fillColor('#FFFFFF')
        .font('Helvetica-Bold')
        .fontSize(initialsSize)
        .text(initials, marginH, initialsY, {
          width: avatarSize,
          align: 'center',
          lineBreak: false,
        });
    }

    // Border ring around avatar circle in accent colour (2pt)
    doc
      .circle(avatarCx, avatarCy, avatarRadius)
      .lineWidth(2)
      .strokeColor(palette.accent)
      .stroke();

    // Full name to the right of the avatar
    doc
      .fillColor('#111827')
      .font('Helvetica-Bold')
      .fontSize(18)
      .text(card.member.full_name, textX, cursor, {
        width: textW,
        align: 'left',
      });

    // Advance cursor past the taller of the avatar circle or the name block
    const nameBlockH = doc.currentLineHeight(true);
    cursor += Math.max(avatarSize, nameBlockH) + 4;

    if (card.member.current_class) {
      doc
        .fillColor('#374151')
        .font('Helvetica')
        .fontSize(12)
        .text(
          card.member.current_class,
          textX,
          headerH + 16 + avatarSize - doc.currentLineHeight(true) - 2,
          {
            width: textW,
          },
        );
    }

    // Thin rule below identity block
    cursor += 10;
    doc
      .moveTo(marginH, cursor)
      .lineTo(pageW - marginH, cursor)
      .strokeColor('#E5E7EB')
      .lineWidth(0.5)
      .stroke();
    cursor += 10;

    // ── 3. QR bitmap ──────────────────────────────────────────────────────
    const qrSize = 180;
    const qrBuffer = await QRCode.toBuffer(card.token, {
      type: 'png',
      errorCorrectionLevel: 'M',
      margin: 1,
      scale: 8,
      color: {
        dark: palette.primaryDark,
        light: '#FFFFFF',
      },
    });

    const qrX = marginH + (contentW - qrSize) / 2;
    doc.image(qrBuffer, qrX, cursor, {
      fit: [qrSize, qrSize],
      align: 'center',
    });
    cursor += qrSize + 10;

    // Folio label below QR
    doc
      .fillColor('#6B7280')
      .font('Courier')
      .fontSize(8)
      .text(folio, marginH, cursor, { width: contentW, align: 'center' });
    cursor += doc.currentLineHeight(true) + 14;

    // ── 4. Data grid (2 columns) ──────────────────────────────────────────
    const colW = (contentW - 8) / 2;
    const labelColor = '#6B7280';
    const valueColor = '#111827';

    interface GridItem {
      label: string;
      value: string;
    }
    const gridItems: GridItem[] = [
      { label: 'CLUB', value: card.member.club_name ?? '—' },
      { label: 'CAMPO', value: card.member.local_field_name ?? '—' },
      { label: 'UNIÓN', value: card.member.union_name ?? '—' },
      { label: 'VIGENCIA', value: card.member.ecclesiastical_year ?? '—' },
      { label: 'SECCIÓN', value: card.member.section_name ?? '—' },
      { label: 'SANGRE', value: card.member.blood_type ?? '—' },
    ];

    for (let i = 0; i < gridItems.length; i += 2) {
      const left = gridItems[i];
      const right = gridItems[i + 1];

      // Left column
      doc
        .fillColor(labelColor)
        .font('Helvetica')
        .fontSize(9)
        .text(left.label, marginH, cursor, { width: colW });
      doc
        .fillColor(valueColor)
        .font('Helvetica-Bold')
        .fontSize(12)
        .text(left.value, marginH, cursor + 11, { width: colW });

      // Right column
      if (right) {
        const rightX = marginH + colW + 8;
        doc
          .fillColor(labelColor)
          .font('Helvetica')
          .fontSize(9)
          .text(right.label, rightX, cursor, { width: colW });
        doc
          .fillColor(valueColor)
          .font('Helvetica-Bold')
          .fontSize(12)
          .text(right.value, rightX, cursor + 11, { width: colW });
      }

      cursor += 30;
    }

    // Emergency contact is staff-only (validate/scan). Not printed.

    // ── 5. Footer ─────────────────────────────────────────────────────────
    const pageH = doc.page.height;
    const footerY = pageH - 42;

    doc
      .moveTo(marginH, footerY - 6)
      .lineTo(pageW - marginH, footerY - 6)
      .strokeColor('#E5E7EB')
      .lineWidth(0.5)
      .stroke();

    doc
      .fillColor('#9CA3AF')
      .font('Helvetica')
      .fontSize(8)
      .text(
        'Iglesia Adventista del Séptimo Día · Ministerio Juvenil',
        marginH,
        footerY,
        { width: contentW * 0.65 },
      );

    doc
      .fillColor('#9CA3AF')
      .font('Courier')
      .fontSize(8)
      .text('sacdia.org', marginH + contentW * 0.65, footerY, {
        width: contentW * 0.35,
        align: 'right',
      });

    doc
      .fillColor('#9CA3AF')
      .font('Courier')
      .fontSize(9)
      .text(folio, marginH, footerY + 12, {
        width: contentW,
        align: 'center',
      });
  }
}
