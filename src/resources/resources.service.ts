import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  AppBadRequestException,
  AppConflictException,
  AppForbiddenException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { randomUUID } from 'crypto';
import {
  FILE_STORAGE_SERVICE,
  StorageBucketAlias,
} from '../common/services/file-storage.service';
import type { FileStorageService } from '../common/services/file-storage.service';
import { MemberTerritoryScopeService } from '../common/authorization/member-territory-scope.service';
import { resourceReachPeopleCounter } from '../common/authorization/resource-reach-scope';
import type {
  AuthorizationSnapshot,
  AuthorizationTerritoryScope,
} from '../common/services/authorization-context.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  ALLOWED_RESOURCE_MIME_TYPES,
  assertResourceDeclaredMimeMagic,
  validateResourceFile,
} from './pipes/resource-file-validation.pipe';
import type { CreateResourceDto } from './dto/create-resource.dto';
import type { UpdateResourceDto } from './dto/update-resource.dto';
import { escapeLikeWildcards } from '../common/utils/escape-like';
import type { ResourceQueryDto } from './dto/resource-query.dto';
import { GenerateUploadUrlDto } from './dto/generate-upload-url.dto';
import type { CreateResourceFromUploadedDto } from './dto/create-resource-from-uploaded.dto';
import { decodeMultipartFileName } from '../common/utils/multipart-file-name';
import {
  type ResourceAnchor,
  type ResourceScopeLevel,
  type TerritorialLevel,
  actorPermissions,
  assertCanManageAtScope,
  isAtAnchor,
  resolveResourceAnchor,
} from './resource-access';
import { rememberReference } from '../common/reference-data/reference-memory';

/** TTL de URLs firmadas de descarga: 1 hora */
const SIGNED_URL_TTL_SECONDS = 3600;

/** TTL de URLs firmadas de subida: 15 minutos (suficiente para uploads grandes) */
const SIGNED_UPLOAD_TTL_SECONDS = 15 * 60;

/** Tolerancia entre tamaño anunciado y real en R2 antes de rechazar (1%). */
const FILE_SIZE_TOLERANCE_RATIO = 0.01;

/** Bytes to sample from R2 after a presigned PUT (covers WebP/WAV offset 8). */
const RESOURCE_MAGIC_SAMPLE_BYTES = 64;

/** Name of the system node (super-admin anchor), same as notifications. */
const SYSTEM_NODE_NAME = 'Sistema';

/** Window of the «nuevos en 30 días» figure. */
const NEW_RESOURCES_WINDOW_DAYS = 30;

/** Resources listed in «Cómo lo ve un miembro». */
const MEMBER_VIEW_SAMPLE_SIZE = 5;

const USER_NAME_SELECT = {
  user_id: true,
  name: true,
  paternal_last_name: true,
} as const;

/** Include of every panel read (`users` keeps its historical shape plus the last name). */
const RESOURCE_INCLUDE = {
  resource_categories: true,
  club_types: true,
  users: { select: USER_NAME_SELECT },
} as const;

const TRASH_INCLUDE = {
  ...RESOURCE_INCLUDE,
  deleted_by_user: { select: USER_NAME_SELECT },
} as const;

type ResourceScopeSets = {
  divisionIds: Set<number>;
  unionIds: Set<number>;
  localFieldIds: Set<number>;
};

/** Territory node ids, by level. */
type NodeIds = {
  divisionIds: number[];
  unionIds: number[];
  localFieldIds: number[];
};

type UserNameRow = {
  user_id: string;
  name: string | null;
  paternal_last_name?: string | null;
} | null;

export type ResourceUserRef = { user_id: string; name: string };

type DecoratableRow = {
  scope_level: string;
  scope_id: number | null;
  active: boolean;
  users?: UserNameRow;
  deleted_by_user?: UserNameRow;
};

function userRef(user: UserNameRow | undefined): ResourceUserRef | null {
  if (!user) return null;
  const name = [user.name, user.paternal_last_name]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(' ');
  return { user_id: user.user_id, name };
}

function uniqueIds(...lists: number[][]): number[] {
  return [...new Set(lists.flat())];
}

function nodeScopeOr(
  nodes: NodeIds,
  includeSystem: boolean,
): Prisma.resourcesWhereInput {
  return {
    OR: [
      ...(includeSystem ? [{ scope_level: 'system' }] : []),
      ...(nodes.divisionIds.length > 0
        ? [{ scope_level: 'division', scope_id: { in: nodes.divisionIds } }]
        : []),
      ...(nodes.unionIds.length > 0
        ? [{ scope_level: 'union', scope_id: { in: nodes.unionIds } }]
        : []),
      ...(nodes.localFieldIds.length > 0
        ? [
            {
              scope_level: 'local_field',
              scope_id: { in: nodes.localFieldIds },
            },
          ]
        : []),
    ],
  };
}

@Injectable()
export class ResourcesService {
  private readonly logger = new Logger(ResourcesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly memberTerritory: MemberTerritoryScopeService,
    @Inject(FILE_STORAGE_SERVICE)
    private readonly fileStorage: FileStorageService,
  ) {}

  // ---------------------------------------------------------------------------
  // CREATE
  // ---------------------------------------------------------------------------

  async create(
    dto: CreateResourceDto,
    file: Express.Multer.File | undefined,
    uploadedBy: string,
    userContext: any,
  ) {
    // 1. Validar tipo de archivo contra resource_type
    validateResourceFile(file, dto.resource_type);

    // 2. Regla del ancla: solo se publica en el territorio exacto del actor
    assertCanManageAtScope(
      resolveResourceAnchor(userContext),
      dto.scope_level,
      dto.scope_id,
    );

    // 3. Validar coherencia scope_level / scope_id
    if (dto.scope_level === 'system' && dto.scope_id != null) {
      throw new AppBadRequestException(
        ErrorCode.RESOURCE_SCOPE_SYSTEM_NO_SCOPE_ID,
      );
    }
    if (dto.scope_level !== 'system' && dto.scope_id == null) {
      throw new AppBadRequestException(
        ErrorCode.RESOURCE_SCOPE_NON_SYSTEM_MISSING_SCOPE_ID,
        { scope_level: dto.scope_level },
      );
    }

    // 4. Validar resource_category_id si se provee
    if (dto.resource_category_id != null) {
      const category = await this.prisma.resource_categories.findUnique({
        where: { resource_category_id: dto.resource_category_id },
        select: { resource_category_id: true, active: true },
      });
      if (!category || !category.active) {
        throw new AppNotFoundException(ErrorCode.RESOURCE_CATEGORY_NOT_FOUND);
      }
    }

    // 5. Validar club_type_id si se provee
    if (dto.club_type_id != null) {
      const clubType = await (this.prisma as any).club_types.findUnique({
        where: { club_type_id: dto.club_type_id },
        select: { club_type_id: true },
      });
      if (!clubType) {
        throw new AppNotFoundException(ErrorCode.RESOURCE_CLUB_TYPE_NOT_FOUND);
      }
    }

    // 6. Subir archivo si existe
    let fileKey: string | null = null;
    let fileName: string | null = null;
    let fileSize: number | null = null;
    let fileMimeType: string | null = null;

    if (file?.buffer) {
      const scopeSegment =
        dto.scope_id != null ? String(dto.scope_id) : 'system';
      const uuid = randomUUID();

      // Extract and sanitize the file extension from the original filename.
      // We deliberately discard the rest of the name (attacker-controlled) and
      // use the UUID as the authoritative filename to prevent path traversal via
      // `../`, special Unicode, or excessively long names.
      const rawExt = file.originalname.includes('.')
        ? file.originalname.slice(file.originalname.lastIndexOf('.'))
        : '';
      // Keep only [a-zA-Z0-9.] — strip anything else (e.g. null bytes, slashes)
      const safeExtension = rawExt.replace(/[^a-zA-Z0-9.]/g, '');

      fileKey = `${dto.scope_level}/${scopeSegment}/${uuid}${safeExtension}`;

      const uploaded = await this.fileStorage.upload(
        StorageBucketAlias.RESOURCES_FILES,
        fileKey,
        file.buffer,
        { contentType: file.mimetype },
      );

      fileName = decodeMultipartFileName(file.originalname);
      fileSize = file.size;
      fileMimeType = file.mimetype;

      this.logger.log(
        `Archivo subido a R2: ${uploaded.key} (${fileSize} bytes)`,
      );
    }

    // 7. Crear registro en DB
    const resource = await this.prisma.resources.create({
      data: {
        title: dto.title,
        description: dto.description ?? null,
        resource_type: dto.resource_type,
        resource_category_id: dto.resource_category_id ?? null,
        club_type_id: dto.club_type_id ?? null,
        scope_level: dto.scope_level,
        scope_id: dto.scope_id ?? null,
        file_key: fileKey,
        file_name: fileName,
        file_size: fileSize,
        file_mime_type: fileMimeType,
        content: dto.content ?? null,
        external_url: dto.external_url ?? null,
        uploaded_by: uploadedBy,
        active: true,
      },
      include: RESOURCE_INCLUDE,
    });

    return resource;
  }

  // ---------------------------------------------------------------------------
  // GENERATE UPLOAD URL (presigned PUT for direct-to-R2 client uploads)
  // ---------------------------------------------------------------------------

  async generateUploadUrl(dto: GenerateUploadUrlDto, userContext: any) {
    // 1. Authorize scope before issuing the URL — otherwise an attacker could
    // burn presigned URLs for scopes they cannot create resources in.
    assertCanManageAtScope(
      resolveResourceAnchor(userContext),
      dto.scope_level,
      dto.scope_id,
    );

    if (dto.scope_level === 'system' && dto.scope_id != null) {
      throw new AppBadRequestException(
        ErrorCode.RESOURCE_SCOPE_SYSTEM_NO_SCOPE_ID,
      );
    }
    if (dto.scope_level !== 'system' && dto.scope_id == null) {
      throw new AppBadRequestException(
        ErrorCode.RESOURCE_SCOPE_NON_SYSTEM_MISSING_SCOPE_ID,
        { scope_level: dto.scope_level },
      );
    }

    // 2. MIME must match what the resource_type accepts before issuing the PUT.
    // createFromUploaded re-checks MIME and samples magic bytes after the PUT.
    const allowed = ALLOWED_RESOURCE_MIME_TYPES[dto.resource_type];
    if (!allowed || !allowed.includes(dto.mime_type)) {
      throw new AppBadRequestException(ErrorCode.RESOURCE_FILE_TYPE_INVALID, {
        resource_type: dto.resource_type,
        allowed: (allowed ?? []).join(', '),
      });
    }

    // 3. Build a deterministic key under the scope folder. Mirrors the layout
    // used by create() so admin tooling does not have to deal with two schemes.
    const scopeSegment = dto.scope_id != null ? String(dto.scope_id) : 'system';
    const uuid = randomUUID();
    const rawExt = dto.file_name.includes('.')
      ? dto.file_name.slice(dto.file_name.lastIndexOf('.'))
      : '';
    const safeExtension = rawExt.replace(/[^a-zA-Z0-9.]/g, '');
    const relativeKey = `${dto.scope_level}/${scopeSegment}/${uuid}${safeExtension}`;

    const signed = await this.fileStorage.getSignedUploadUrl(
      StorageBucketAlias.RESOURCES_FILES,
      relativeKey,
      {
        contentType: dto.mime_type,
        contentLength: dto.file_size,
        expiresInSeconds: SIGNED_UPLOAD_TTL_SECONDS,
      },
    );

    return {
      upload_url: signed.url,
      file_key: signed.key,
      expires_in: signed.expiresInSeconds,
      required_headers: {
        'Content-Type': dto.mime_type,
      },
    };
  }

  // ---------------------------------------------------------------------------
  // CREATE FROM UPLOADED KEY (companion to generateUploadUrl)
  // ---------------------------------------------------------------------------

  async createFromUploaded(
    dto: CreateResourceFromUploadedDto,
    uploadedBy: string,
    userContext: any,
  ) {
    // 1. Same anchor rule as direct create().
    assertCanManageAtScope(
      resolveResourceAnchor(userContext),
      dto.scope_level,
      dto.scope_id,
    );

    if (dto.scope_level === 'system' && dto.scope_id != null) {
      throw new AppBadRequestException(
        ErrorCode.RESOURCE_SCOPE_SYSTEM_NO_SCOPE_ID,
      );
    }
    if (dto.scope_level !== 'system' && dto.scope_id == null) {
      throw new AppBadRequestException(
        ErrorCode.RESOURCE_SCOPE_NON_SYSTEM_MISSING_SCOPE_ID,
        { scope_level: dto.scope_level },
      );
    }

    // 2. The file_key must live under the same scope path we would have issued
    // in generateUploadUrl. Prevents replaying a key from a different scope.
    const scopeSegment = dto.scope_id != null ? String(dto.scope_id) : 'system';
    const expectedPrefix = `${dto.scope_level}/${scopeSegment}/`;
    const keyWithoutBucketPrefix = dto.file_key.includes('resources/')
      ? dto.file_key.slice(
          dto.file_key.indexOf('resources/') + 'resources/'.length,
        )
      : dto.file_key;
    if (!keyWithoutBucketPrefix.startsWith(expectedPrefix)) {
      throw new AppForbiddenException(ErrorCode.RESOURCE_SCOPE_LEVEL_INVALID, {
        scope_level: dto.scope_level,
      });
    }

    // 3. MIME must match resource_type.
    const allowed = ALLOWED_RESOURCE_MIME_TYPES[dto.resource_type];
    if (!allowed || !allowed.includes(dto.file_mime_type)) {
      throw new AppBadRequestException(ErrorCode.RESOURCE_FILE_TYPE_INVALID, {
        resource_type: dto.resource_type,
        allowed: (allowed ?? []).join(', '),
      });
    }

    // 4. Confirm the object actually exists in R2 — otherwise the client never
    // completed the PUT and we would orphan a DB row.
    const stored = await this.fileStorage.getObjectInfo(
      StorageBucketAlias.RESOURCES_FILES,
      dto.file_key,
    );
    if (!stored) {
      throw new AppBadRequestException(ErrorCode.RESOURCE_FILE_REQUIRED, {
        resource_type: dto.resource_type,
      });
    }

    // Size sanity check — guard against the client lying about file_size to
    // bypass the DTO @Max validation.
    const declared = dto.file_size;
    const actual = stored.size;
    const tolerance = Math.max(1024, declared * FILE_SIZE_TOLERANCE_RATIO);
    if (Math.abs(actual - declared) > tolerance) {
      throw new AppBadRequestException(ErrorCode.RESOURCE_FILE_TOO_LARGE, {
        max_mb: String(Math.ceil(actual / (1024 * 1024))),
      });
    }

    const prefix = await this.fileStorage.getObjectPrefix(
      StorageBucketAlias.RESOURCES_FILES,
      dto.file_key,
      RESOURCE_MAGIC_SAMPLE_BYTES,
    );
    if (!prefix) {
      throw new AppBadRequestException(ErrorCode.RESOURCE_FILE_REQUIRED, {
        resource_type: dto.resource_type,
      });
    }
    assertResourceDeclaredMimeMagic(dto.file_mime_type, prefix);

    // 5. Validate related FKs (mirror create()).
    if (dto.resource_category_id != null) {
      const category = await this.prisma.resource_categories.findUnique({
        where: { resource_category_id: dto.resource_category_id },
        select: { resource_category_id: true, active: true },
      });
      if (!category || !category.active) {
        throw new AppNotFoundException(ErrorCode.RESOURCE_CATEGORY_NOT_FOUND);
      }
    }

    if (dto.club_type_id != null) {
      const clubType = await (this.prisma as any).club_types.findUnique({
        where: { club_type_id: dto.club_type_id },
        select: { club_type_id: true },
      });
      if (!clubType) {
        throw new AppNotFoundException(ErrorCode.RESOURCE_CLUB_TYPE_NOT_FOUND);
      }
    }

    // 6. Persist.
    const resource = await this.prisma.resources.create({
      data: {
        title: dto.title,
        description: dto.description ?? null,
        resource_type: dto.resource_type,
        resource_category_id: dto.resource_category_id ?? null,
        club_type_id: dto.club_type_id ?? null,
        scope_level: dto.scope_level,
        scope_id: dto.scope_id ?? null,
        file_key: dto.file_key,
        file_name: dto.file_name,
        file_size: actual,
        file_mime_type: dto.file_mime_type,
        uploaded_by: uploadedBy,
        active: true,
      },
      include: RESOURCE_INCLUDE,
    });

    return resource;
  }

  // ---------------------------------------------------------------------------
  // FIND ALL (panel — visibility by anchor, contract §2.2 / §3.6)
  // ---------------------------------------------------------------------------

  async findAll(query: ResourceQueryDto, userContext: any) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;
    const { anchor, conditions } = await this.panelVisibility(userContext);

    const where: Prisma.resourcesWhereInput = {
      active: true,
      ...(conditions.length > 0 && { AND: conditions }),
      ...this.queryFilters(query, true),
    };

    const [rows, total] = await Promise.all([
      this.prisma.resources.findMany({
        where,
        skip,
        take: limit,
        orderBy: this.orderBy(query.sort, 'created_at'),
        include: RESOURCE_INCLUDE,
      }),
      this.prisma.resources.count({ where }),
    ]);

    const data = await this.decorate(rows, anchor, userContext);

    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  // ---------------------------------------------------------------------------
  // SUMMARY (panel finding line + «Eliminados» count)
  // ---------------------------------------------------------------------------

  async summary(query: ResourceQueryDto, userContext: any) {
    const { anchor, conditions } = await this.panelVisibility(userContext);
    const filters = this.queryFilters(query, false);
    const where: Prisma.resourcesWhereInput = {
      active: true,
      ...(conditions.length > 0 && { AND: conditions }),
      ...filters,
    };
    const mine = this.anchorScopeWhere(anchor);
    const since = new Date(
      Date.now() - NEW_RESOURCES_WINDOW_DAYS * 24 * 60 * 60 * 1000,
    );

    const [published, publishedByMine, new30d, groups] = await Promise.all([
      this.prisma.resources.count({ where }),
      mine
        ? this.prisma.resources.count({ where: { AND: [where, mine] } })
        : Promise.resolve(0),
      this.prisma.resources.count({
        where: { AND: [where, { created_at: { gte: since } }] },
      }),
      this.prisma.resources.groupBy({
        by: ['resource_type'],
        where,
        _count: { _all: true },
      }),
    ]);

    const byType = {
      document: 0,
      audio: 0,
      image: 0,
      video_link: 0,
      text: 0,
    };
    for (const group of groups as Array<{
      resource_type: string;
      _count: { _all: number };
    }>) {
      if (group.resource_type in byType) {
        byType[group.resource_type as keyof typeof byType] = group._count._all;
      }
    }

    let deleted: number | null = null;
    if (
      actorPermissions(userContext).has('resources:delete') &&
      anchor.tier !== 'open'
    ) {
      const trashScope = await this.trashScopeCondition(anchor);
      deleted = await this.prisma.resources.count({
        where: {
          active: false,
          ...(trashScope && { AND: [trashScope] }),
          ...filters,
        },
      });
    }

    return {
      published,
      published_by_my_territory: publishedByMine,
      new_30d: new30d,
      by_type: byType,
      deleted,
    };
  }

  // ---------------------------------------------------------------------------
  // TRASH («Eliminados»: at or below the anchor, contract §9.8)
  // ---------------------------------------------------------------------------

  async findTrash(query: ResourceQueryDto, userContext: any) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;
    const anchor = resolveResourceAnchor(userContext);
    const trashScope = await this.trashScopeCondition(anchor);

    const where: Prisma.resourcesWhereInput = {
      active: false,
      ...(trashScope && { AND: [trashScope] }),
      ...this.queryFilters(query, true),
    };

    const [rows, total] = await Promise.all([
      this.prisma.resources.findMany({
        where,
        skip,
        take: limit,
        orderBy: this.orderBy(query.sort, 'deleted_at'),
        include: TRASH_INCLUDE,
      }),
      this.prisma.resources.count({ where }),
    ]);

    const data = await this.decorate(rows, anchor, userContext);

    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  // ---------------------------------------------------------------------------
  // FIND ONE (panel)
  // ---------------------------------------------------------------------------

  async findOne(id: string, userContext: any) {
    const { anchor, conditions } = await this.panelVisibility(userContext);
    const resource = await this.prisma.resources.findFirst({
      where: {
        resource_id: id,
        active: true,
        ...(conditions.length > 0 && { AND: conditions }),
      },
      include: RESOURCE_INCLUDE,
    });

    if (!resource) {
      throw new AppNotFoundException(ErrorCode.RESOURCE_NOT_FOUND);
    }

    let signedUrl: string | null = null;
    if (resource.file_key) {
      signedUrl = await this.resolveSignedUrl(resource.file_key);
    }

    const [decorated] = await this.decorate([resource], anchor, userContext);
    return { ...decorated, signed_url: signedUrl };
  }

  // ---------------------------------------------------------------------------
  // OVERVIEW (panel sheet: reach + «Cómo lo ve un miembro»)
  // ---------------------------------------------------------------------------

  async overview(id: string, userContext: any) {
    const { anchor, conditions } = await this.panelVisibility(userContext);

    let resource = await this.prisma.resources.findFirst({
      where: {
        resource_id: id,
        active: true,
        ...(conditions.length > 0 && { AND: conditions }),
      },
      include: TRASH_INCLUDE,
    });

    // Deleted ones only for resources:delete holders, at or below the anchor.
    if (
      !resource &&
      anchor.tier !== 'open' &&
      actorPermissions(userContext).has('resources:delete')
    ) {
      const trashScope = await this.trashScopeCondition(anchor);
      resource = await this.prisma.resources.findFirst({
        where: {
          resource_id: id,
          active: false,
          ...(trashScope && { AND: [trashScope] }),
        },
        include: TRASH_INCLUDE,
      });
    }

    if (!resource) {
      throw new AppNotFoundException(ErrorCode.RESOURCE_NOT_FOUND);
    }

    const signedUrl = resource.file_key
      ? await this.resolveSignedUrl(resource.file_key)
      : null;
    const [decorated] = await this.decorate([resource], anchor, userContext);
    const [reach, memberView] = await Promise.all([
      this.computeReach(resource),
      this.computeMemberView(resource, decorated.scope_name),
    ]);

    return {
      ...decorated,
      signed_url: signedUrl,
      reach,
      member_view: memberView,
    };
  }

  // ---------------------------------------------------------------------------
  // PUBLISH TARGETS (where the actor may publish)
  // ---------------------------------------------------------------------------

  async publishTargets(userContext: any): Promise<
    Array<{
      level: ResourceScopeLevel;
      nodes: Array<{ id: number | null; name: string; context: string | null }>;
    }>
  > {
    const anchor = resolveResourceAnchor(userContext);

    if (anchor.tier === 'unconfigured') {
      throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
    }
    if (anchor.tier === 'open') {
      return [];
    }

    if (anchor.tier === 'all') {
      const [divisions, unions, localFields] = await Promise.all([
        this.prisma.divisions.findMany({
          where: { active: true },
          select: { division_id: true, name: true },
          orderBy: { name: 'asc' },
        }),
        this.prisma.unions.findMany({
          where: { active: true },
          select: {
            union_id: true,
            name: true,
            divisions: { select: { name: true } },
          },
          orderBy: { name: 'asc' },
        }),
        this.prisma.local_fields.findMany({
          where: { active: true },
          select: {
            local_field_id: true,
            name: true,
            unions: { select: { name: true } },
          },
          orderBy: { name: 'asc' },
        }),
      ]);
      return [
        {
          level: 'system',
          nodes: [{ id: null, name: SYSTEM_NODE_NAME, context: null }],
        },
        {
          level: 'division',
          nodes: divisions.map((row) => ({
            id: row.division_id,
            name: row.name,
            context: null,
          })),
        },
        {
          level: 'union',
          nodes: unions.map((row) => ({
            id: row.union_id,
            name: row.name,
            context: row.divisions?.name ?? null,
          })),
        },
        {
          level: 'local_field',
          nodes: localFields.map((row) => ({
            id: row.local_field_id,
            name: row.name,
            context: row.unions?.name ?? null,
          })),
        },
      ];
    }

    const node = await this.loadAnchorNode(anchor);
    return [{ level: anchor.tier, nodes: node ? [node] : [] }];
  }

  // ---------------------------------------------------------------------------
  // GET VISIBLE RESOURCES (app-facing — scope filtered)
  // ---------------------------------------------------------------------------

  async getVisibleResources(query: ResourceQueryDto, userContext: any) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;
    const visibleConditions = this.buildVisibleResourceConditions(userContext);

    const where: Record<string, any> = {
      active: true,
      ...(visibleConditions.length > 0 && { AND: visibleConditions }),
      // Filtros adicionales del query
      ...(query.resource_type && { resource_type: query.resource_type }),
      ...(query.resource_category_id && {
        resource_category_id: query.resource_category_id,
      }),
      ...(query.search && {
        title: {
          contains: escapeLikeWildcards(query.search),
          mode: 'insensitive',
        },
      }),
    };

    const [data, total] = await Promise.all([
      this.prisma.resources.findMany({
        where,
        skip,
        take: limit,
        orderBy: { created_at: 'desc' },
        include: {
          resource_categories: true,
          club_types: true,
        },
      }),
      this.prisma.resources.count({ where }),
    ]);

    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async findOneVisible(id: string, userContext: any) {
    const visibleConditions = this.buildVisibleResourceConditions(userContext);
    const resource = await this.prisma.resources.findFirst({
      where: {
        resource_id: id,
        active: true,
        ...(visibleConditions.length > 0 && { AND: visibleConditions }),
      },
      include: {
        resource_categories: true,
        club_types: true,
        users: {
          select: { name: true, user_id: true },
        },
      },
    });

    if (!resource) {
      throw new AppNotFoundException(ErrorCode.RESOURCE_NOT_FOUND);
    }

    let signedUrl: string | null = null;
    if (resource.file_key) {
      signedUrl = await this.resolveSignedUrl(resource.file_key);
    }

    return { ...resource, signed_url: signedUrl };
  }

  async getVisibleSignedUrl(id: string, userContext: any) {
    const visibleConditions = this.buildVisibleResourceConditions(userContext);
    const resource = await this.prisma.resources.findFirst({
      where: {
        resource_id: id,
        active: true,
        ...(visibleConditions.length > 0 && { AND: visibleConditions }),
      },
      select: { resource_id: true, file_key: true },
    });

    if (!resource) {
      throw new AppNotFoundException(ErrorCode.RESOURCE_NOT_FOUND);
    }

    if (!resource.file_key) {
      throw new AppBadRequestException(ErrorCode.RESOURCE_NO_FILE);
    }

    const url = await this.resolveSignedUrl(resource.file_key);

    return { url, expires_in: SIGNED_URL_TTL_SECONDS };
  }

  // ---------------------------------------------------------------------------
  // UPDATE (data only: type and scope are not changed here)
  // ---------------------------------------------------------------------------

  async update(
    id: string,
    dto: UpdateResourceDto,
    file?: Express.Multer.File,
    userContext?: any,
  ) {
    const existing = await this.prisma.resources.findUnique({
      where: { resource_id: id },
      select: {
        resource_id: true,
        resource_type: true,
        scope_level: true,
        scope_id: true,
        file_key: true,
        active: true,
      },
    });

    // A deleted resource is edited only after restoring it.
    if (!existing || !existing.active) {
      throw new AppNotFoundException(ErrorCode.RESOURCE_NOT_FOUND);
    }

    const anchor = resolveResourceAnchor(userContext);
    assertCanManageAtScope(anchor, existing.scope_level, existing.scope_id);

    if (
      dto.resource_category_id !== undefined &&
      dto.resource_category_id !== null
    ) {
      const category = await this.prisma.resource_categories.findUnique({
        where: { resource_category_id: dto.resource_category_id },
        select: { resource_category_id: true, active: true },
      });
      if (!category || !category.active) {
        throw new AppNotFoundException(ErrorCode.RESOURCE_CATEGORY_NOT_FOUND);
      }
    }

    if (dto.club_type_id !== undefined && dto.club_type_id !== null) {
      const clubType = await this.prisma.club_types.findUnique({
        where: { club_type_id: dto.club_type_id },
        select: { club_type_id: true },
      });
      if (!clubType) {
        throw new AppNotFoundException(ErrorCode.RESOURCE_CLUB_TYPE_NOT_FOUND);
      }
    }

    const updateData: Prisma.resourcesUncheckedUpdateInput = {};

    if (dto.title !== undefined) updateData.title = dto.title;
    if (dto.description !== undefined)
      updateData.description = dto.description ?? null;
    // undefined keeps the value; null clears it («Sin categoría», «Todos los clubes»).
    if (dto.resource_category_id !== undefined)
      updateData.resource_category_id = dto.resource_category_id;
    if (dto.club_type_id !== undefined)
      updateData.club_type_id = dto.club_type_id;
    if (dto.external_url !== undefined)
      updateData.external_url = dto.external_url ?? null;
    if (dto.content !== undefined) updateData.content = dto.content ?? null;

    if (file?.buffer) {
      // The replacement keeps the resource type.
      validateResourceFile(file, existing.resource_type);

      const scopeSegment =
        existing.scope_id != null ? String(existing.scope_id) : 'system';
      const uuid = randomUUID();
      const rawExt = file.originalname.includes('.')
        ? file.originalname.slice(file.originalname.lastIndexOf('.'))
        : '';
      const safeExtension = rawExt.replace(/[^a-zA-Z0-9.]/g, '');
      const fileKey = `${existing.scope_level}/${scopeSegment}/${uuid}${safeExtension}`;

      const uploaded = await this.fileStorage.upload(
        StorageBucketAlias.RESOURCES_FILES,
        fileKey,
        file.buffer,
        { contentType: file.mimetype },
      );

      updateData.file_key = uploaded.key;
      updateData.file_name = decodeMultipartFileName(file.originalname);
      updateData.file_size = file.size;
      updateData.file_mime_type = file.mimetype;
    }

    const updated = await this.prisma.resources.update({
      where: { resource_id: id },
      data: updateData,
      include: RESOURCE_INCLUDE,
    });

    if (
      file?.buffer &&
      existing.file_key &&
      existing.file_key !== updated.file_key
    ) {
      this.fileStorage
        .deleteMany(StorageBucketAlias.RESOURCES_FILES, [existing.file_key])
        .catch((error) => {
          this.logger.warn(
            `No se pudo borrar el archivo anterior del recurso ${id}: ${existing.file_key}`,
            error,
          );
        });
    }

    const [decorated] = await this.decorate([updated], anchor, userContext);
    return decorated;
  }

  // ---------------------------------------------------------------------------
  // REMOVE (soft delete: moves the resource to «Eliminados»)
  // ---------------------------------------------------------------------------

  async remove(id: string, userContext: any, deletedBy: string) {
    const existing = await this.prisma.resources.findUnique({
      where: { resource_id: id },
      select: {
        resource_id: true,
        scope_level: true,
        scope_id: true,
        active: true,
      },
    });

    if (!existing || !existing.active) {
      throw new AppNotFoundException(ErrorCode.RESOURCE_NOT_FOUND);
    }

    this.assertCanDelete(userContext);
    assertCanManageAtScope(
      resolveResourceAnchor(userContext),
      existing.scope_level,
      existing.scope_id,
    );

    await this.prisma.resources.update({
      where: { resource_id: id },
      data: { active: false, deleted_at: new Date(), deleted_by: deletedBy },
    });

    return { message: 'Recurso eliminado correctamente' };
  }

  // ---------------------------------------------------------------------------
  // RESTORE (back from «Eliminados»; same anchor rule as delete)
  // ---------------------------------------------------------------------------

  async restore(id: string, userContext: any) {
    const existing = await this.prisma.resources.findUnique({
      where: { resource_id: id },
      select: {
        resource_id: true,
        scope_level: true,
        scope_id: true,
        active: true,
      },
    });

    if (!existing) {
      throw new AppNotFoundException(ErrorCode.RESOURCE_NOT_FOUND);
    }

    this.assertCanDelete(userContext);
    const anchor = resolveResourceAnchor(userContext);
    assertCanManageAtScope(anchor, existing.scope_level, existing.scope_id);

    if (existing.active) {
      throw new AppConflictException(ErrorCode.RESOURCE_NOT_DELETED);
    }

    const restored = await this.prisma.resources.update({
      where: { resource_id: id },
      data: { active: true, deleted_at: null, deleted_by: null },
      include: RESOURCE_INCLUDE,
    });

    const [decorated] = await this.decorate([restored], anchor, userContext);
    return decorated;
  }

  // ---------------------------------------------------------------------------
  // GET SIGNED URL (panel)
  // ---------------------------------------------------------------------------

  async getSignedUrl(id: string, userContext: any) {
    const { conditions } = await this.panelVisibility(userContext);
    const resource = await this.prisma.resources.findFirst({
      where: {
        resource_id: id,
        active: true,
        ...(conditions.length > 0 && { AND: conditions }),
      },
      select: { resource_id: true, file_key: true },
    });

    if (!resource) {
      throw new AppNotFoundException(ErrorCode.RESOURCE_NOT_FOUND);
    }

    if (!resource.file_key) {
      throw new AppBadRequestException(ErrorCode.RESOURCE_NO_FILE);
    }

    const url = await this.resolveSignedUrl(resource.file_key);

    return { url, expires_in: SIGNED_URL_TTL_SECONDS };
  }

  // ---------------------------------------------------------------------------
  // PANEL HELPERS (Resources V2)
  // ---------------------------------------------------------------------------

  /**
   * Panel visibility (H4 fix). `all` → everything; territorial anchors →
   * system + ancestors + anchor + descendants, with NO club-type filter;
   * `open` (coordinators, club roles) keeps the app rule;
   * `unconfigured` → 403 ADMIN_USER_SCOPE_MISSING.
   */
  private async panelVisibility(userContext: any): Promise<{
    anchor: ResourceAnchor;
    conditions: Prisma.resourcesWhereInput[];
  }> {
    const anchor = resolveResourceAnchor(userContext);
    switch (anchor.tier) {
      case 'unconfigured':
        throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
      case 'all':
        return { anchor, conditions: [] };
      case 'open':
        return {
          anchor,
          conditions: this.buildVisibleResourceConditions(userContext),
        };
      default: {
        const [ancestors, descendants] = await Promise.all([
          this.ancestorNodes(anchor.tier, anchor.id),
          this.descendantNodes(anchor.tier, anchor.id),
        ]);
        return {
          anchor,
          conditions: [
            nodeScopeOr(
              {
                divisionIds: uniqueIds(
                  ancestors.divisionIds,
                  descendants.divisionIds,
                ),
                unionIds: uniqueIds(ancestors.unionIds, descendants.unionIds),
                localFieldIds: uniqueIds(
                  ancestors.localFieldIds,
                  descendants.localFieldIds,
                ),
              },
              true,
            ),
          ],
        };
      }
    }
  }

  /** Scope of «Eliminados»: anchor + descendants; `null` = no cut (super-admin). */
  private async trashScopeCondition(
    anchor: ResourceAnchor,
  ): Promise<Prisma.resourcesWhereInput | null> {
    switch (anchor.tier) {
      case 'all':
        return null;
      case 'unconfigured':
        throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
      case 'open':
        throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
      default:
        return nodeScopeOr(
          await this.descendantNodes(anchor.tier, anchor.id),
          false,
        );
    }
  }

  /**
   * Delete and restore need `resources:delete` (assistant-admin never has it).
   * The route guard checks it first; this keeps the service closed on its own.
   */
  private assertCanDelete(userContext: any): void {
    if (!actorPermissions(userContext).has('resources:delete')) {
      throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
    }
  }

  /** Resources published exactly at the anchor («publicados por {anchor}»). */
  private anchorScopeWhere(
    anchor: ResourceAnchor,
  ): Prisma.resourcesWhereInput | null {
    // super-admin changes any resource (isAtAnchor): every published one counts.
    if (anchor.tier === 'all') return {};
    if (anchor.tier === 'open' || anchor.tier === 'unconfigured') return null;
    return { scope_level: anchor.tier, scope_id: anchor.id };
  }

  /** The node and every node above it (system excluded). */
  private async ancestorNodes(
    level: TerritorialLevel,
    id: number,
  ): Promise<NodeIds> {
    if (level === 'division') {
      return { divisionIds: [id], unionIds: [], localFieldIds: [] };
    }
    if (level === 'union') {
      const union = await this.prisma.unions.findUnique({
        where: { union_id: id },
        select: { division_id: true },
      });
      return {
        divisionIds: union ? [union.division_id] : [],
        unionIds: [id],
        localFieldIds: [],
      };
    }
    const localField = await this.prisma.local_fields.findUnique({
      where: { local_field_id: id },
      select: { union_id: true, unions: { select: { division_id: true } } },
    });
    return {
      divisionIds:
        localField?.unions?.division_id != null
          ? [localField.unions.division_id]
          : [],
      unionIds: localField ? [localField.union_id] : [],
      localFieldIds: [id],
    };
  }

  /** The node and every node below it. */
  private async descendantNodes(
    level: TerritorialLevel,
    id: number,
  ): Promise<NodeIds> {
    if (level === 'local_field') {
      return { divisionIds: [], unionIds: [], localFieldIds: [id] };
    }
    if (level === 'union') {
      const localFields = await rememberReference(
        this.prisma,
        'territory',
        `union-local-field-ids:${id}`,
        () =>
          this.prisma.local_fields.findMany({
            where: { union_id: id },
            select: { local_field_id: true },
          }),
      );
      return {
        divisionIds: [],
        unionIds: [id],
        localFieldIds: localFields.map((row) => row.local_field_id),
      };
    }
    const [unions, localFields] = await Promise.all([
      rememberReference(
        this.prisma,
        'territory',
        `division-union-ids:${id}`,
        () =>
          this.prisma.unions.findMany({
            where: { division_id: id },
            select: { union_id: true },
          }),
      ),
      rememberReference(
        this.prisma,
        'territory',
        `division-local-field-ids:${id}`,
        () =>
          this.prisma.local_fields.findMany({
            where: { unions: { division_id: id } },
            select: { local_field_id: true },
          }),
      ),
    ]);
    return {
      divisionIds: [id],
      unionIds: unions.map((row) => row.union_id),
      localFieldIds: localFields.map((row) => row.local_field_id),
    };
  }

  /** List filters of `ResourceQueryDto` (`includeType=false` for the summary). */
  private queryFilters(
    query: ResourceQueryDto,
    includeType: boolean,
  ): Prisma.resourcesWhereInput {
    return {
      ...(includeType &&
        query.resource_type && { resource_type: query.resource_type }),
      ...(query.resource_category_id && {
        resource_category_id: query.resource_category_id,
      }),
      ...(query.no_club_type
        ? { club_type_id: null }
        : query.club_type_id
          ? { club_type_id: query.club_type_id }
          : {}),
      ...(query.scope_level && { scope_level: query.scope_level }),
      ...(query.scope_id != null && { scope_id: query.scope_id }),
      ...(query.search && {
        title: {
          contains: escapeLikeWildcards(query.search),
          mode: 'insensitive' as const,
        },
      }),
    };
  }

  private orderBy(
    sort: ResourceQueryDto['sort'],
    recentField: 'created_at' | 'deleted_at',
  ): Prisma.resourcesOrderByWithRelationInput[] {
    if (sort === 'name') {
      return [{ title: 'asc' }, { created_at: 'desc' }];
    }
    if (sort === 'size') {
      return [
        { file_size: { sort: 'desc', nulls: 'last' } },
        { created_at: 'desc' },
      ];
    }
    return recentField === 'deleted_at'
      ? [
          { deleted_at: { sort: 'desc', nulls: 'last' } },
          { modified_at: 'desc' },
        ]
      : [{ created_at: 'desc' }];
  }

  /**
   * Adds `scope_name`, `uploaded_by_user`, `can_edit`, `can_delete` (and for
   * deleted rows `deleted_by_user` + `can_restore`). One name query per
   * level for the whole page (F21).
   */
  private async decorate<T extends DecoratableRow>(
    rows: T[],
    anchor: ResourceAnchor,
    userContext: any,
  ) {
    const permissions = actorPermissions(userContext);
    const scopeName = await this.loadScopeNames(rows);

    return rows.map((row) => {
      const atAnchor = isAtAnchor(anchor, row.scope_level, row.scope_id);
      const base = {
        ...row,
        scope_name: scopeName(row.scope_level, row.scope_id),
        uploaded_by_user: userRef(row.users),
      };
      if (row.active) {
        return {
          ...base,
          can_edit: atAnchor && permissions.has('resources:update'),
          can_delete: atAnchor && permissions.has('resources:delete'),
        };
      }
      return {
        ...base,
        deleted_by_user: userRef(row.deleted_by_user),
        can_edit: false,
        can_delete: false,
        can_restore: atAnchor && permissions.has('resources:delete'),
      };
    });
  }

  private async loadScopeNames(
    rows: Array<{ scope_level: string; scope_id: number | null }>,
  ): Promise<(level: string, id: number | null) => string | null> {
    const idsOf = (level: string) => [
      ...new Set(
        rows
          .filter((row) => row.scope_level === level && row.scope_id != null)
          .map((row) => row.scope_id as number),
      ),
    ];
    const divisionIds = idsOf('division');
    const unionIds = idsOf('union');
    const localFieldIds = idsOf('local_field');

    const noRows = Promise.resolve([] as Array<{ id: number; name: string }>);
    const namesKey = (level: string, ids: number[]) =>
      `${level}-names:${[...ids].sort((a, b) => a - b).join(',')}`;
    const [divisions, unions, localFields] = await Promise.all([
      divisionIds.length > 0
        ? rememberReference(
            this.prisma,
            'territory',
            namesKey('division', divisionIds),
            () =>
              this.prisma.divisions.findMany({
                where: { division_id: { in: divisionIds } },
                select: { division_id: true, name: true },
              }),
          ).then((rows) =>
            rows.map((row) => ({ id: row.division_id, name: row.name })),
          )
        : noRows,
      unionIds.length > 0
        ? rememberReference(
            this.prisma,
            'territory',
            namesKey('union', unionIds),
            () =>
              this.prisma.unions.findMany({
                where: { union_id: { in: unionIds } },
                select: { union_id: true, name: true },
              }),
          ).then((rows) =>
            rows.map((row) => ({ id: row.union_id, name: row.name })),
          )
        : noRows,
      localFieldIds.length > 0
        ? rememberReference(
            this.prisma,
            'territory',
            namesKey('local-field', localFieldIds),
            () =>
              this.prisma.local_fields.findMany({
                where: { local_field_id: { in: localFieldIds } },
                select: { local_field_id: true, name: true },
              }),
          ).then((rows) =>
            rows.map((row) => ({ id: row.local_field_id, name: row.name })),
          )
        : noRows,
    ]);

    const toMap = (rows: Array<{ id: number; name: string }>) =>
      new Map<number, string>(rows.map((row) => [row.id, row.name]));
    const names: Record<TerritorialLevel, Map<number, string>> = {
      division: toMap(divisions),
      union: toMap(unions),
      local_field: toMap(localFields),
    };

    return (level, id) => {
      if (id == null || !(level in names)) return null;
      return names[level as TerritorialLevel].get(id) ?? null;
    };
  }

  private async loadAnchorNode(
    anchor: Extract<ResourceAnchor, { id: number }>,
  ): Promise<{ id: number; name: string; context: string | null } | null> {
    if (anchor.tier === 'division') {
      const row = await this.prisma.divisions.findUnique({
        where: { division_id: anchor.id },
        select: { name: true },
      });
      return row ? { id: anchor.id, name: row.name, context: null } : null;
    }
    if (anchor.tier === 'union') {
      const row = await this.prisma.unions.findUnique({
        where: { union_id: anchor.id },
        select: { name: true, divisions: { select: { name: true } } },
      });
      return row
        ? {
            id: anchor.id,
            name: row.name,
            context: row.divisions?.name ?? null,
          }
        : null;
    }
    const row = await this.prisma.local_fields.findUnique({
      where: { local_field_id: anchor.id },
      select: { name: true, unions: { select: { name: true } } },
    });
    return row
      ? { id: anchor.id, name: row.name, context: row.unions?.name ?? null }
      : null;
  }

  /** Clubs of the resource's scope node. */
  private clubsUnderNode(
    level: string,
    id: number | null,
  ): Prisma.clubsWhereInput {
    if (level === 'division' && id != null) {
      return { local_fields: { unions: { division_id: id } } };
    }
    if (level === 'union' && id != null) {
      return { local_fields: { union_id: id } };
    }
    if (level === 'local_field' && id != null) {
      return { local_field_id: id };
    }
    return {};
  }

  /**
   * «Lo ven {clubs} clubes · {people} personas»: active clubs under the scope
   * node with an active section of the resource's club type (any type when
   * null); people = distinct active users with an effective club assignment
   * in those sections.
   */
  private async computeReach(resource: {
    scope_level: string;
    scope_id: number | null;
    club_type_id: number | null;
  }) {
    const clubsWhere: Prisma.clubsWhereInput = {
      active: true,
      ...this.clubsUnderNode(resource.scope_level, resource.scope_id),
    };
    const sectionFilter = (
      clubTypeId: number | null,
    ): Prisma.club_sectionsWhereInput => ({
      active: true,
      ...(clubTypeId != null && { club_type_id: clubTypeId }),
    });
    const countPeopleIn = await resourceReachPeopleCounter(
      this.prisma,
      this.memberTerritory,
      { level: resource.scope_level, id: resource.scope_id },
    );

    const countClubs = (clubTypeId: number | null) =>
      this.prisma.clubs.count({
        where: {
          ...clubsWhere,
          club_sections: { some: sectionFilter(clubTypeId) },
        },
      });
    const countPeople = (clubTypeId: number | null) =>
      countPeopleIn({ ...sectionFilter(clubTypeId), clubs: clubsWhere });

    const clubTypes = await this.prisma.club_types.findMany({
      where:
        resource.club_type_id != null
          ? { club_type_id: resource.club_type_id }
          : {
              club_sections: {
                some: { ...sectionFilter(null), clubs: clubsWhere },
              },
            },
      select: { club_type_id: true, name: true },
      orderBy: { club_type_id: 'asc' },
    });

    const [clubs, people, byType] = await Promise.all([
      countClubs(resource.club_type_id),
      countPeople(resource.club_type_id),
      Promise.all(
        clubTypes.map(async (type) => ({
          club_type_id: type.club_type_id,
          name: type.name,
          clubs: await countClubs(type.club_type_id),
          people: await countPeople(type.club_type_id),
        })),
      ),
    ]);

    return { clubs, people, by_club_type: byType };
  }

  /**
   * «Cómo lo ve un miembro»: what a member of the scope node (and club type)
   * finds next to this resource — system + ancestors + node, for every club
   * or for the resource's type. Up to five, same category first.
   */
  private async computeMemberView(
    resource: {
      resource_id: string;
      scope_level: string;
      scope_id: number | null;
      club_type_id: number | null;
      resource_category_id: number | null;
    },
    scopeName: string | null,
  ) {
    const nodes: NodeIds =
      resource.scope_level !== 'system' && resource.scope_id != null
        ? await this.ancestorNodes(
            resource.scope_level as TerritorialLevel,
            resource.scope_id,
          )
        : { divisionIds: [], unionIds: [], localFieldIds: [] };

    const where: Prisma.resourcesWhereInput = {
      active: true,
      resource_id: { not: resource.resource_id },
      AND: [
        nodeScopeOr(nodes, true),
        {
          OR: [
            { club_type_id: null },
            ...(resource.club_type_id != null
              ? [{ club_type_id: resource.club_type_id }]
              : []),
          ],
        },
      ],
    };
    const select = {
      resource_id: true,
      title: true,
      resource_type: true,
    } as const;

    const others = await this.prisma.resources.count({ where });
    const sameCategory =
      resource.resource_category_id != null
        ? await this.prisma.resources.findMany({
            where: {
              AND: [
                where,
                { resource_category_id: resource.resource_category_id },
              ],
            },
            select,
            orderBy: { created_at: 'desc' },
            take: MEMBER_VIEW_SAMPLE_SIZE,
          })
        : [];
    const rest =
      sameCategory.length < MEMBER_VIEW_SAMPLE_SIZE
        ? await this.prisma.resources.findMany({
            where: {
              AND: [
                where,
                ...(resource.resource_category_id != null
                  ? [
                      {
                        OR: [
                          { resource_category_id: null },
                          {
                            resource_category_id: {
                              not: resource.resource_category_id,
                            },
                          },
                        ],
                      },
                    ]
                  : []),
              ],
            },
            select,
            orderBy: { created_at: 'desc' },
            take: MEMBER_VIEW_SAMPLE_SIZE - sameCategory.length,
          })
        : [];

    return {
      scope_name:
        resource.scope_level === 'system' ? SYSTEM_NODE_NAME : scopeName,
      others,
      sample: [...sameCategory, ...rest],
    };
  }

  // ---------------------------------------------------------------------------
  // PRIVATE HELPERS
  // ---------------------------------------------------------------------------

  private extractAuthorizationSnapshot(
    userContext: any,
  ): AuthorizationSnapshot | null {
    if (userContext?.effective && userContext?.grants) {
      return userContext as AuthorizationSnapshot;
    }

    if (
      userContext?.authorization?.effective &&
      userContext?.authorization?.grants
    ) {
      return userContext.authorization as AuthorizationSnapshot;
    }

    return null;
  }

  private collectResourceScopes(
    authorization: AuthorizationSnapshot | null,
  ): ResourceScopeSets {
    const scopes: ResourceScopeSets = {
      divisionIds: new Set<number>(),
      unionIds: new Set<number>(),
      localFieldIds: new Set<number>(),
    };

    if (!authorization) {
      return scopes;
    }

    this.addTerritoryScope(scopes, authorization.effective.scope.global);

    for (const grant of authorization.grants.global_roles ?? []) {
      this.addTerritoryScope(scopes, grant.scope);
    }

    for (const grant of authorization.grants.club_assignments ?? []) {
      this.addTerritoryScope(scopes, grant.scope);
    }

    return scopes;
  }

  private addTerritoryScope(
    target: ResourceScopeSets,
    scope: AuthorizationTerritoryScope | undefined,
  ): void {
    this.addNumericScopeId(target.divisionIds, scope?.division?.id);
    this.addNumericScopeId(target.unionIds, scope?.union?.id);
    this.addNumericScopeId(target.localFieldIds, scope?.local_field?.id);
  }

  private addNumericScopeId(target: Set<number>, value: unknown): void {
    const id = typeof value === 'string' ? Number(value) : value;
    if (typeof id === 'number' && Number.isInteger(id)) {
      target.add(id);
    }
  }

  private toIntegerOrNull(value: unknown): number | null {
    const id = typeof value === 'string' ? Number(value) : value;
    return typeof id === 'number' && Number.isInteger(id) ? id : null;
  }

  private extractActiveClubTypeId(
    userContext: any,
    authorization: AuthorizationSnapshot | null,
  ): number | null {
    const direct =
      (
        userContext as {
          authorization?: { effective?: { club_type_id?: number | string } };
        }
      )?.authorization?.effective?.club_type_id ??
      (userContext as { effective?: { club_type_id?: number | string } })
        ?.effective?.club_type_id;
    const directId = this.toIntegerOrNull(direct);
    if (directId !== null) {
      return directId;
    }

    const scoped =
      (
        userContext as {
          authorization?: {
            effective?: {
              scope?: {
                club?: { section?: { club_type_id?: number | string } };
              };
            };
          };
        }
      )?.authorization?.effective?.scope?.club?.section?.club_type_id ??
      (
        userContext as {
          effective?: {
            scope?: { club?: { section?: { club_type_id?: number | string } } };
          };
        }
      )?.effective?.scope?.club?.section?.club_type_id;
    const scopedId = this.toIntegerOrNull(scoped);
    if (scopedId !== null) {
      return scopedId;
    }

    const activeAssignmentId = authorization?.active_assignment.assignment_id;
    const activeGrant = authorization?.grants.club_assignments.find(
      (grant) => grant.assignment_id === activeAssignmentId,
    );
    return this.toIntegerOrNull(activeGrant?.section?.club_type_id);
  }

  private buildVisibleResourceConditions(
    userContext: any,
  ): Record<string, any>[] {
    if (this.isUnscopedGlobalAdminContext(userContext)) {
      return [];
    }

    const authorization = this.extractAuthorizationSnapshot(userContext);
    const visibleScopes = this.collectResourceScopes(authorization);
    const userClubTypeId = this.extractActiveClubTypeId(
      userContext,
      authorization,
    );

    return [
      {
        OR: [
          { scope_level: 'system' },
          ...[...visibleScopes.divisionIds].map((divisionId) => ({
            scope_level: 'division',
            scope_id: divisionId,
          })),
          ...[...visibleScopes.unionIds].map((unionId) => ({
            scope_level: 'union',
            scope_id: unionId,
          })),
          ...[...visibleScopes.localFieldIds].map((localFieldId) => ({
            scope_level: 'local_field',
            scope_id: localFieldId,
          })),
        ],
      },
      {
        OR: [
          { club_type_id: null },
          ...(userClubTypeId != null ? [{ club_type_id: userClubTypeId }] : []),
        ],
      },
    ];
  }

  private isUnscopedGlobalAdminContext(userContext: any): boolean {
    const effectiveScope =
      userContext?.authorization?.effective?.scope ??
      userContext?.effective?.scope;
    const globalScope = effectiveScope?.global;

    return Boolean(
      globalScope &&
      !globalScope.division &&
      !globalScope.country &&
      !globalScope.union &&
      !globalScope.local_field,
    );
  }

  /** Genera una URL firmada para un file_key en R2. */
  private async resolveSignedUrl(fileKey: string): Promise<string | null> {
    try {
      return await this.fileStorage.getSignedDownloadUrl(
        StorageBucketAlias.RESOURCES_FILES,
        fileKey,
        { expiresInSeconds: SIGNED_URL_TTL_SECONDS },
      );
    } catch (error) {
      this.logger.warn(`No se pudo generar URL firmada para ${fileKey}`, error);
      return null;
    }
  }
}
