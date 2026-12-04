import { ErrorCode } from '../errors/error-codes';
import type { ClubRoleName, GlobalRoleName } from './generated/role-names';
import { ADMIN_SCOPE_ROLES, LOCAL_FIELD_ROLES } from './role-sets';
import { ClubRole } from './roles';

/**
 * Who may operate a club section, by global role OR by an active assignment
 * in THAT section. Union and division roles are deliberately absent: they
 * reach these routes through territory and `club_members:approve` /
 * `club_sections:update` (copied from assistant-lf), and the product rule
 * keeps them out. Shared by `SectionAccessGuard` (server) and the capability
 * predicates in `capabilities.ts` (what `/auth/me` publishes).
 */
export type SectionAccessRule = {
  globalRoles: readonly GlobalRoleName[];
  clubRoles: readonly ClubRoleName[];
  errorCode: ErrorCode;
};

const ADMIN_SCOPE_AND_LOCAL_FIELD_ROLES: readonly GlobalRoleName[] = [
  ...ADMIN_SCOPE_ROLES,
  ...LOCAL_FIELD_ROLES,
];

export const SECTION_ACCESS_RULES = {
  // Annual enrollment ("Inscripción anual").
  'club_members.annual_continuations': {
    globalRoles: ADMIN_SCOPE_AND_LOCAL_FIELD_ROLES,
    clubRoles: [
      ClubRole.DIRECTOR,
      ClubRole.DEPUTY_DIRECTOR,
      ClubRole.SECRETARY,
      ClubRole.SECRETARY_TREASURER,
    ],
    errorCode: ErrorCode.ANNUAL_CONTINUATION_FORBIDDEN,
  },
  // Edit / enable / disable a section. The deputy director lacks
  // `club_sections:update`, so the permission guard keeps refusing it.
  'club_sections.manage': {
    globalRoles: ADMIN_SCOPE_AND_LOCAL_FIELD_ROLES,
    clubRoles: [
      ClubRole.DIRECTOR,
      ClubRole.SECRETARY,
      ClubRole.SECRETARY_TREASURER,
    ],
    errorCode: ErrorCode.CLUB_SECTION_MANAGE_FORBIDDEN,
  },
} as const satisfies Record<string, SectionAccessRule>;

export type SectionAccessKey = keyof typeof SECTION_ACCESS_RULES;
