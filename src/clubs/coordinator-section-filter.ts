/** What ClubPolicy leaves on the request after the coordinator path. */
export type CoordinatorSectionRequest = {
  coordinatorSectionGrant?: boolean;
  coordinatorSectionIds?: number[];
};

/**
 * Sections a club read is narrowed to: the coordinator's covered sections
 * when the request got in only through the coordinator path (see ClubPolicy),
 * undefined (whole club) otherwise.
 */
export function coordinatorSectionFilter(
  request: CoordinatorSectionRequest | undefined,
): number[] | undefined {
  if (request?.coordinatorSectionGrant !== true) return undefined;
  return Array.isArray(request.coordinatorSectionIds)
    ? request.coordinatorSectionIds
    : [];
}
