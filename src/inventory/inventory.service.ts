import { Inject, Injectable, Logger } from '@nestjs/common';
import 'multer';
import { PrismaService } from '../prisma/prisma.service';
import { CreateItemDto } from './dto/create-item.dto';
import { UpdateItemDto } from './dto/update-item.dto';
import {
  AppBadRequestException,
  AppInternalServerErrorException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { TranslationService } from '../common/services/translation.service';
import {
  FILE_STORAGE_SERVICE,
  StorageBucketAlias,
} from '../common/services/file-storage.service';
import type { FileStorageService } from '../common/services/file-storage.service';
import {
  CatalogCacheService,
  CATALOG_CACHE_KEYS,
} from '../catalogs/catalog-cache.service';
import { decodeMultipartFileName } from '../common/utils/multipart-file-name';
import { setAuditClubId } from '../audit-logs/audit-request-context';

type InventoryEvidenceRow = {
  inventory_evidence_file_id: number;
  inventory_id: number;
  file_url: string;
  file_name: string;
  file_type: string;
  file_size: number | null;
  uploaded_by_id: string;
  uploaded_at: Date;
  active: boolean;
};

type InventoryEvidenceResponse = {
  evidence_id: number;
  inventory_id: number;
  url: string;
  file_name: string;
  file_type: string;
  file_size: number | null;
  uploaded_by_id: string;
  uploaded_at: Date;
  active: boolean;
};

type InventoryExtendedRow = {
  condition?: string | null;
  serial_number?: string | null;
  purchase_date?: Date | null;
  estimated_value?: { toNumber(): number } | number | null;
  location?: string | null;
  assigned_to?: string | null;
  notes?: string | null;
};

/** Extended fields compared/persisted on update, in the order they are logged. */
const EXTENDED_STRING_FIELDS = [
  'serial_number',
  'location',
  'assigned_to',
  'notes',
] as const;

function toIsoDate(value: Date | null | undefined): string | null {
  return value ? value.toISOString().slice(0, 10) : null;
}

function toNumberOrNull(
  value: { toNumber(): number } | number | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  return typeof value === 'number' ? value : value.toNumber();
}

/**
 * Response shape for the extended item fields. `estimated_value` is a JSON
 * number (Prisma returns a Decimal) and `purchase_date` is a YYYY-MM-DD string.
 */
function serializeExtendedFields(item: InventoryExtendedRow) {
  return {
    condition: item.condition ?? 'bueno',
    serial_number: item.serial_number ?? null,
    purchase_date: toIsoDate(item.purchase_date),
    estimated_value: toNumberOrNull(item.estimated_value),
    location: item.location ?? null,
    assigned_to: item.assigned_to ?? null,
    notes: item.notes ?? null,
  };
}

@Injectable()
export class InventoryService {
  private readonly logger = new Logger(InventoryService.name);
  private static readonly MAX_EVIDENCE_FILES = 3;
  private static readonly EVIDENCE_URL_TTL_SECONDS = 15 * 60;
  private static readonly PROFILE_IMAGE_URL_TTL_SECONDS = 15 * 60;

  constructor(
    private readonly prisma: PrismaService,
    private readonly translationService: TranslationService,
    private readonly catalogCache: CatalogCacheService,
    @Inject(FILE_STORAGE_SERVICE)
    private readonly fileStorage: FileStorageService,
  ) {}

  // ========================================
  // INVENTORY ITEMS
  // ========================================

  /**
   * Listar items del inventario de una instancia/sección de club.
   *
   * @param clubSectionId ID de la sección operativa (`club_sections.club_section_id`).
   *                      El nombre legacy del path param es `clubId`, pero el
   *                      guard de permisos resuelve ese segmento como sección.
   * @param categoryId    Filtro opcional por categoría.
   */
  async findAllByClub(clubSectionId: number, categoryId?: number) {
    const section = await this.prisma.club_sections.findUnique({
      where: { club_section_id: clubSectionId },
      select: { club_section_id: true, main_club_id: true },
    });

    if (!section) {
      throw new AppNotFoundException(ErrorCode.INVENTORY_SECTION_NOT_FOUND);
    }

    const whereClause: any = {
      active: true,
      club_section_id: clubSectionId,
      ...(categoryId && { inventory_category_id: categoryId }),
    };

    const items = await this.prisma.club_inventory.findMany({
      where: whereClause,
      orderBy: [{ inventory_category_id: 'asc' }, { name: 'asc' }],
    });

    return {
      data: await this.serializeItems(items),
      meta: {
        total_items: items.length,
        total_value_estimated: null,
        club_id: section.main_club_id,
        club_section_id: section.club_section_id,
      },
    };
  }

  /**
   * Item list shape shared by the section list and the club overview:
   * translated category, extended fields and signed evidence URLs. Two
   * queries regardless of the number of items (categories, evidences).
   */
  async serializeItems(
    items: Array<
      InventoryExtendedRow & {
        club_inventory_id: number;
        name: string;
        description: string | null;
        inventory_category_id: number | null;
        amount: number | null;
        club_section_id: number | null;
        active: boolean;
        created_at: Date | null;
        modified_at: Date | null;
      }
    >,
  ) {
    // Obtener categorías únicas
    const locale = this.translationService.getCurrentLocale();
    const categoryIds = [
      ...new Set(items.map((i) => i.inventory_category_id).filter(Boolean)),
    ];
    const categoriesRaw = await this.prisma.inventory_categories.findMany({
      where: { inventory_category_id: { in: categoryIds as number[] } },
      select: {
        inventory_category_id: true,
        name: true,
        translations: {
          where: { locale },
          select: { locale: true, name: true },
        },
      },
    });
    const translatedCategories = this.translationService.translateMany(
      categoriesRaw,
      locale,
      ['name'],
      'translations',
    );

    const categoryMap = new Map(
      translatedCategories.map((c) => [c.inventory_category_id, c]),
    );
    const evidencesByInventoryId = await this.getEvidenceMap(
      items.map((item) => item.club_inventory_id),
    );

    return items.map((item) => {
      const category = item.inventory_category_id
        ? categoryMap.get(item.inventory_category_id)
        : null;
      return {
        inventory_id: item.club_inventory_id,
        name: item.name,
        description: item.description,
        inventory_category_id: item.inventory_category_id,
        category: category
          ? {
              category_id: category.inventory_category_id,
              name: category.name,
            }
          : null,
        amount: item.amount,
        club_section_id: item.club_section_id,
        ...serializeExtendedFields(item),
        active: item.active,
        created_at: item.created_at,
        updated_at: item.modified_at,
        evidences: evidencesByInventoryId.get(item.club_inventory_id) ?? [],
      };
    });
  }

  /**
   * Obtener detalles de un item específico
   */
  async findOne(inventoryId: number) {
    const item = await this.prisma.club_inventory.findUnique({
      where: { club_inventory_id: inventoryId },
    });

    if (!item) {
      throw new AppNotFoundException(ErrorCode.INVENTORY_NOT_FOUND);
    }

    // Obtener categoría si existe
    const localeForItem = this.translationService.getCurrentLocale();
    let category: {
      category_id: number;
      name: string;
      description: null;
    } | null = null;
    if (item.inventory_category_id) {
      const cat = await this.prisma.inventory_categories.findUnique({
        where: { inventory_category_id: item.inventory_category_id },
        select: {
          inventory_category_id: true,
          name: true,
          translations: {
            where: { locale: localeForItem },
            select: { locale: true, name: true },
          },
        },
      });
      if (cat) {
        const translatedCat = this.translationService.translateMany(
          [cat],
          localeForItem,
          ['name'],
          'translations',
        )[0];
        category = {
          category_id: translatedCat.inventory_category_id,
          name: translatedCat.name,
          description: null,
        };
      }
    }

    const evidences = await this.getEvidenceForInventory(inventoryId);
    const history = await this.getInventoryHistory(item.club_inventory_id);
    const createdBy = this.getHistoryActor(history, 'CREATE');
    const modifiedBy = this.getHistoryActor(history, 'UPDATE');

    return {
      inventory_id: item.club_inventory_id,
      name: item.name,
      description: item.description,
      inventory_category_id: item.inventory_category_id,
      category,
      amount: item.amount,
      club_section_id: item.club_section_id,
      ...serializeExtendedFields(item),
      active: item.active,
      created_at: item.created_at,
      updated_at: item.modified_at,
      created_by: createdBy,
      created_by_name: this.formatHistoryActorName(createdBy),
      modified_by: modifiedBy,
      modified_by_name: this.formatHistoryActorName(modifiedBy),
      evidences,
      photo_url: evidences[0]?.url ?? null,
      history,
    };
  }

  /**
   * Agregar nuevo item al inventario
   */
  async create(clubSectionId: number, dto: CreateItemDto, performedBy: string) {
    // Validar que la categoría existe
    const category = await this.prisma.inventory_categories.findUnique({
      where: { inventory_category_id: dto.inventory_category_id },
    });

    if (!category || !category.active) {
      throw new AppNotFoundException(ErrorCode.INVENTORY_CATEGORY_NOT_FOUND);
    }

    // Validar que la sección de club existe
    const section = await this.prisma.club_sections.findUnique({
      where: { club_section_id: clubSectionId },
    });

    if (!section) {
      throw new AppNotFoundException(ErrorCode.INVENTORY_SECTION_NOT_FOUND);
    }
    setAuditClubId(section.main_club_id);

    // Crear item
    const item = await this.prisma.club_inventory.create({
      data: {
        name: dto.name,
        description: dto.description,
        inventory_category_id: dto.inventory_category_id,
        amount: dto.amount,
        club_section_id: clubSectionId,
        ...(dto.condition !== undefined && { condition: dto.condition }),
        serial_number: dto.serial_number ?? null,
        purchase_date: this.parsePurchaseDate(dto.purchase_date),
        estimated_value: dto.estimated_value ?? null,
        location: dto.location ?? null,
        assigned_to: dto.assigned_to ?? null,
        notes: dto.notes ?? null,
        active: true,
      },
    });

    await this.logInventoryChange(
      item.club_inventory_id,
      'CREATE',
      [
        { field: 'name', oldValue: null, newValue: dto.name },
        { field: 'amount', oldValue: null, newValue: String(dto.amount ?? 0) },
      ],
      performedBy,
    );

    return {
      inventory_id: item.club_inventory_id,
      name: item.name,
      description: item.description,
      inventory_category_id: item.inventory_category_id,
      category: {
        category_id: category.inventory_category_id,
        name: category.name,
      },
      amount: item.amount,
      club_section_id: item.club_section_id,
      ...serializeExtendedFields(item),
      active: item.active,
      created_at: item.created_at,
      updated_at: item.modified_at,
      evidences: [],
      photo_url: null,
    };
  }

  /**
   * Actualizar un item del inventario
   */
  async update(inventoryId: number, dto: UpdateItemDto, performedBy: string) {
    // Verificar que el item existe
    const existingItem = await this.prisma.club_inventory.findUnique({
      where: { club_inventory_id: inventoryId },
      include: { club_sections: { select: { main_club_id: true } } },
    });

    if (!existingItem) {
      throw new AppNotFoundException(ErrorCode.INVENTORY_NOT_FOUND);
    }
    setAuditClubId(existingItem.club_sections?.main_club_id);

    // Si se actualiza la categoría, validar que existe
    if (dto.inventory_category_id) {
      const category = await this.prisma.inventory_categories.findUnique({
        where: { inventory_category_id: dto.inventory_category_id },
      });

      if (!category || !category.active) {
        throw new AppNotFoundException(ErrorCode.INVENTORY_CATEGORY_NOT_FOUND);
      }
    }

    // Calcular cambios antes de actualizar
    const changes: Array<{
      field: string;
      oldValue: string | null;
      newValue: string | null;
    }> = [];
    if (dto.name && dto.name !== existingItem.name) {
      changes.push({
        field: 'name',
        oldValue: existingItem.name,
        newValue: dto.name,
      });
    }
    if (
      dto.description !== undefined &&
      dto.description !== existingItem.description
    ) {
      changes.push({
        field: 'description',
        oldValue: existingItem.description ?? null,
        newValue: dto.description ?? null,
      });
    }
    if (
      dto.inventory_category_id &&
      dto.inventory_category_id !== existingItem.inventory_category_id
    ) {
      changes.push({
        field: 'inventory_category_id',
        oldValue: String(existingItem.inventory_category_id ?? ''),
        newValue: String(dto.inventory_category_id),
      });
    }
    if (dto.amount !== undefined && dto.amount !== existingItem.amount) {
      changes.push({
        field: 'amount',
        oldValue: String(existingItem.amount ?? 0),
        newValue: String(dto.amount),
      });
    }

    // Campos extendidos: undefined = sin cambio, null = limpiar (excepto condition)
    const extendedData: Record<string, unknown> = {};
    if (dto.condition !== undefined) {
      extendedData.condition = dto.condition;
      if (dto.condition !== existingItem.condition) {
        changes.push({
          field: 'condition',
          oldValue: existingItem.condition ?? null,
          newValue: dto.condition,
        });
      }
    }
    for (const field of EXTENDED_STRING_FIELDS) {
      const next = dto[field];
      if (next === undefined) continue;
      extendedData[field] = next;
      const previous = existingItem[field] ?? null;
      if (next !== previous) {
        changes.push({ field, oldValue: previous, newValue: next });
      }
    }
    if (dto.purchase_date !== undefined) {
      extendedData.purchase_date = this.parsePurchaseDate(dto.purchase_date);
      const previous = toIsoDate(existingItem.purchase_date);
      const next = dto.purchase_date ?? null;
      if (next !== previous) {
        changes.push({
          field: 'purchase_date',
          oldValue: previous,
          newValue: next,
        });
      }
    }
    if (dto.estimated_value !== undefined) {
      extendedData.estimated_value = dto.estimated_value;
      const previous = toNumberOrNull(existingItem.estimated_value);
      const next = dto.estimated_value ?? null;
      if (next !== previous) {
        changes.push({
          field: 'estimated_value',
          oldValue: previous === null ? null : String(previous),
          newValue: next === null ? null : String(next),
        });
      }
    }

    // Actualizar item
    const item = await this.prisma.club_inventory.update({
      where: { club_inventory_id: inventoryId },
      data: {
        ...(dto.name && { name: dto.name }),
        ...(dto.description !== undefined && { description: dto.description }),
        ...(dto.inventory_category_id && {
          inventory_category_id: dto.inventory_category_id,
        }),
        ...(dto.amount !== undefined && { amount: dto.amount }),
        ...extendedData,
      },
    });

    if (changes.length > 0) {
      await this.logInventoryChange(
        inventoryId,
        'UPDATE',
        changes,
        performedBy,
      );
    }

    // Obtener categoría si existe
    let category: { category_id: number; name: string } | null = null;
    if (item.inventory_category_id) {
      const cat = await this.prisma.inventory_categories.findUnique({
        where: { inventory_category_id: item.inventory_category_id },
      });
      if (cat) {
        category = {
          category_id: cat.inventory_category_id,
          name: cat.name,
        };
      }
    }

    return {
      inventory_id: item.club_inventory_id,
      name: item.name,
      description: item.description,
      inventory_category_id: item.inventory_category_id,
      category,
      amount: item.amount,
      club_section_id: item.club_section_id,
      ...serializeExtendedFields(item),
      active: item.active,
      created_at: item.created_at,
      updated_at: item.modified_at,
      evidences: await this.getEvidenceForInventory(item.club_inventory_id),
    };
  }

  /** YYYY-MM-DD -> Date at UTC midnight (Prisma maps it to a DATE column). */
  private parsePurchaseDate(value: string | null | undefined): Date | null {
    return value ? new Date(`${value}T00:00:00.000Z`) : null;
  }

  async uploadEvidence(
    inventoryId: number,
    performedBy: string,
    file: Express.Multer.File | undefined,
  ) {
    if (!file?.buffer) {
      throw new AppBadRequestException(
        ErrorCode.INVENTORY_EVIDENCE_FILE_REQUIRED,
      );
    }

    const item = await this.prisma.club_inventory.findUnique({
      where: { club_inventory_id: inventoryId },
      select: { club_inventory_id: true },
    });

    if (!item) {
      throw new AppNotFoundException(ErrorCode.INVENTORY_NOT_FOUND);
    }

    const evidenceClient = this.inventoryEvidenceClient();
    const activeCount = await evidenceClient.count({
      where: { inventory_id: inventoryId, active: true },
    });

    if (activeCount >= InventoryService.MAX_EVIDENCE_FILES) {
      throw new AppBadRequestException(
        ErrorCode.INVENTORY_EVIDENCE_LIMIT_EXCEEDED,
      );
    }

    const extension = this.resolveFileExtension(file);
    const objectKey = `inventory/${inventoryId}/evidence-${Date.now()}.${extension}`;
    const uploaded = await this.fileStorage.upload(
      StorageBucketAlias.EVIDENCE_FILES,
      objectKey,
      file.buffer,
      { contentType: file.mimetype },
    );

    try {
      const created = await evidenceClient.create({
        data: {
          inventory_id: inventoryId,
          file_url: uploaded.url,
          file_name: decodeMultipartFileName(file.originalname) || objectKey,
          file_type: file.mimetype,
          file_size: file.size,
          uploaded_by_id: performedBy,
          active: true,
        },
      });

      return this.mapEvidenceRow(created);
    } catch (error) {
      await this.fileStorage
        .deleteMany(StorageBucketAlias.EVIDENCE_FILES, [uploaded.key])
        .catch((deleteError) =>
          this.logger.warn(
            'Failed to cleanup inventory evidence after DB error',
            deleteError,
          ),
        );
      this.logger.error('Inventory evidence DB create failed', error);
      throw new AppInternalServerErrorException(ErrorCode.R2_UPLOAD_FAILED);
    }
  }

  /**
   * Eliminar un item del inventario (soft delete)
   */
  async delete(inventoryId: number, performedBy: string) {
    const item = await this.prisma.club_inventory.findUnique({
      where: { club_inventory_id: inventoryId },
      include: { club_sections: { select: { main_club_id: true } } },
    });

    if (!item) {
      throw new AppNotFoundException(ErrorCode.INVENTORY_NOT_FOUND);
    }
    setAuditClubId(item.club_sections?.main_club_id);

    await this.prisma.club_inventory.update({
      where: { club_inventory_id: inventoryId },
      data: { active: false },
    });

    await this.logInventoryChange(
      inventoryId,
      'DELETE',
      [{ field: 'active', oldValue: 'true', newValue: 'false' }],
      performedBy,
    );

    return {
      message: 'Inventory item deleted successfully',
    };
  }

  private inventoryEvidenceClient() {
    return (
      this.prisma as unknown as {
        inventory_evidence_files: {
          count(args: unknown): Promise<number>;
          create(args: unknown): Promise<InventoryEvidenceRow>;
          findMany(args: unknown): Promise<InventoryEvidenceRow[]>;
        };
      }
    ).inventory_evidence_files;
  }

  private async getEvidenceMap(inventoryIds: number[]) {
    const map = new Map<number, InventoryEvidenceResponse[]>();
    const uniqueIds = [...new Set(inventoryIds)].filter((id) => id > 0);
    if (uniqueIds.length === 0) return map;

    const rows = await this.inventoryEvidenceClient().findMany({
      where: {
        inventory_id: { in: uniqueIds },
        active: true,
      },
      orderBy: { uploaded_at: 'asc' },
    });

    for (const row of rows) {
      const mapped = await this.mapEvidenceRow(row);
      const current = map.get(row.inventory_id) ?? [];
      current.push(mapped);
      map.set(row.inventory_id, current);
    }

    return map;
  }

  private async getEvidenceForInventory(inventoryId: number) {
    const rows = await this.inventoryEvidenceClient().findMany({
      where: { inventory_id: inventoryId, active: true },
      orderBy: { uploaded_at: 'asc' },
    });

    return Promise.all(rows.map((row) => this.mapEvidenceRow(row)));
  }

  private async mapEvidenceRow(
    row: InventoryEvidenceRow,
  ): Promise<InventoryEvidenceResponse> {
    return {
      evidence_id: row.inventory_evidence_file_id,
      inventory_id: row.inventory_id,
      url: await this.resolveEvidenceUrl(row.file_url),
      file_name: row.file_name,
      file_type: row.file_type,
      file_size: row.file_size,
      uploaded_by_id: row.uploaded_by_id,
      uploaded_at: row.uploaded_at,
      active: row.active,
    };
  }

  private async resolveEvidenceUrl(value: string) {
    try {
      return await this.fileStorage.getSignedDownloadUrl(
        StorageBucketAlias.EVIDENCE_FILES,
        value,
        {
          expiresInSeconds: InventoryService.EVIDENCE_URL_TTL_SECONDS,
        },
      );
    } catch (error) {
      this.logger.warn(
        'Failed to resolve signed inventory evidence URL; returning stored value',
        error,
      );
      return value;
    }
  }

  private resolveFileExtension(file: Express.Multer.File) {
    const mimeToExt: Record<string, string> = {
      'image/jpeg': 'jpg',
      'image/jpg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp',
    };

    return mimeToExt[file.mimetype] ?? 'jpg';
  }

  // ========================================
  // INVENTORY HISTORY
  // ========================================

  /**
   * Registrar un cambio en el historial de un item de inventario
   */
  private async logInventoryChange(
    inventoryId: number,
    action: 'CREATE' | 'UPDATE' | 'DELETE',
    changes: Array<{
      field: string;
      oldValue: string | null;
      newValue: string | null;
    }>,
    performedBy: string,
  ): Promise<void> {
    if (changes.length === 0) return;

    await this.prisma.inventory_history.createMany({
      data: changes.map((change) => ({
        inventory_id: inventoryId,
        action,
        field_changed: change.field,
        old_value: change.oldValue,
        new_value: change.newValue,
        performed_by: performedBy,
      })),
    });
  }

  /**
   * Obtener el historial de cambios de un item de inventario
   */
  async getInventoryHistory(inventoryId: number) {
    const item = await this.prisma.club_inventory.findUnique({
      where: { club_inventory_id: inventoryId },
    });

    if (!item) {
      throw new AppNotFoundException(ErrorCode.INVENTORY_NOT_FOUND);
    }

    const records = await this.prisma.inventory_history.findMany({
      where: { inventory_id: inventoryId },
      orderBy: { created_at: 'desc' },
      include: {
        users: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
            user_image: true,
          },
        },
      },
    });

    return Promise.all(
      records.map(async (r) => ({
        history_id: r.history_id,
        action: r.action,
        field_changed: r.field_changed,
        old_value: r.old_value,
        new_value: r.new_value,
        performed_by: {
          user_id: r.users.user_id,
          name: r.users.name,
          paternal_last_name: r.users.paternal_last_name,
          avatar_url: await this.resolveProfileImageUrl(r.users.user_image),
        },
        created_at: r.created_at,
      })),
    );
  }

  private getHistoryActor(
    history: Array<{
      action: string;
      performed_by: {
        user_id: string;
        name: string | null;
        paternal_last_name: string | null;
        avatar_url?: string | null;
      } | null;
    }>,
    action: 'CREATE' | 'UPDATE' | 'DELETE',
  ) {
    return (
      history.find((record) => record.action === action)?.performed_by ?? null
    );
  }

  private formatHistoryActorName(
    actor: {
      name: string | null;
      paternal_last_name: string | null;
    } | null,
  ) {
    if (!actor) return null;
    const fullName = [actor.name, actor.paternal_last_name]
      .filter((value): value is string => Boolean(value?.trim()))
      .join(' ')
      .trim();
    return fullName || null;
  }

  private async resolveProfileImageUrl(userImage: string | null | undefined) {
    if (!userImage) return null;

    try {
      return await this.fileStorage.getSignedDownloadUrl(
        StorageBucketAlias.USER_PROFILES,
        userImage,
        {
          expiresInSeconds: InventoryService.PROFILE_IMAGE_URL_TTL_SECONDS,
        },
      );
    } catch (error) {
      this.logger.warn(
        'Failed to resolve signed inventory actor avatar URL; returning stored value',
        error,
      );
      return userImage;
    }
  }

  // ========================================
  // INVENTORY CATEGORIES
  // ========================================

  /**
   * Listar todas las categorías de inventario
   * Nota: Este endpoint debería estar en CatalogsService pero lo incluyo aquí por completitud
   */
  async findAllCategories() {
    return this.catalogCache.getOrSet(
      CATALOG_CACHE_KEYS.INVENTORY_CATEGORIES,
      () =>
        this.prisma.inventory_categories.findMany({
          where: { active: true },
          orderBy: { name: 'asc' },
        }),
    );
  }
}
