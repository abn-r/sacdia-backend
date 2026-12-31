/**
 * Canonical form of an email: trimmed and lowercased. Every email that is
 * stored or used for a lookup goes through this, so `Ana@X.com` and
 * `ana@x.com` are the same account.
 */
export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

/** class-transformer `@Transform` callback: normalizes strings, passes the rest through. */
export const normalizeEmailTransform = ({
  value,
}: {
  value: unknown;
}): unknown => (typeof value === 'string' ? normalizeEmail(value) : value);

/**
 * Like {@link normalizeEmailTransform} but for fields that may hold a login
 * handle too: only a value with '@' is lowercased, anything else is just
 * trimmed (handle handling stays where it was).
 */
export const normalizeEmailOrHandleTransform = ({
  value,
}: {
  value: unknown;
}): unknown => {
  if (typeof value !== 'string') return value;
  return value.includes('@') ? normalizeEmail(value) : value.trim();
};
