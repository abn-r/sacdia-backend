import { formatDateOnly } from './service-credentials.constants';

export type ServiceCredentialValidity =
  'none' | 'valid' | 'expiring' | 'expired';

export type ServiceCredentialFileKind = 'pdf' | 'image';

export type ServiceCredentialClubType =
  'aventureros' | 'conquistadores' | 'guias-mayores';

const CLUB_TYPE_BY_NAME: Record<string, ServiceCredentialClubType> = {
  aventureros: 'aventureros',
  conquistadores: 'conquistadores',
  'guias mayores': 'guias-mayores',
};

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'heic']);

/**
 * Validity of an approved credential. Date-only, like the role-requirement
 * evaluator: expiring today is still valid, so `expired` is `expires < today`
 * and `expiring` is `today <= expires <= horizon`.
 */
export function validityOf(
  expiresAt: Date | null,
  today: string,
  horizon: string,
): ServiceCredentialValidity {
  const expires = formatDateOnly(expiresAt);
  if (expires === null) return 'none';
  if (expires < today) return 'expired';
  if (expires <= horizon) return 'expiring';
  return 'valid';
}

export function fileKindOf(
  mimeType: string | null,
  filename: string | null,
): ServiceCredentialFileKind | null {
  const mime = mimeType?.toLowerCase() ?? '';
  if (mime === 'application/pdf') return 'pdf';
  if (mime.startsWith('image/')) return 'image';
  const extension = filename?.split('.').pop()?.toLowerCase() ?? '';
  if (extension === 'pdf') return 'pdf';
  if (IMAGE_EXTENSIONS.has(extension)) return 'image';
  return null;
}

/** Section type name («Guías Mayores») to its slug; null for an unknown type. */
export function clubTypeSlugOf(
  name: string | null | undefined,
): ServiceCredentialClubType | null {
  const key = (name ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toLowerCase();
  return CLUB_TYPE_BY_NAME[key] ?? null;
}

export type NeighborSource = {
  credential_id: string;
  status: string;
  created_at: Date;
  reviewed_at: Date | null;
};

export type CredentialNeighbor = {
  status: string;
  submitted_at: string;
  reviewed_at: string | null;
};

export function toNeighbor(row: NeighborSource): CredentialNeighbor {
  return {
    status: row.status,
    submitted_at: row.created_at.toISOString(),
    reviewed_at: row.reviewed_at ? row.reviewed_at.toISOString() : null,
  };
}

function chronological(a: NeighborSource, b: NeighborSource): number {
  return (
    a.created_at.getTime() - b.created_at.getTime() ||
    a.credential_id.localeCompare(b.credential_id)
  );
}

/**
 * `previous`: the most recent credential sent before `row`. `next`: the most
 * recent one sent after it (what the person did since). `siblings` must hold
 * the same owner and type, visible ones only.
 */
export function neighborsOf<T extends NeighborSource>(
  row: NeighborSource,
  siblings: readonly T[],
): { previous: CredentialNeighbor | null; next: CredentialNeighbor | null } {
  let previous: T | null = null;
  let next: T | null = null;
  for (const sibling of siblings) {
    if (sibling.credential_id === row.credential_id) continue;
    if (chronological(sibling, row) < 0) {
      if (previous === null || chronological(sibling, previous) > 0) {
        previous = sibling;
      }
    } else if (next === null || chronological(sibling, next) > 0) {
      next = sibling;
    }
  }
  return {
    previous: previous ? toNeighbor(previous) : null,
    next: next ? toNeighbor(next) : null,
  };
}
