import {
  Controller,
  Post,
  Get,
  Patch,
  Delete,
  Body,
  UseGuards,
  Headers,
  HttpCode,
  HttpStatus,
  Ip,
  Req,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiBody,
  ApiHeader,
} from '@nestjs/swagger';
import { AuthService } from './auth.service';
import { AccountDeletionService } from './account-deletion.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { ResetPasswordRequestDto } from './dto/reset-password-request.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { RefreshSessionDto } from './dto/refresh-session.dto';
import { LogoutDto } from './dto/logout.dto';
import { SetActiveClubContextDto } from './dto/set-active-club-context.dto';
import { UpdatePasswordDto } from './dto/update-password.dto';
import { DeleteAccountDto } from './dto/delete-account.dto';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import type { AuthPrincipal } from './acting-for/auth-principal';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { SkipPermissions } from '../common/decorators/skip-permissions.decorator';
import { namedThrottle } from '../config/throttler.helpers';
import {
  sessionContextFromRequest,
  type SessionContextRequest,
} from './session-request-context';
import { ActingScope } from '../auth/acting-for/acting-scope.decorator';

@ApiTags('auth')
@Controller('auth')
@SkipPermissions()
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly accountDeletionService: AccountDeletionService,
  ) {}

  @Public()
  @Post('register')
  // Strict rate limit: 5 attempts per minute on registration
  @Throttle(namedThrottle({ ttl: 60000, limit: 5 }))
  @ApiOperation({ summary: 'Registrar nuevo usuario' })
  @ApiResponse({
    status: 201,
    description: 'Usuario registrado exitosamente',
  })
  @ApiResponse({
    status: 400,
    description: 'Error de validación del DTO',
  })
  @ApiResponse({
    status: 401,
    description:
      'Mismo código que login fallido (`AUTH_INVALID_CREDENTIALS`). ' +
      'También cubre email ya registrado — no se revela existencia.',
  })
  async register(
    @Body() registerDto: RegisterDto,
    @Req() req: SessionContextRequest,
  ) {
    return this.authService.register(
      registerDto,
      sessionContextFromRequest(req),
    );
  }

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  // Strict rate limit: 5 attempts per minute on login (brute-force protection)
  @Throttle(namedThrottle({ ttl: 60000, limit: 5 }))
  @ApiOperation({ summary: 'Iniciar sesión' })
  @ApiResponse({
    status: 200,
    description: 'Login exitoso, retorna tokens y usuario',
    schema: {
      example: {
        status: 'success',
        data: {
          accessToken: 'eyJhbGc...',
          refreshToken: 'v1.abc...',
          expiresAt: 1900000000,
          tokenType: 'bearer',
          user: {
            id: 'uuid-123',
            email: 'user@sacdia.app',
            name: 'Juan',
            paternal_last_name: 'Perez',
            maternal_last_name: 'Lopez',
            avatar: null,
            roles: ['user'],
          },
          needsPostRegistration: false,
          postRegistrationStatus: null,
        },
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: 'Credenciales inválidas',
  })
  async login(@Body() loginDto: LoginDto, @Req() req: SessionContextRequest) {
    return this.authService.login(loginDto, sessionContextFromRequest(req));
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  // Strict rate limit: 5 attempts per minute — matches login (replay/token-stuffing protection)
  @Throttle(namedThrottle({ ttl: 60000, limit: 5 }))
  @ApiOperation({
    summary: 'Refrescar sesión con refresh token',
    description:
      'Body: `refreshToken` (sesión opaca BA). Cada refresh ROTA el token: la respuesta trae un `refreshToken` nuevo que el cliente debe guardar. El anterior sigue valiendo 30 s (refrescos concurrentes); usado después, la sesión se revoca (401). Las sesiones de usuario no superan 30 días desde su creación. `Authorization: Bearer` opcional con el access JWT actual; si es de este usuario se revoca. Sin Bearer el JWT anterior vive hasta 8h.',
  })
  @ApiHeader({
    name: 'Authorization',
    required: false,
    description:
      'Bearer <access JWT actual>. Si `iss`/`aud` son SACDIA y `sub` es el usuario de esta sesión, se blacklistea. QR u otro aud se ignoran.',
  })
  @ApiResponse({
    status: 200,
    description: 'Tokens renovados exitosamente',
    schema: {
      example: {
        status: 'success',
        data: {
          accessToken: 'eyJhbGc...',
          refreshToken: 'v1.abc...',
          expiresAt: 1900000000,
          tokenType: 'bearer',
        },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Payload legacy no soportado (`refresh_token` retirado)',
    schema: {
      example: {
        statusCode: 400,
        message: 'refresh_token was removed. Use refreshToken in request body.',
        code: 'LEGACY_SNAKE_CASE_REMOVED',
        removedAt: '2026-03-01',
        use: 'refreshToken',
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: 'Refresh token inválido o expirado',
  })
  async refresh(
    @Body() dto: RefreshSessionDto,
    @Headers('user-agent') userAgent?: string,
    @Headers('authorization') authorization?: string,
  ) {
    return this.authService.refreshSession(dto, {
      userAgent,
      accessToken: this.extractBearerToken(authorization),
    });
  }

  // Public on purpose: logout must work fail-safe with an expired access
  // token (blacklists whatever tokens arrive, best effort).
  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cerrar sesión' })
  @ApiBody({
    required: false,
    schema: {
      type: 'object',
      properties: {
        refreshToken: {
          type: 'string',
          example: 'v1.abc...',
          description:
            'Refresh token opcional para logout fail-safe cuando el access token ya expiró.',
        },
      },
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Sesión cerrada (best effort, no bloquea UX)',
  })
  async logout(
    @Headers('authorization') authorization?: string,
    @Body() dto: LogoutDto = {},
    @Headers('user-agent') userAgent?: string,
    @Req() req?: SessionContextRequest,
  ) {
    return this.authService.logout({
      accessToken: this.extractBearerToken(authorization),
      refreshToken: dto.refreshToken,
      userAgent,
      ipAddress: sessionContextFromRequest(req).ipAddress,
    });
  }

  @Public()
  @Post('password/reset-request')
  @HttpCode(HttpStatus.OK)
  // Strict rate limit: 3 requests per minute to prevent email enumeration
  @Throttle(namedThrottle({ ttl: 60000, limit: 3 }))
  @ApiOperation({ summary: 'Solicitar recuperación de contraseña' })
  @ApiResponse({
    status: 200,
    description: 'Correo de recuperación enviado',
  })
  async requestPasswordReset(@Body() dto: ResetPasswordRequestDto) {
    return this.authService.requestPasswordReset(dto);
  }

  @Public()
  @Post('password/reset')
  @HttpCode(HttpStatus.OK)
  @Throttle(namedThrottle({ ttl: 60000, limit: 5 }))
  @ApiOperation({ summary: 'Confirmar recuperación de contraseña' })
  @ApiBody({ type: ResetPasswordDto })
  @ApiResponse({
    status: 200,
    description:
      'Contraseña actualizada. No emite sesión ni JWT; el cliente debe iniciar sesión de nuevo',
    schema: {
      example: {
        success: true,
        message: 'Contraseña actualizada. Inicie sesión de nuevo',
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Token inválido, expirado, o contraseña inválida',
  })
  async confirmPasswordReset(@Body() dto: ResetPasswordDto) {
    return this.authService.confirmPasswordReset(dto);
  }

  @Public()
  @Post('invitation/accept')
  @HttpCode(HttpStatus.OK)
  @Throttle(namedThrottle({ ttl: 60000, limit: 5 }))
  @ApiOperation({ summary: 'Aceptar invitación de administrador' })
  @ApiBody({ type: ResetPasswordDto })
  @ApiResponse({
    status: 200,
    description:
      'Contraseña creada y correo verificado. No emite sesión ni JWT; el cliente debe iniciar sesión',
    schema: {
      example: {
        success: true,
        message: 'Contraseña creada. Inicie sesión',
      },
    },
  })
  @ApiResponse({
    status: 400,
    description:
      'AUTH_INVITATION_TOKEN_INVALID, AUTH_INVITATION_TOKEN_EXPIRED o contraseña inválida',
  })
  async acceptInvitation(@Body() dto: ResetPasswordDto) {
    return this.authService.acceptInvitation(dto);
  }

  @Post('verify-email/send')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  // Rate limit: max 3 sends per minute to prevent token farming
  @ActingScope(['self:password', 'release:email'])
  @Throttle(namedThrottle({ ttl: 60000, limit: 3 }))
  @ApiOperation({
    summary: 'Enviar email de verificación al usuario autenticado',
  })
  @ApiResponse({
    status: 200,
    description: 'Email de verificación enviado (o ya verificado)',
    schema: {
      example: {
        success: true,
        message: 'Email de verificación enviado',
      },
    },
  })
  @ApiResponse({ status: 401, description: 'No autenticado' })
  async sendVerificationEmail(@CurrentUser() user: { userId: string }) {
    return this.authService.sendVerificationEmail(user.userId);
  }

  @Public()
  @Throttle(namedThrottle({ ttl: 60000, limit: 10 }))
  @Post('verify-email/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Confirmar verificación de email con token' })
  @ApiBody({ type: VerifyEmailDto })
  @ApiResponse({
    status: 200,
    description: 'Email verificado exitosamente',
    schema: {
      example: {
        success: true,
        message: 'Email verificado exitosamente',
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Token inválido, ya utilizado, o expirado',
  })
  async confirmEmailVerification(@Body() dto: VerifyEmailDto) {
    return this.authService.confirmEmailVerification(dto);
  }

  @ActingScope('self:password')
  @Post('update-password')
  @Throttle(namedThrottle({ ttl: 60000, limit: 5 }))
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update authenticated user password' })
  @ApiResponse({
    status: 200,
    description: 'Password updated',
  })
  async updatePassword(
    @CurrentUser() user: { userId: string; kind?: string },
    @Body() dto: UpdatePasswordDto,
  ) {
    await this.authService.updateOwnPassword(
      user.userId,
      dto.currentPassword,
      dto.password,
      { supervised: user.kind === 'supervised_user' },
    );
    return { status: 'success', message: 'Password updated' };
  }

  @Get('me')
  @ActingScope(['self:read', 'release:read'])
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Obtener perfil del usuario autenticado' })
  @ApiResponse({
    status: 200,
    description: 'Información del usuario',
    schema: {
      type: 'object',
      properties: {
        status: { type: 'string', example: 'success' },
        data: {
          type: 'object',
          properties: {
            user_id: { type: 'string', example: 'user-uuid' },
            email: {
              type: 'string',
              nullable: true,
              example: 'usuario@sacdia.app',
              description:
                'Null para perfiles dependientes (menores sin cuenta propia).',
            },
            name: { type: 'string', example: 'Juan' },
            roles: {
              type: 'array',
              items: { type: 'string' },
              example: ['user'],
            },
            permissions: {
              type: 'array',
              items: { type: 'string' },
              example: ['read'],
            },
            authorization: {
              type: 'object',
              description:
                'Contrato canónico de autorización resuelto por backend (grants, active_assignment, effective) más el resumen del actor calculado por request: capabilities, territory y assignable_global_roles. El resumen es la vista del actor sobre al menos un objetivo; los servicios siguen siendo la autoridad y responden 403 cuando el objetivo no coincide.',
              properties: {
                grants: { type: 'object' },
                active_assignment: {
                  type: 'object',
                  properties: {
                    assignment_id: { type: 'string', nullable: true },
                  },
                },
                effective: { type: 'object' },
                capabilities: {
                  type: 'array',
                  items: { type: 'string' },
                  description:
                    'Claves del catálogo de capabilities (generated/capability-keys.ts, mismo catálogo en admin y app) que el actor puede intentar sobre al menos un objetivo, ordenadas ascendente. Las claves basadas en territorio son falsas con level open o unconfigured. Calculadas por request, nunca cacheadas.',
                  example: [
                    'admin_panel.access',
                    'club_roles.assign_section',
                    'coordination.manage',
                    'users.create_in_scope',
                  ],
                },
                territory: {
                  type: 'object',
                  description:
                    'Alcance territorial del actor (resolveActorTerritoryScope). all: super-admin; open: sin rol territorial; unconfigured: rol territorial sin ids configurados.',
                  properties: {
                    level: {
                      type: 'string',
                      enum: [
                        'all',
                        'open',
                        'unconfigured',
                        'division',
                        'union',
                        'local_field',
                      ],
                    },
                    name: {
                      type: 'string',
                      nullable: true,
                      description:
                        'Nombre canónico (es) de la unidad del nivel: división, unión o campo local. null para all/open/unconfigured o si no se resolvió.',
                      example: 'Unión Mexicana del Sur',
                    },
                    division_id: { type: 'number', nullable: true },
                    union_id: { type: 'number', nullable: true },
                    local_field_id: { type: 'number', nullable: true },
                  },
                  required: [
                    'level',
                    'name',
                    'division_id',
                    'union_id',
                    'local_field_id',
                  ],
                },
                assignable_global_roles: {
                  type: 'array',
                  items: { type: 'string' },
                  description:
                    'Roles globales que el actor puede asignar al crear usuarios (tier inferior al suyo), ordenados ascendente. Vacío fuera de los tiers administrativos.',
                  example: ['coordinator', 'pastor', 'user'],
                },
                local_field_required_roles: {
                  type: 'array',
                  items: { type: 'string' },
                  description:
                    'Subconjunto de assignable_global_roles que exige un Campo Local (local_field_id) al crear el usuario. Los clientes usan esta lista y no comparan nombres de rol.',
                  example: ['pastor'],
                },
              },
              required: [
                'grants',
                'active_assignment',
                'effective',
                'capabilities',
                'territory',
                'assignable_global_roles',
                'local_field_required_roles',
              ],
            },
            post_register_complete: {
              type: 'boolean',
              example: true,
              description: 'Indica si el usuario completó el post-registro.',
            },
            legal: {
              type: 'object',
              description:
                'Estado de aceptación de Términos y Privacidad para las versiones vigentes.',
              properties: {
                requires_acceptance: { type: 'boolean', example: false },
                documents: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      document_type: { type: 'string', example: 'terms' },
                      version: { type: 'string', example: '2.0.0-family' },
                      url: {
                        type: 'string',
                        example: 'https://sacdia.com/terms',
                      },
                      accepted: { type: 'boolean', example: true },
                      accepted_at: {
                        type: 'string',
                        format: 'date-time',
                        nullable: true,
                        example: '2026-10-15T22:01:00.000Z',
                      },
                    },
                  },
                },
              },
              required: ['requires_acceptance', 'documents'],
            },
            acting_for: {
              type: 'object',
              nullable: true,
              description:
                'Solo cuando se envía X-Acting-For: tutor actuando por un dependiente.',
              properties: {
                actor_user_id: { type: 'string', example: 'guardian-uuid' },
                dependent_user_id: {
                  type: 'string',
                  example: 'dependent-uuid',
                },
                guardianship_id: {
                  type: 'string',
                  example: 'guardianship-uuid',
                },
                consent_status: {
                  type: 'string',
                  enum: ['pending', 'verified'],
                },
                scopes: { type: 'array', items: { type: 'string' } },
              },
            },
            family: {
              type: 'object',
              nullable: true,
              description:
                'Resumen de tutoría del usuario. Null mientras se actúa por un dependiente y para menores supervisados.',
              properties: {
                is_guardian: { type: 'boolean', example: true },
                dependents_count: { type: 'number', example: 2 },
              },
            },
            principal: {
              type: 'object',
              description:
                'Tipo de principal resuelto por el servidor (nunca por un claim del token).',
              properties: {
                kind: {
                  type: 'string',
                  enum: [
                    'user',
                    'guardian_acting',
                    'supervised_user',
                    'linked_device',
                    'age_unknown_user',
                    'released_user',
                  ],
                },
                scopes: {
                  type: 'array',
                  nullable: true,
                  items: { type: 'string' },
                },
                supervision: {
                  type: 'object',
                  nullable: true,
                  description:
                    'Solo para supervised_user. Sin datos de contacto de los tutores.',
                  properties: {
                    status: {
                      type: 'string',
                      enum: ['pending_guardian', 'active'],
                    },
                    pending_since: {
                      type: 'string',
                      format: 'date-time',
                      nullable: true,
                    },
                    guardians: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          display_name: { type: 'string' },
                          relationship_type_name: {
                            type: 'string',
                            nullable: true,
                          },
                        },
                      },
                    },
                    summary_visible_to_guardians: {
                      type: 'boolean',
                      example: true,
                    },
                    days_left: { type: 'number', nullable: true, example: 83 },
                  },
                },
              },
            },
            pending_club_membership: {
              type: 'object',
              nullable: true,
              description:
                'Solicitud de membresía PENDIENTE propia (la más reciente), solo para un teléfono vinculado (principal.kind linked_device) o un menor supervisado activo que aún no tiene club activo. null en cualquier otro caso. Sin datos del revisor, del consentimiento ni de otras personas.',
              properties: {
                club_name: {
                  type: 'string',
                  nullable: true,
                  example: 'Club Panteras',
                },
                club_type_name: {
                  type: 'string',
                  nullable: true,
                  example: 'Aventureros',
                },
                club_section_id: { type: 'number', example: 166 },
                requested_at: {
                  type: 'string',
                  format: 'date-time',
                  example: '2026-10-28T15:04:00.000Z',
                },
              },
            },
            mode: {
              type: 'string',
              enum: [
                'adult',
                'teen_pending',
                'teen_supervised',
                'profile_incomplete',
                'released',
              ],
              description:
                'profile_incomplete: edad desconocida (sin fecha de nacimiento y post-registro abierto, p. ej. alta con Google/Apple antes del paso 2). Solo puede terminar el post-registro; el resto responde 403 PRINCIPAL_SCOPE_DENIED. released: adulto liberado al cumplir la mayoría de edad que aún no acepta los términos vigentes (o los aceptó pero falta el correo); ver principal.release.',
            },
            family_features: {
              type: 'object',
              properties: {
                teen_login: { type: 'boolean' },
                linked_device: { type: 'boolean' },
                director_create_minor: { type: 'boolean' },
                majority_release: { type: 'boolean' },
              },
            },
            analytics_anonymous: {
              type: 'boolean',
              description:
                'true para menores de edad y edad desconocida: la app nunca identifica en PostHog/Sentry.',
            },
          },
          required: [
            'user_id',
            'email',
            'roles',
            'permissions',
            'authorization',
            'post_register_complete',
            'legal',
          ],
        },
      },
      required: ['status', 'data'],
    },
  })
  async getProfile(@CurrentUser() user: AuthPrincipal) {
    return this.authService.getProfile(user.userId, user);
  }

  @Patch('me/context')
  @ActingScope('club:context')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Cambiar contexto activo de club/instancia del usuario',
  })
  @ApiResponse({
    status: 200,
    description: 'Contexto activo actualizado',
  })
  @ApiResponse({
    status: 400,
    description: 'La asignación no pertenece o no está activa para el usuario',
  })
  async setActiveContext(
    @CurrentUser() user: { userId: string },
    @Body() dto: SetActiveClubContextDto,
  ) {
    return this.authService.setActiveClubContext(user.userId, dto);
  }

  @Get('profile/completion-status')
  @ActingScope('self:read')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Obtener estado del post-registro' })
  @ApiResponse({
    status: 200,
    description: 'Estado del post-registro del usuario',
  })
  async getCompletionStatus(@CurrentUser() user: { userId: string }) {
    return this.authService.getCompletionStatus(user.userId);
  }

  /**
   * DELETE /auth/me — Account self-deletion (Apple guideline 5.1.1v)
   *
   * Requires current password in body for re-authentication.
   * Rate limited to 1 request per hour per user to prevent abuse.
   *
   * On success:
   *   - All BA sessions revoked
   *   - User soft-deleted (active = false) + PII anonymized
   *   - FCM tokens deactivated
   *   - Profile picture removed from R2
   *   - Audit log entry created
   *
   * Response: 204 No Content
   */
  @Delete('me')
  // account:manage: an unknown-age account (social sign-up before step 2) must
  // still be able to leave. Teens, guardians acting and devices never hold it.
  @ActingScope('account:manage')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  // Strict rate limit: 3 requests per hour. Destructive action, but a typo or a
  // stale id token must not lock the user out for a full hour.
  @Throttle(namedThrottle({ ttl: 3600000, limit: 3 }))
  @ApiOperation({
    summary: 'Eliminar cuenta del usuario autenticado',
    description:
      'Elimina de forma permanente la cuenta. Requiere la contraseña actual o un id token reciente de Google/Apple vinculado a la cuenta. ' +
      'Revoca todas las sesiones, anonimiza PII y elimina archivos de almacenamiento. ' +
      'Requerido por Apple App Store guideline 5.1.1(v).',
  })
  @ApiBody({ type: DeleteAccountDto })
  @ApiResponse({
    status: 204,
    description: 'Cuenta eliminada exitosamente',
  })
  @ApiResponse({
    status: 401,
    description: 'Contraseña incorrecta o token inválido',
  })
  @ApiResponse({
    status: 409,
    description:
      'AUTH_DELETE_DEPENDENTS_ACK_REQUIRED — tienes menores a tu cargo: consulta GET /guardianships/me/deletion-impact y reenvía con acknowledge_dependents=true',
  })
  @ApiResponse({
    status: 429,
    description: 'Demasiadas solicitudes — límite de 3 por hora',
  })
  async deleteAccount(
    @CurrentUser() user: { userId: string },
    @Body() dto: DeleteAccountDto,
    @Ip() ip: string,
  ): Promise<void> {
    await this.accountDeletionService.deleteAccount(
      user.userId,
      dto.password !== undefined
        ? { password: dto.password }
        : { provider: dto.provider!, idToken: dto.idToken!, nonce: dto.nonce! },
      ip,
      { acknowledgeDependents: dto.acknowledge_dependents === true },
    );
  }

  private extractBearerToken(authorization?: string): string | undefined {
    if (!authorization || !authorization.startsWith('Bearer ')) {
      return undefined;
    }

    return authorization.slice('Bearer '.length).trim();
  }
}
