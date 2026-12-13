import type { PrismaService } from '../../../../prisma/prisma.service';
import {
  AppException,
  AppForbiddenException,
  AppNotFoundException,
} from '../../../errors/app.exception';
import { ErrorCode } from '../../../errors/error-codes';
import type { AuthorizationResourceMetadata } from '../../../decorators/authorization-resource.decorator';
import { getRequestValue, getRequiredNumericValue } from '../request-values';
import type { PolicyContext, ResourcePolicy } from '../resource-policy';
import {
  buildInstanceScopeFromSection,
  type InstanceScopeValidator,
  type ResolvedInstanceScope,
} from '../scope/instance-scope';

export class InventoryInstancePolicy implements ResourcePolicy<'inventory_instance'> {
  readonly type = 'inventory_instance' as const;

  constructor(
    private readonly prisma: PrismaService,
    private readonly scopes: InstanceScopeValidator,
  ) {}

  /**
   * Club staff of the section or territory (`canManageClub`). Write routes
   * set `territoryAlsoRequires` (Materiales e inventario V2, D2) so a
   * territorial role without the write permission cannot write through the
   * territory branch, even when an active club role of the same user grants
   * it for its own club.
   */
  async resolve({
    userId,
    request,
    resolved,
    resource,
  }: PolicyContext): Promise<boolean> {
    const scope = await this.resolveInventoryInstanceScope(request, resource);
    try {
      return await this.scopes.validateInstanceScope(
        userId,
        resolved,
        scope,
        undefined,
        request,
        resource.territoryAlsoRequires,
      );
    } catch (error) {
      // The shared scope check names its territory denial after activities.
      if (
        error instanceof AppException &&
        error.code === ErrorCode.ACTIVITY_TERRITORY_READ_ONLY
      ) {
        throw new AppForbiddenException(
          ErrorCode.INVENTORY_TERRITORY_READ_ONLY,
        );
      }
      throw error;
    }
  }

  private async resolveInventoryInstanceScope(
    request: any,
    resource: AuthorizationResourceMetadata,
  ): Promise<ResolvedInstanceScope> {
    const sectionId = getRequiredNumericValue(
      getRequestValue(request, 'param', resource.idParam ?? 'clubId'),
      'Club section ID not found in request',
    );

    const section = await this.prisma.club_sections.findUnique({
      where: { club_section_id: sectionId },
      select: { club_section_id: true, main_club_id: true, club_type_id: true },
    });

    if (!section) {
      throw new AppNotFoundException(ErrorCode.CLUB_SECTION_NOT_FOUND);
    }

    return buildInstanceScopeFromSection(section);
  }
}
