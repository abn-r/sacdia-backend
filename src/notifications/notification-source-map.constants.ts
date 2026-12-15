/**
 * Explicit mapping from notification source strings to mobile notification categories.
 *
 * RULES:
 * - Every source that can appear in a notifySafe / sendTo* call MUST have an entry here.
 * - The prefix convention (`category:action`) must match the category key exactly.
 * - If a source is not in this map, NotificationPreferencesService.isAllowedForUser()
 *   will fall back to prefix-matching. This map is used for validation and documentation.
 * - "admin:*" sources bypass opt-out checks entirely (see notification-preferences.service.ts).
 *
 * Category definitions (matches MOBILE_NOTIFICATION_CATEGORIES):
 *   activities   — activity events (meetings, reminders, creation)
 *   achievements — achievement unlocks and retroactive grants
 *   approvals    — membership requests, investiture approvals/rejections
 *   invitations  — club/unit invitations (reserved — not yet emitted)
 *   reminders    — calendar reminders for upcoming events
 *
 * Legacy backend categories also present in NOTIFICATION_CATEGORIES:
 *   investiture  — maps to 'approvals' (same user intent: approval/rejection flows)
 *   validation   — maps to 'approvals' (class/honor submission validation)
 *   requests     — maps to 'approvals' (transfer and assignment requests)
 *   camporees    — maps to 'activities' (event-based, treated as activities)
 *   units        — maps to 'approvals' (member-of-month, director notifications)
 */

import type { MobileNotificationCategory } from './notification-categories.constants';

/**
 * Map from source string (exact value passed to notifySafe / sendTo* calls)
 * to the corresponding mobile notification category.
 *
 * When a source is not in this map, `isAllowedForUser` defaults to
 * prefix-based category extraction and falls back to "allowed" if no match.
 * Keeping this map complete eliminates that ambiguity.
 */
export const NOTIFICATION_SOURCE_MAP: Readonly<
  Record<string, MobileNotificationCategory>
> = {
  // ---------------------------------------------------------------------------
  // activities — activity events
  // ---------------------------------------------------------------------------
  'activities:created': 'activities',
  'activities:reminder': 'activities',

  // ---------------------------------------------------------------------------
  // achievements — achievement unlocks
  // ---------------------------------------------------------------------------
  'achievements:unlock': 'achievements',
  'achievements:retroactive': 'achievements',
  'master_honors:awarded': 'achievements',
  'master_honors:recovered': 'achievements',
  'master_honors:not_current': 'achievements',

  // ---------------------------------------------------------------------------
  // approvals — investiture, validation, requests, membership
  // ---------------------------------------------------------------------------
  // Investiture flow. submitted, club_approved, coordinator_approved and
  // field_approved belong to the old pipeline: they stay so inbox notifications
  // already stored still resolve their category, but nothing emits them since
  // phase 8. invested and rejected are still emitted by the authorization flow.
  'investiture:submitted': 'approvals',
  'investiture:club_approved': 'approvals',
  'investiture:coordinator_approved': 'approvals',
  'investiture:field_approved': 'approvals',
  'investiture:invested': 'approvals',
  'investiture:rejected': 'approvals',
  // Validation (class and honor submission review). The class_* entries are kept
  // for already stored notifications only; nothing emits them since phase 8.
  'validation:class_submitted': 'approvals',
  'validation:class_approved': 'approvals',
  'validation:class_rejected': 'approvals',
  'validation:honor_submitted': 'approvals',
  'validation:honor_approved': 'approvals',
  'validation:honor_rejected': 'approvals',
  // Transfer and assignment requests
  'requests:transfer_created': 'approvals',
  'requests:transfer_approved': 'approvals',
  'requests:transfer_rejected': 'approvals',
  'requests:assignment_created': 'approvals',
  'requests:assignment_approved': 'approvals',
  'requests:assignment_rejected': 'approvals',
  // Membership requests
  'membership_requests:new_request': 'approvals',
  // Annual club enrollment approved / rejected (to the director and the submitter)
  'club-enrollments:reviewed': 'approvals',
  // Family profiles (guardian-facing; never re-fanned-out by the dependent
  // push router, which skips the whole `family:` prefix)
  'family:custody_transferred': 'approvals',
  'family:evidence_uploaded': 'approvals',
  'family:consent_verified': 'approvals',
  // Phase 3a. `family:security` is MANDATORY (see MANDATORY_SOURCE_PREFIXES):
  // the category only decides where it shows in the app, a guardian cannot mute
  // it. Reminders to the teen / nudges to the guardian are ordinary reminders.
  'family:security': 'approvals',
  'family:guardian_linked': 'approvals',
  'family:teen_reminder': 'reminders',
  'family:age_nudge': 'reminders',
  // Phase 4 (release at majority). `family:majority` is MANDATORY: these notices
  // affect the account (legal acceptance, freeze), nobody can mute them.
  'family:majority:notice': 'approvals',
  'family:majority:released': 'approvals',
  'family:majority:reminder': 'reminders',
  'family:majority:frozen': 'approvals',
  'family:majority:handover': 'approvals',
  // Member-of-month (director notification = approval-adjacent)
  'units:member_of_month': 'approvals',
  'units:member_of_month_director': 'approvals',

  // ---------------------------------------------------------------------------
  // reminders — calendar and event reminders
  // ---------------------------------------------------------------------------
  'camporees:late_enrollment': 'reminders',
  'camporees:late_payment': 'reminders',
  'monthly_reports:reminder': 'reminders',
  // Month-end nudge to register finance movements (treasury + director)
  'finances:reminder': 'reminders',
  // Insurance purchase deadline: section leadership (4 moments) and the d7
  // summary to the Local Field
  'insurance:deadline_reminder:d30': 'reminders',
  'insurance:deadline_reminder:d7': 'reminders',
  'insurance:deadline_reminder:d0': 'reminders',
  'insurance:deadline_reminder:after': 'reminders',
  'insurance:deadline_summary': 'reminders',
  'system_alert:cron_failure': 'reminders',

  // ---------------------------------------------------------------------------
  // invitations — reserved for future use
  // ---------------------------------------------------------------------------
  // 'invitations:club_invite': 'invitations',
  // 'invitations:unit_invite': 'invitations',
} as const;

/**
 * Look up the mobile category for a given notification source.
 *
 * Returns `undefined` if the source is not explicitly mapped.
 * Callers should treat an unmapped source as "unknown category" —
 * use the existing prefix-extraction fallback in NotificationPreferencesService
 * for backward compatibility, but log a warning so new sources get added here.
 */
export function getCategoryForSource(
  source: string | undefined | null,
): MobileNotificationCategory | undefined {
  if (!source) return undefined;
  return NOTIFICATION_SOURCE_MAP[source];
}

/**
 * Sources that are explicitly excluded from all user opt-out filtering and from
 * the global category switch. They are sent regardless of
 * notification_preferences settings:
 *  - `admin`: admin-initiated sends;
 *  - `family:security`: security notices to the guardians of a supervised teen
 *    (new session, password change/reset, lockout, login enabled/disabled). A
 *    guardian must never be able to mute these;
 *  - `family:majority`: release-at-majority notices (30-day notice, released,
 *    reminders, freeze, claim-code handover). They concern the legal status of
 *    the account, so they cannot be muted.
 * A prefix matches the source itself and anything below it (`prefix:...`).
 */
export const MANDATORY_SOURCE_PREFIXES = [
  'admin',
  'family:security',
  'family:majority',
] as const;

/** @deprecated use {@link MANDATORY_SOURCE_PREFIXES}. */
export const ADMIN_SOURCE_PREFIXES = MANDATORY_SOURCE_PREFIXES;

/** True when the source can never be opted out of. */
export function isMandatorySource(source: string | undefined | null): boolean {
  if (!source) return false;
  return MANDATORY_SOURCE_PREFIXES.some(
    (prefix) => source === prefix || source.startsWith(`${prefix}:`),
  );
}

/**
 * Validate whether a source string has been explicitly mapped.
 * Used in tests to ensure all callsite sources are covered.
 */
export function isSourceMapped(source: string): boolean {
  return Object.prototype.hasOwnProperty.call(NOTIFICATION_SOURCE_MAP, source);
}
