import type { PrismaService } from '../../../../prisma/prisma.service';
import { activePastorDistrictIds } from '../../../../investiture-requests/investiture-pastor-eligibility';
import type { ResolvedAuthorizationProfile } from '../../../services/authorization-context.service';
import { ActorScope } from '../../actor-scope';
import { GlobalRole } from '../../roles';

/**
 * `pastorDistrict` routes: a GLOBAL pastor who can still authorize and serves
 * (`district_investiture_pastors`, active) the district of the club. Shared by
 * ClubPolicy and the activity policies so both read the same rule.
 */
export async function pastorServesClub(
  prisma: PrismaService | undefined,
  userId: string,
  resolved: ResolvedAuthorizationProfile,
  clubId: number,
): Promise<boolean> {
  if (!prisma || !ActorScope.from(resolved).hasRole(GlobalRole.PASTOR)) {
    return false;
  }
  const districtIds = await activePastorDistrictIds(prisma, userId);
  if (districtIds.length === 0) {
    return false;
  }
  const club = await prisma.clubs.findFirst({
    where: { club_id: clubId, districlub_type_id: { in: districtIds } },
    select: { club_id: true },
  });
  return club !== null;
}
