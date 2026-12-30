import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import {
  AssignmentQueryFinding,
  scanAssignmentQuerySource,
} from './club-assignment-effectivity.arch';
import { scanAssignmentRawSqlSource } from './club-assignment-effectivity.sql';

type AssignmentQueryIntent =
  'effectiveWhere' | 'workflowWhere' | 'historicalWhere';
type AssignmentQueryOwner = 'T08' | 'T09' | 'allowlist';
export type AssignmentQueryInventoryEntry = {
  path: string;
  intent: AssignmentQueryIntent;
  owner: AssignmentQueryOwner;
  count: number;
  digest: string;
};

const baseline = {
  'activities/activities-reminder.service.ts':
    'effectiveWhere|T09|2|2948ae2063cb',
  'activities/activities.service.ts': 'effectiveWhere|T09|4|6646d6eaec96',
  'admin/admin-reference.service.ts': 'effectiveWhere|T09|1|f9e0a7b798f8',
  'admin/admin-users.service.ts': 'effectiveWhere|T09|5|a9fbcc89fa75',
  'analytics/analytics.service.ts': 'effectiveWhere|T09|9|01ab8142bda8',
  'analytics/operations-dashboard.repository.ts':
    'effectiveWhere|T09|5|b1e4bbcd3060',
  'annual-folders/annual-folders.service.ts':
    'effectiveWhere|T08|2|afd1c18e8edc',
  'annual-folders/score-calculators/sacdia-operational-usage-score.ts':
    'effectiveWhere|T09|1|631fd5c0cd5c',
  'annual-membership/annual-membership-policy.service.ts':
    'workflowWhere|allowlist|6|59d5afe638ee',
  'annual-membership/annual-membership.service.ts':
    'workflowWhere|allowlist|6|1f3112215c08',
  'auth/auth.service.ts': 'workflowWhere|allowlist|1|b009730e67d9',
  'camporee-scoring/camporee-scoring.service.ts':
    'effectiveWhere|T09|1|7e83a87c1703',
  'camporees/camporees.service.ts': 'workflowWhere|allowlist|2|090cfe32db47',
  'classes/class-counselor-assignments.service.ts':
    'effectiveWhere|T08|1|94591f7414a0',
  'classes/class-progress-access.service.ts':
    'effectiveWhere|T08|2|5e737d2c3093',
  'classes/class-progress-scope.service.ts':
    'effectiveWhere|T08|3|93f3d967bce4',
  'classes/class-requirement-eligibility.service.ts':
    'effectiveWhere|T08|2|a3be28c9e1b2',
  'certifications/eligibility/eligibility-rule-handlers.ts':
    'effectiveWhere|T08|2|9841f0b29dc2',
  // Club list signals: year-scoped enrollment-cycle roster (members, director
  // name, not-enrolled) shown on the managed list; grants no authority.
  'clubs/club-list-signals.service.ts':
    'workflowWhere|allowlist|1|ab8166469074',
  'clubs/club-role-candidates.queries.ts':
    'workflowWhere|allowlist|5|ab52328faa97',
  'clubs/clubs.service.ts': 'effectiveWhere|T08|10|22bb744143d6',
  'clubs/director-designation.service.ts':
    'workflowWhere|allowlist|2|b32d443733e9',
  // Institutional certificate detail: club shown next to the applicant
  // (most recent active assignment); display only, grants no authority.
  'certificate-bulk-imports/institutional-certificate-requests.service.ts':
    'workflowWhere|allowlist|1|30f12af04de9',
  'common/authorization/actor-section-scope.ts':
    'effectiveWhere|T09|1|38b239a32e23',
  'common/authorization/periodic-report-people.ts':
    'historicalWhere|allowlist|3|9a554caf4e7b',
  'common/authorization/resource-reach-scope.ts':
    'effectiveWhere|T09|1|1e32bc26c5d6',
  // Review queue filters (evidence review, instructor proposals): the queue
  // reach is the member's active assignment inside the actor scope, same
  // predicate the evidence-review service already carried.
  'common/review-queue/review-queue-filters.ts':
    'effectiveWhere|T09|3|e5b4c4b419a4',
  'common/authorization/reviewer-scope.service.ts':
    'effectiveWhere|T08|1|abb390052cb4',
  'common/authorization/section-board-snapshot.service.ts':
    'effectiveWhere|T08|1|b99ebbdc1863',
  'common/authorization/service-credential-review-scope.service.ts':
    'effectiveWhere|T09|4|f7022a4fcd63',
  'common/authorization/target-user-scope.ts':
    'effectiveWhere|T08|2|d9bddbedb9d2',
  // Cargas por certificado: sección de club actual del miembro, solo para
  // mostrar y filtrar la cola del revisor; no concede autoridad.
  'common/authorization/member-active-club.ts':
    'effectiveWhere|T09|1|8b594a7d387a',
  'common/authorization/member-territory-scope.service.ts':
    'effectiveWhere|T09|2|965a3a25e9b6',
  'common/authorization/notification-audience-scope.ts':
    'effectiveWhere|T09|6|d2439c28f630',
  'common/guards/club-roles.guard.ts': 'effectiveWhere|T08|1|1c6ca3b5c753',
  'common/authorization/policies/club/investiture-enrollment.policy.ts':
    'effectiveWhere|T08|1|a6d7f2a02d66',
  'common/authorization/policies/club/member-assignment-scopes.ts':
    'effectiveWhere|T08|1|b10da911cdc5',
  'common/authorization/section-member-access.ts':
    'effectiveWhere|T08|1|262b9e188dcc',
  'common/services/authorization-context.service.ts':
    'effectiveWhere|T08|1|756a9b39f554',
  'common/authorization/active-member-sections.ts':
    'effectiveWhere|T09|2|b3599050c10d',
  'coordination/actor-section-scope.service.ts':
    'effectiveWhere|T09|1|fcb522b8aa1c',
  'coordination/coordination.service.ts': 'effectiveWhere|T08|2|4019a2c273a3',
  'dashboard/dashboard.service.ts': 'effectiveWhere|T08|1|51b3665e8f7d',
  'evidence-review/evidence-review.service.ts':
    'effectiveWhere|T09|1|ee045a6063cd',
  'field-payment-orders/fulfillment/camporee-fulfillment.service.ts':
    'effectiveWhere|T09|1|937b312a4f96',
  'field-payment-orders/insurance-coverage-territory.service.ts':
    'effectiveWhere|T09|1|04e0b737bf59',
  'field-payment-orders/insurance-coverage.service.ts':
    'effectiveWhere|T09|3|1d5c928cf009',
  'guardianships/guardianship-queries.ts':
    'workflowWhere|allowlist|3|5acfc142566f',
  'guardianships/director-dependents.service.ts':
    'workflowWhere|allowlist|1|85e349b66389',
  'guardianships/guardian-summary.service.ts':
    'effectiveWhere|allowlist|1|3affa23bfc46',
  'honors/honor-validation-workflow.service.ts':
    'effectiveWhere|T08|2|908850caceca',
  // Third site: the honor validator's club role, shown next to their name in
  // the member's history; display only, grants no authority.
  'honors/honors.service.ts': 'effectiveWhere|T08|3|8e921a38868a',
  'honors/master-honors-evaluator.service.ts':
    'effectiveWhere|T08|2|637369e238ef',
  'honors/master-honors.service.ts': 'effectiveWhere|T08|2|2741ba22d4d7',
  'insurance/insurance.service.ts': 'effectiveWhere|T09|3|c096d03cb707',
  'investiture/investiture.service.ts': 'effectiveWhere|T08|2|130ddfc774da',
  'investiture-requests/investiture-authorization-requests.service.ts':
    'historicalWhere|allowlist|5|619bfde7ccc3',
  'investiture-requests/investiture-communications.loader.ts':
    'effectiveWhere|T09|1|75a40441727f',
  'investiture-requests/investiture-presentation-context.ts':
    'historicalWhere|allowlist|2|aaf0b4f4e058',
  'member-of-month/member-of-month.service.ts':
    'effectiveWhere|T09|2|1364bd99a9db',
  'membership-requests/membership-request-cancellation.ts':
    'workflowWhere|allowlist|2|fa70b81836f8',
  'membership-requests/membership-requests.service.ts':
    'workflowWhere|allowlist|17|e583dfcfd8d8',
  'monthly-reports/monthly-reports.service.ts':
    'effectiveWhere|T09|3|eb81d3c23f25',
  'notifications/notifications.processor.ts':
    'effectiveWhere|T09|3|01191f80dcbd',
  'notifications/notifications.service.ts': 'effectiveWhere|T09|2|9b836c5428ba',
  'post-registration/post-registration.service.ts':
    'workflowWhere|allowlist|4|670ca6c112cc',
  'qr/qr.service.ts': 'effectiveWhere|T08|3|fb413b5f37eb',
  'rankings/member-rankings/services/enrollment-club-resolver.service.ts':
    'effectiveWhere|T08|1|11a310c43604',
  'rbac/rbac.service.ts': 'effectiveWhere|T08|5|84eb20317b9d',
  'rbac/role-holder-assignment.ts': 'workflowWhere|allowlist|1|6330fca54eb1',
  'requests/requests.service.ts': 'effectiveWhere|T08|9|dfcece1b51a2',
  'scoring-categories/scoring-categories.service.ts':
    'effectiveWhere|T09|2|13fb6223b7d5',
  'support/support.service.ts': 'effectiveWhere|T09|1|1048e37fdce1',
  'units/units.service.ts': 'effectiveWhere|T08|1|46d392950956',
  'validation/validation.service.ts': 'effectiveWhere|T09|1|0e83c7546cf5',
  'year-cut/year-cut.service.ts': 'workflowWhere|allowlist|5|960b40bffab1',
  'year-end/year-end-commit.ts': 'workflowWhere|allowlist|6|fb3204201c7f',
  'year-end/year-end-overview.service.ts':
    'workflowWhere|allowlist|1|4374bfbf89dd',
} as const;

export const ASSIGNMENT_QUERY_INVENTORY: readonly AssignmentQueryInventoryEntry[] =
  Object.entries(baseline).map(([path, encoded]) => {
    const [intent, owner, count, digest] = encoded.split('|');
    return {
      path,
      intent: intent as AssignmentQueryIntent,
      owner: owner as AssignmentQueryOwner,
      count: Number(count),
      digest,
    };
  });

/** Exact infrastructure modules only — never a basename/prefix match. */
export const ASSIGNMENT_QUERY_SCANNER_INFRASTRUCTURE_FILES = new Set([
  'common/authorization/club-assignment-effectivity.arch.ts',
  'common/authorization/club-assignment-effectivity.inventory.ts',
  'common/authorization/club-assignment-effectivity.policy.ts',
  'common/authorization/club-assignment-effectivity.sql.ts',
]);

function sourceFiles(directory: string, sourceRoot = directory): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path, sourceRoot);
    const relativePath = relative(sourceRoot, path).split(sep).join('/');
    return entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.spec.ts') &&
      !ASSIGNMENT_QUERY_SCANNER_INFRASTRUCTURE_FILES.has(relativePath)
      ? [path]
      : [];
  });
}

export function scanAssignmentQueries(
  sourceRoot: string,
): AssignmentQueryFinding[] {
  return sourceFiles(sourceRoot).flatMap((path) => {
    const source = readFileSync(path, 'utf8');
    const relativePath = relative(sourceRoot, path).split(sep).join('/');
    return [
      ...scanAssignmentQuerySource(relativePath, source),
      ...scanAssignmentRawSqlSource(relativePath, source),
    ];
  });
}

function digest(findings: readonly AssignmentQueryFinding[]): string {
  return createHash('sha256')
    .update(
      findings
        .map(({ kind, fingerprint }) => `${kind}:${fingerprint}`)
        .sort()
        .join('\n'),
    )
    .digest('hex')
    .slice(0, 12);
}

export function assertAssignmentQueryInventory(
  findings: readonly AssignmentQueryFinding[],
  inventory: readonly AssignmentQueryInventoryEntry[],
): void {
  const expected = new Map(inventory.map((entry) => [entry.path, entry]));
  const actual = new Map<string, AssignmentQueryFinding[]>();
  for (const finding of findings) {
    actual.set(finding.path, [...(actual.get(finding.path) ?? []), finding]);
  }
  const unclassified = [...actual.entries()].filter(
    ([path]) => !expected.has(path),
  );
  if (unclassified.length) {
    const details = unclassified
      .flatMap(([path, rows]) =>
        rows.map(({ line, kind }) => `${path}:${line} (${kind})`),
      )
      .join(', ');
    throw new Error(`Unclassified club assignment predicate: ${details}`);
  }
  for (const entry of inventory) {
    const rows = actual.get(entry.path) ?? [];
    const actualDigest = digest(rows);
    if (rows.length !== entry.count || actualDigest !== entry.digest) {
      throw new Error(
        `Stale club assignment inventory: ${entry.path} expected ${entry.count}/${entry.digest}, received ${rows.length}/${actualDigest}`,
      );
    }
  }
}
