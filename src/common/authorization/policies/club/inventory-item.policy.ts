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

export class InventoryItemPolicy implements ResourcePolicy<'inventory_item'> {
  readonly type = 'inventory_item' as const;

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
    const scope = await this.resolveInventoryItemScope(request, resource);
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

  private async resolveInventoryItemScope(
    request: any,
    resource: AuthorizationResourceMetadata,
  ): Promise<ResolvedInstanceScope> {
    const inventoryId = getRequiredNumericValue(
      getRequestValue(request, 'param', resource.idParam ?? 'id'),
      'Inventory item ID not found in request',
    );

    const inventoryItem = await this.prisma.club_inventory.findUnique({
      where: { club_inventory_id: inventoryId },
      select: {
        club_section_id: true,
        club_sections: {
          select: {
            club_section_id: true,
            main_club_id: true,
            club_type_id: true,
          },
        },
      },
    });

    if (!inventoryItem) {
      throw new AppNotFoundException(ErrorCode.INVENTORY_NOT_FOUND);
    }

    return buildInstanceScopeFromSection(inventoryItem.club_sections);
  }
}
