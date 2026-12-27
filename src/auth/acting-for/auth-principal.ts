/**
 * Principal attached to `request.user` by `JwtStrategy.validate`.
 *
 * A guardian acting for a dependent is a SUBSTITUTED principal: `sub` /
 * `userId` / `user_id` are the dependent (so every `me`-style read follows the
 * dependent with no controller change) while `actor_sub` keeps the real
 * person (guardian) for audit, throttling and notifications.
 *
 * Every kind other than `user` is default-deny: it only reaches routes that
 * declare an `@ActingScope(scope)` the principal holds.
 *  - `user`: adults, admin-created / legacy accounts with no birthday, and
 *    anonymous.
 *  - `guardian_acting`: Phase 2, a verified-or-pending guardian acting for a dependent.
 *  - `supervised_user` (Phase 3a): an account holder under the age of majority,
 *    resolved SERVER-SIDE (never from a token claim).
 *  - `linked_device` (Phase 3b): a paired phone of an under-13 dependent.
 *  - `age_unknown_user`: an account holder with NO birthday whose self-service
 *    post-registration is still open (a Google/Apple sign-up before step 2).
 *    Resolved server-side like `supervised_user`; it only gets
 *    AGE_UNKNOWN_SCOPES until step 2 saves the birthday.
 *  - `released_user` (Phase 4): an adult released from guardianship at majority
 *    who has not yet accepted the fresh terms (pending) or was frozen for not
 *    doing so (frozen). Resolved server-side. Frozen NEVER blocks login (R6).
 */
export type PrincipalKind =
  | 'user'
  | 'guardian_acting'
  | 'supervised_user'
  | 'linked_device'
  | 'age_unknown_user'
  | 'released_user';

/** Capability vocabulary. A route is reachable by a non-`user` kind only if it declares one of these. */
export const ACTING_FOR_SCOPES = [
  'self:read',
  'health:read',
  'profile:write',
  'registration:write',
  'classes:write',
  'evidence:submit',
  'honors:write',
  'evidence:upload',
  'legal:accept',
  'consent:evidence',
  // Phase 3
  'member:read',
  'member:write',
  'agenda:read',
  'push:register',
  'self:password',
  'self:preferences',
  'guardian_link:issue',
  // The own account (sessions, account deletion). Unknown-age principals only:
  // a teen, a guardian acting and a device never manage sessions or delete.
  'account:manage',
  // The member QR credential (token, card, PDF). Club data, so a teen without
  // a verified guardian and an unknown-age account never hold it.
  'credential:read',
  // Switch the active club assignment. Club data too: same holders as above,
  // minus the device.
  'club:context',
  // The own achievements (progress + catalog). Held by an ACTIVE teen and the
  // linked device ONLY: it replaces `member:read` on those routes so a guardian
  // acting and a pending teen (no club data) never gain them.
  'achievements:read',
  // Certificate import ("Carga por certificado") for the own account (every
  // handler resolves by `req.user.sub`). Held wherever the person has club data:
  // a guardian acting with VERIFIED consent, an ACTIVE teen and the linked device.
  // Never a pending guardian or a pending teen.
  'certificates:import',
  // Phase 4: a released adult reads the release state, adds an email and
  // exports their data. Held by `released_user` ONLY.
  'release:read',
  'release:email',
  'data:export',
] as const;

export type ActingForScope = (typeof ACTING_FOR_SCOPES)[number];

/**
 * `pending` consent: what is needed to finish registration (read, profile,
 * post-registration steps 1-3 which create the club request, legal acceptance)
 * plus the signed-form upload while acting.
 */
export const GUARDIAN_PENDING_SCOPES = [
  'self:read',
  'health:read',
  'profile:write',
  'registration:write',
  'legal:accept',
  'consent:evidence',
  'credential:read',
  'club:context',
] as const satisfies readonly ActingForScope[];

/**
 * `verified` consent adds classes, honors and evidence (only useful after club
 * approval). It is NO LONGER an alias of the whole vocabulary: the Phase 3 teen
 * and device scopes (member:*, agenda:read, push:register, self:password,
 * self:preferences, guardian_link:issue) must never reach a guardian.
 */
export const GUARDIAN_VERIFIED_SCOPES = [
  'self:read',
  'health:read',
  'profile:write',
  'registration:write',
  'classes:write',
  'evidence:submit',
  'honors:write',
  'evidence:upload',
  'legal:accept',
  'consent:evidence',
  'credential:read',
  'club:context',
  'certificates:import',
] as const satisfies readonly ActingForScope[];

/**
 * A teen with NO verified non-custodian guardian (pending-guardian mode): finish
 * registration, issue a guardian link code, change the own password, receive
 * the reminder pushes. No club data at all.
 */
export const TEEN_PENDING_SCOPES = [
  'self:read',
  'health:read',
  'profile:write',
  'registration:write',
  'legal:accept',
  'guardian_link:issue',
  'self:password',
  'self:preferences',
  'push:register',
] as const satisfies readonly ActingForScope[];

/**
 * A teen frozen at day 90 without a verified guardian (`frozen_reason =
 * 'pending_guardian'`, never auto-deleted). Same surface as pending-guardian
 * mode PLUS `account:manage`: the person (and only the person) can end their own
 * account (DELETE /auth/me) and manage their sessions while paused.
 */
export const TEEN_PENDING_FROZEN_SCOPES = [
  ...TEEN_PENDING_SCOPES,
  'account:manage',
] as const satisfies readonly ActingForScope[];

/** A teen with a verified guardian: the full member app minus sensitive routes. */
export const TEEN_SCOPES = [
  'self:read',
  'health:read',
  'profile:write',
  'registration:write',
  'classes:write',
  'evidence:submit',
  'honors:write',
  'evidence:upload',
  'legal:accept',
  'member:read',
  'member:write',
  'agenda:read',
  'push:register',
  'self:password',
  'self:preferences',
  'credential:read',
  'club:context',
  'achievements:read',
  'certificates:import',
] as const satisfies readonly ActingForScope[];

/**
 * Phase 3b: an under-13 child's paired phone. Replaces the Phase 2
 * LINKED_DEVICE_SCOPES. `health:read` and `classes:write` are deliberately absent
 * (the device submits class sections and honors through the narrower
 * `evidence:submit`). It adds the own
 * honors (`honors:write`; the instructor proposal is `member:write` and stays
 * out), the own achievements and the certificate import.
 */
export const DEVICE_SCOPES = [
  'self:read',
  'honors:write',
  'evidence:upload',
  'evidence:submit',
  'achievements:read',
  'certificates:import',
  'push:register',
  'agenda:read',
  'credential:read',
] as const satisfies readonly ActingForScope[];

/**
 * Unknown age (NULL birthday, post-registration open). The pending-teen
 * onboarding surface (finish post-registration, own profile and health data,
 * legal acceptance, password, push token) plus `account:manage` (sessions and
 * account deletion: an adult who signs up must still be able to leave). No
 * club data, no guardian link codes, no notification preferences. Never wider
 * than TEEN_PENDING_SCOPES apart from `account:manage`.
 */
export const AGE_UNKNOWN_SCOPES = [
  'self:read',
  'health:read',
  'profile:write',
  'registration:write',
  'legal:accept',
  'self:password',
  'push:register',
  'account:manage',
] as const satisfies readonly ActingForScope[];

/**
 * Released adult (Phase 4) that still has to accept the fresh terms / add an
 * email: read the release state, accept (legal), add an email (+ send the
 * verification mail), export data and manage the own account (delete, sessions).
 * No club data, nothing else.
 */
export const RELEASED_PENDING_SCOPES = [
  'release:read',
  'legal:accept',
  'release:email',
  'data:export',
  'account:manage',
] as const satisfies readonly ActingForScope[];

/**
 * Released adult that was frozen (ruling R1 THAW + R6): the SAME set as pending.
 * A frozen person must be able to accept the terms and add an email to be
 * unfrozen, besides exporting data and deleting the account. Frozen never
 * blocks login and is never auto-purged.
 */
export const RELEASED_FROZEN_SCOPES = [
  ...RELEASED_PENDING_SCOPES,
] as const satisfies readonly ActingForScope[];

/** Release phase of a `released_user` principal. */
export type ReleasePhase = 'pending' | 'frozen';

/** Supervision state of a `supervised_user` principal. */
export type SupervisionStatus = 'pending_guardian' | 'active';

export interface AuthPrincipal {
  /** Subject (= the dependent while acting). */
  sub: string;
  userId: string;
  user_id: string;
  /** Null for dependents (no account email) and while acting. */
  email: string | null;
  mfa_pending: boolean;
  sid: string | null;
  kind: PrincipalKind;
  /** The real actor; equals `sub` for kind 'user'. */
  actor_sub: string;
  acting_for: boolean;
  /** Null = unrestricted (kind 'user'). */
  scopes: readonly ActingForScope[] | null;
  guardianship_id?: string;
  /** Consent state of the acted guardianship (only while acting). */
  consent_status?: 'pending' | 'verified';
  /** Only for kind 'supervised_user'. */
  supervision?: SupervisionStatus;
  /** Only for kind 'linked_device' (3b). */
  linked_device_id?: string;
  /** Only for kind 'released_user' (Phase 4). */
  release_phase?: ReleasePhase;
}

/**
 * Whether a route that is reachable by the principal may include CLUB data
 * (club name, section, role, club activities) in its response. False for a
 * teen without a verified guardian (FP3-03: "MUST NOT reach any club data",
 * also with an active assignment from before Phase 3, FP3-07) and for an
 * unknown-age account (AGE_UNKNOWN_SCOPES: no club data). A supervised
 * principal with no supervision status fails closed. Every other kind keeps
 * its behavior (the guardian acting rules are Phase 2's).
 */
export function principalSeesClubData(
  principal: Pick<AuthPrincipal, 'kind' | 'supervision'>,
): boolean {
  if (principal.kind === 'age_unknown_user') return false;
  // A released adult is not operating in the club until they accept (Phase 4).
  if (principal.kind === 'released_user') return false;
  // A linked device only authenticates while the child's pairing guardianship is
  // VERIFIED (the per-request device check enforces it), which is the same bar
  // as an `active` teen: the child sees its own club, within DEVICE_SCOPES.
  if (principal.kind === 'linked_device') return true;
  if (principal.kind === 'supervised_user') {
    return principal.supervision === 'active';
  }
  return true;
}

/** Request property that memoizes the resolved grant across guard re-runs. */
export const ACTING_GRANT_MEMO = Symbol('sacdia.acting_grant_memo');

/** Request property that memoizes the resolved supervised state across guard re-runs. */
export const SUPERVISED_STATE_MEMO = Symbol('sacdia.supervised_state_memo');

/** Request property that memoizes the device gate decision across guard re-runs. */
export const LINKED_DEVICE_MEMO = Symbol('sacdia.linked_device_memo');

/** Request property that memoizes a passed revocation check across guard re-runs. */
export const REVOCATION_CHECK_MEMO = Symbol('sacdia.revocation_check_memo');
