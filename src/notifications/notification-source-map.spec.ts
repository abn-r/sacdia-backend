/**
 * Tests for notification-source-map.constants.ts
 *
 * Verifies that all known callsite source strings are explicitly mapped,
 * that the mapping resolves to the correct mobile category, and that
 * unknown sources return undefined.
 */
import {
  ADMIN_SOURCE_PREFIXES,
  MANDATORY_SOURCE_PREFIXES,
  NOTIFICATION_SOURCE_MAP,
  getCategoryForSource,
  isMandatorySource,
  isSourceMapped,
} from './notification-source-map.constants';
import { MOBILE_NOTIFICATION_CATEGORIES } from './notification-categories.constants';

describe('notification-source-map', () => {
  describe('NOTIFICATION_SOURCE_MAP completeness', () => {
    it('every mapped category is a valid MOBILE_NOTIFICATION_CATEGORY', () => {
      const validCategories = new Set(MOBILE_NOTIFICATION_CATEGORIES);
      for (const [_source, category] of Object.entries(
        NOTIFICATION_SOURCE_MAP,
      )) {
        expect(validCategories).toContain(category);
      }
    });

    it('all known callsite sources are in the map', () => {
      const knownSources = [
        // activities
        'activities:created',
        'activities:reminder',
        // achievements
        'achievements:unlock',
        'achievements:retroactive',
        // approvals — investiture
        'investiture:submitted',
        'investiture:club_approved',
        'investiture:coordinator_approved',
        'investiture:field_approved',
        'investiture:invested',
        'investiture:rejected',
        // approvals — validation
        'validation:class_submitted',
        'validation:class_approved',
        'validation:class_rejected',
        'validation:honor_submitted',
        'validation:honor_approved',
        'validation:honor_rejected',
        // approvals — requests
        'requests:transfer_created',
        'requests:transfer_approved',
        'requests:transfer_rejected',
        'requests:assignment_created',
        'requests:assignment_approved',
        'requests:assignment_rejected',
        // approvals — membership requests
        'membership_requests:new_request',
        // approvals — family profiles
        'family:custody_transferred',
        'family:evidence_uploaded',
        'family:consent_verified',
        // achievements — master honors
        'master_honors:awarded',
        'master_honors:recovered',
        'master_honors:not_current',
        // approvals — units
        'units:member_of_month',
        'units:member_of_month_director',
        // reminders — camporees
        'camporees:late_enrollment',
        'camporees:late_payment',
        // reminders — monthly reports
        'monthly_reports:reminder',
        // reminders — finances and insurance deadlines
        'finances:reminder',
        'insurance:deadline_reminder:d30',
        'insurance:deadline_reminder:d7',
        'insurance:deadline_reminder:d0',
        'insurance:deadline_reminder:after',
        'insurance:deadline_summary',
        // system alerts
        'system_alert:cron_failure',
      ];

      for (const source of knownSources) {
        expect(isSourceMapped(source)).toBe(true);
      }
    });
  });

  describe('getCategoryForSource', () => {
    it.each([
      ['activities:created', 'activities'],
      ['activities:reminder', 'activities'],
      ['achievements:unlock', 'achievements'],
      ['achievements:retroactive', 'achievements'],
      ['investiture:submitted', 'approvals'],
      ['investiture:club_approved', 'approvals'],
      ['investiture:coordinator_approved', 'approvals'],
      ['investiture:field_approved', 'approvals'],
      ['investiture:invested', 'approvals'],
      ['investiture:rejected', 'approvals'],
      ['validation:class_submitted', 'approvals'],
      ['validation:class_approved', 'approvals'],
      ['validation:class_rejected', 'approvals'],
      ['validation:honor_submitted', 'approvals'],
      ['validation:honor_approved', 'approvals'],
      ['validation:honor_rejected', 'approvals'],
      ['requests:transfer_created', 'approvals'],
      ['requests:transfer_approved', 'approvals'],
      ['requests:transfer_rejected', 'approvals'],
      ['requests:assignment_created', 'approvals'],
      ['requests:assignment_approved', 'approvals'],
      ['requests:assignment_rejected', 'approvals'],
      ['membership_requests:new_request', 'approvals'],
      ['master_honors:awarded', 'achievements'],
      ['master_honors:recovered', 'achievements'],
      ['master_honors:not_current', 'achievements'],
      ['units:member_of_month', 'approvals'],
      ['units:member_of_month_director', 'approvals'],
      ['camporees:late_enrollment', 'reminders'],
      ['camporees:late_payment', 'reminders'],
      ['monthly_reports:reminder', 'reminders'],
      ['finances:reminder', 'reminders'],
      ['insurance:deadline_reminder:d30', 'reminders'],
      ['insurance:deadline_reminder:d7', 'reminders'],
      ['insurance:deadline_reminder:d0', 'reminders'],
      ['insurance:deadline_reminder:after', 'reminders'],
      ['insurance:deadline_summary', 'reminders'],
      ['system_alert:cron_failure', 'reminders'],
    ])('"%s" → "%s"', (source, expectedCategory) => {
      expect(getCategoryForSource(source)).toBe(expectedCategory);
    });

    it('returns undefined for unmapped sources', () => {
      expect(getCategoryForSource('unknown:source')).toBeUndefined();
      expect(getCategoryForSource('admin:broadcast')).toBeUndefined();
      expect(getCategoryForSource('admin:manual_send')).toBeUndefined();
    });

    it('returns undefined for null/undefined input', () => {
      expect(getCategoryForSource(null)).toBeUndefined();
      expect(getCategoryForSource(undefined)).toBeUndefined();
    });

    it('returns undefined for empty string', () => {
      expect(getCategoryForSource('')).toBeUndefined();
    });
  });

  describe('isSourceMapped', () => {
    it('returns true for mapped sources', () => {
      expect(isSourceMapped('activities:created')).toBe(true);
      expect(isSourceMapped('investiture:rejected')).toBe(true);
    });

    it('returns false for unmapped sources', () => {
      expect(isSourceMapped('admin:broadcast')).toBe(false);
      expect(isSourceMapped('totally:unknown')).toBe(false);
    });
  });

  describe('phase 3a family sources', () => {
    it('maps the security notice to approvals and teen reminders / age nudges to reminders', () => {
      expect(getCategoryForSource('family:security')).toBe('approvals');
      expect(getCategoryForSource('family:teen_reminder')).toBe('reminders');
      expect(getCategoryForSource('family:age_nudge')).toBe('reminders');
    });
  });

  describe('phase 4 majority release sources', () => {
    it.each([
      ['family:majority:notice', 'approvals'],
      ['family:majority:released', 'approvals'],
      ['family:majority:reminder', 'reminders'],
      ['family:majority:frozen', 'approvals'],
      ['family:majority:handover', 'approvals'],
    ])('maps %s to %s', (source, category) => {
      expect(getCategoryForSource(source)).toBe(category);
    });
  });

  describe('mandatory sources', () => {
    it('lists admin, family:security and family:majority', () => {
      expect([...MANDATORY_SOURCE_PREFIXES]).toEqual([
        'admin',
        'family:security',
        'family:majority',
      ]);
    });

    it.each([
      'admin',
      'admin:broadcast',
      'family:security',
      'family:majority:notice',
      'family:majority:reminder',
      'family:majority:frozen',
    ])('%s is mandatory', (source) => {
      expect(isMandatorySource(source)).toBe(true);
    });

    it.each([
      'family:evidence_uploaded',
      'family:consent_verified',
      'family:securityx',
      'family:majorityx',
      'administrator',
      'activities:created',
      '',
      null,
      undefined,
    ])('%p is NOT mandatory', (source) => {
      expect(isMandatorySource(source as string | null | undefined)).toBe(
        false,
      );
    });

    it('keeps the deprecated ADMIN_SOURCE_PREFIXES alias in sync', () => {
      expect(ADMIN_SOURCE_PREFIXES).toBe(MANDATORY_SOURCE_PREFIXES);
    });
  });
});
