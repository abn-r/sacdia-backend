import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from './auth.service';
import { TemporalContextFactory } from '../common/clock/temporal-context.factory';
import { ClubAssignmentEffectivityPolicy } from '../common/authorization/club-assignment-effectivity.policy';
import { buildClubAssignmentEffectivityDeps } from '../common/authorization/testing/club-assignment-effectivity.testing';

const effectivityDeps = buildClubAssignmentEffectivityDeps();
import { OnboardingModeService } from '../post-registration/onboarding/onboarding-mode.service';
import { AuthAuditService } from './auth-audit.service';
import { ActingForCache } from './acting-for/acting-for.cache';
import { PostRegistrationRowService } from '../common/services/post-registration-row.service';
import { PrismaService } from '../prisma/prisma.service';
import { BetterAuthService } from '../better-auth/better-auth.service';
import {
  accessJwtClaims,
  deviceJwtClaims,
} from '../common/constants/jwt-audiences';
import {
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  FILE_STORAGE_SERVICE,
  StorageBucketAlias,
} from '../common/services/file-storage.service';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import { EcclesiasticalYearService } from '../common/services/ecclesiastical-year.service';
import { TokenBlacklistService } from '../common/services/token-blacklist.service';
import { EmailService } from '../common/email/email.service';
import { ErrorCode } from '../common/errors/error-codes';
import {
  AppBadRequestException,
  AppException,
  AppForbiddenException,
  AppUnauthorizedException,
} from '../common/errors/app.exception';
import { ClubCycleReadinessService } from '../common/services/club-cycle-readiness.service';
import { LegalService } from '../legal/legal.service';
import { CountryAgePolicyService } from '../common/age/country-age-policy.service';
import { RegistrationAgeBlockService } from '../common/age/registration-age-block.service';
import { FamilyFeatureFlagsService } from '../guardianships/family-feature-flags.service';
import { SupervisionStateService } from '../guardianships/supervision-state.service';
import { LoginFailureCounter } from './login-failure-counter';
import { SupervisedPrincipalResolver } from './supervised/supervised-principal.resolver';
import { LinkedDeviceGate } from './device/linked-device.gate';
import { LinkedDevicesService } from '../guardianships/linked-devices.service';
import { SUPERVISED_LOGIN_EVENTS } from './supervised/supervised-login-events.port';
import {
  AppException,
  AppServiceUnavailableException,
} from '../common/errors/app.exception';

describe('AuthService', () => {
  let service: AuthService;
  const originalFrontendUrl = process.env.FRONTEND_URL;
  const originalRejectSnakeCase = process.env.AUTH_REJECT_SNAKE_CASE;

  // -------------------------------------------------------------------------
  // Prisma transaction mock — only users_pr and roles remain in the SACDIA
  // transaction (BA owns the users table insert via prismaAdapter).
  // -------------------------------------------------------------------------
  const mockTx = {
    users: {
      update: jest.fn(),
    },
    users_pr: {
      create: jest.fn(),
    },
    roles: {
      findFirst: jest.fn(),
    },
    users_roles: {
      create: jest.fn(),
    },
    supervised_logins: {
      create: jest.fn(),
    },
  };

  const mockPrismaService = {
    $transaction: jest.fn(),
    users: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    users_pr: {
      findUnique: jest.fn(),
      upsert: jest.fn(),
      createMany: jest.fn(),
      updateMany: jest.fn(),
    },
    supervised_logins: {
      updateMany: jest.fn(),
    },
    club_role_assignments: {
      findFirst: jest.fn(),
    },
    verification: {
      create: jest.fn(),
      findFirst: jest.fn(),
      delete: jest.fn(),
    },
    session: {
      deleteMany: jest.fn(),
    },
    guardianships: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
    },
    countries: {
      findUnique: jest.fn().mockResolvedValue({ country_id: 9 }),
    },
  };

  // -------------------------------------------------------------------------
  // BetterAuthService mock — replaces all SupabaseService calls
  // -------------------------------------------------------------------------
  const mockBetterAuthService = {
    createUser: jest.fn(),
    signInWithIdentifier: jest.fn(),
    getSessionOwnerId: jest.fn(),
    findLinkedDeviceOfSession: jest.fn(),
    refreshSession: jest.fn(),
    signOut: jest.fn(),
    resetPasswordForEmail: jest.fn(),
    resetPasswordWithToken: jest.fn(),
    acceptInvitationWithToken: jest.fn(),
    updateOwnPassword: jest.fn(),
    updatePasswordById: jest.fn(),
    signJwt: jest.fn(),
  };

  const mockFileStorageService = {
    getSignedDownloadUrl: jest.fn(
      async (_bucket: StorageBucketAlias, value: string) => value,
    ),
  };

  const mockAuthorizationContextService = {
    resolveUserAuthorization: jest.fn(),
    invalidateUserAuthorizationCache: jest.fn().mockResolvedValue(undefined),
  };

  const mockActingForCache = { bump: jest.fn().mockResolvedValue(undefined) };

  const CURRENT_YEAR_ID = 5;
  const mockEcclesiasticalYearService = {
    getCurrentYear: jest.fn(),
  };

  const mockClubCycleReadiness = {
    isReady: jest.fn().mockResolvedValue(true),
    assertReady: jest.fn().mockResolvedValue(undefined),
  };

  const TEST_ACCESS_SECRET = 'test-secret-min-32-chars-for-hs256';

  const mockTokenBlacklistService = {
    blacklist: jest.fn(),
    blacklistToken: jest.fn(),
    checkToken: jest.fn(),
    blacklistAllUserTokens: jest.fn(),
    checkUserTokens: jest.fn(),
  };

  const mockConfigService = {
    getOrThrow: jest.fn((key: string) => {
      if (key === 'BETTER_AUTH_SECRET') return TEST_ACCESS_SECRET;
      throw new Error(`Missing env var: ${key}`);
    }),
  };

  const signAccessJwt = (
    sub = 'user-123',
    overrides: Record<string, unknown> = {},
  ) =>
    new JwtService({ secret: TEST_ACCESS_SECRET }).sign(
      {
        sub,
        email: 'juan.garcia@example.com',
        ...accessJwtClaims(),
        ...overrides,
      },
      { algorithm: 'HS256', expiresIn: '8h' },
    );

  const mockEmailService = {
    sendEmailVerification: jest.fn().mockResolvedValue(undefined),
    sendPasswordReset: jest.fn().mockResolvedValue(undefined),
  };

  const LEGAL_STATUS = {
    requires_acceptance: false,
    documents: [
      {
        document_type: 'terms',
        version: '2.0.0-family',
        url: 'https://sacdia.com/terms',
        accepted: true,
        accepted_at: '2026-10-15T22:01:00.000Z',
      },
      {
        document_type: 'privacy',
        version: '2.0.0-family',
        url: 'https://sacdia.com/privacy',
        accepted: true,
        accepted_at: '2026-10-15T22:01:00.000Z',
      },
    ],
  };

  const mockLegalService = {
    assertCurrentVersions: jest.fn(),
    recordOnRegister: jest.fn().mockResolvedValue(undefined),
    getStatus: jest.fn(),
  };

  const mockAgeBlock = {
    isBlocked: jest.fn(),
    block: jest.fn(),
  };

  const mockCountryAgePolicy = {
    getPolicy: jest.fn(),
  };

  const FAMILY_FEATURES = {
    teen_login: true,
    linked_device: false,
    director_create_minor: false,
    majority_release: false,
  };

  const mockFamilyFlags = {
    getAll: jest.fn(),
    isEnabled: jest.fn(),
  };

  const mockSupervisionState = {
    describe: jest.fn(),
  };

  const mockLoginFailures = {
    check: jest.fn(),
    recordFailure: jest.fn(),
    recordSuccess: jest.fn(),
  };

  const mockSupervisedResolver = {
    resolve: jest.fn(),
  };

  const mockDeviceGate = {
    assertActive: jest.fn(),
  };

  const mockLinkedDevices = {
    revokeByLogout: jest.fn(),
  };

  const mockAuthAudit = {
    recordLoginSucceeded: jest.fn().mockResolvedValue(undefined),
    recordLoginFailed: jest.fn().mockResolvedValue(undefined),
    recordLogout: jest.fn().mockResolvedValue(undefined),
  };

  const mockEvents = {
    onTeenSessionStarted: jest.fn(),
    onTeenPasswordChanged: jest.fn(),
    onPasswordReset: jest.fn(),
  };
  const flushEvents = () => new Promise<void>((r) => setImmediate(r));

  beforeEach(async () => {
    mockAgeBlock.isBlocked.mockReset().mockResolvedValue(false);
    mockAgeBlock.block.mockReset().mockResolvedValue(undefined);
    mockFamilyFlags.getAll.mockReset().mockReturnValue(FAMILY_FEATURES);
    mockFamilyFlags.isEnabled.mockReset().mockReturnValue(false);
    mockSupervisionState.describe.mockReset();
    mockLoginFailures.check.mockReset().mockResolvedValue({ locked: false });
    mockLoginFailures.recordFailure
      .mockReset()
      .mockResolvedValue({ lockStarted: false, retryAfterSeconds: 0 });
    mockLoginFailures.recordSuccess.mockReset().mockResolvedValue(undefined);
    mockSupervisedResolver.resolve
      .mockReset()
      .mockResolvedValue({ state: 'adult' });
    mockBetterAuthService.findLinkedDeviceOfSession
      .mockReset()
      .mockResolvedValue(null);
    mockDeviceGate.assertActive.mockReset().mockResolvedValue({ active: true });
    mockLinkedDevices.revokeByLogout.mockReset().mockResolvedValue(undefined);
    mockEvents.onTeenSessionStarted.mockReset();
    mockEvents.onTeenPasswordChanged.mockReset();
    mockEvents.onPasswordReset.mockReset();
    mockPrismaService.supervised_logins.updateMany
      .mockReset()
      .mockResolvedValue({ count: 1 });
    mockPrismaService.users_pr.updateMany
      .mockReset()
      .mockResolvedValue({ count: 0 });
    mockCountryAgePolicy.getPolicy.mockReset().mockResolvedValue({
      minSelfLoginAge: 13,
      ageOfMajority: 18,
      timeZone: 'America/Mexico_City',
    });
    mockLegalService.assertCurrentVersions.mockReset();
    mockLegalService.getStatus.mockResolvedValue(LEGAL_STATUS);
    mockLegalService.recordOnRegister.mockResolvedValue(undefined);
    mockTokenBlacklistService.blacklistToken.mockResolvedValue(undefined);
    mockPrismaService.$transaction.mockImplementation(
      async (callback: (tx: typeof mockTx) => Promise<unknown>) =>
        callback(mockTx),
    );

    mockEcclesiasticalYearService.getCurrentYear.mockResolvedValue({
      year_id: CURRENT_YEAR_ID,
      start_date: new Date('2026-01-01'),
      end_date: new Date('2026-12-31'),
      active: true,
    });
    mockClubCycleReadiness.assertReady.mockResolvedValue(undefined);
    mockClubCycleReadiness.isReady.mockResolvedValue(true);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        PostRegistrationRowService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: BetterAuthService, useValue: mockBetterAuthService },
        { provide: FILE_STORAGE_SERVICE, useValue: mockFileStorageService },
        {
          provide: AuthorizationContextService,
          useValue: mockAuthorizationContextService,
        },
        {
          provide: EcclesiasticalYearService,
          useValue: mockEcclesiasticalYearService,
        },
        {
          provide: ClubCycleReadinessService,
          useValue: mockClubCycleReadiness,
        },
        {
          provide: TokenBlacklistService,
          useValue: mockTokenBlacklistService,
        },
        {
          provide: EmailService,
          useValue: mockEmailService,
        },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: LegalService, useValue: mockLegalService },
        { provide: CountryAgePolicyService, useValue: mockCountryAgePolicy },
        { provide: RegistrationAgeBlockService, useValue: mockAgeBlock },
        { provide: FamilyFeatureFlagsService, useValue: mockFamilyFlags },
        { provide: SupervisionStateService, useValue: mockSupervisionState },
        { provide: LoginFailureCounter, useValue: mockLoginFailures },
        {
          provide: SupervisedPrincipalResolver,
          useValue: mockSupervisedResolver,
        },
        { provide: LinkedDeviceGate, useValue: mockDeviceGate },
        { provide: LinkedDevicesService, useValue: mockLinkedDevices },
        { provide: SUPERVISED_LOGIN_EVENTS, useValue: mockEvents },
        {
          provide: ClubAssignmentEffectivityPolicy,
          useValue: effectivityDeps.policy,
        },
        { provide: TemporalContextFactory, useValue: effectivityDeps.factory },
        OnboardingModeService,
        { provide: AuthAuditService, useValue: mockAuthAudit },
        { provide: ActingForCache, useValue: mockActingForCache },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  afterEach(() => {
    jest.clearAllMocks();
    process.env.FRONTEND_URL = originalFrontendUrl;
    process.env.AUTH_REJECT_SNAKE_CASE = originalRejectSnakeCase;
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  // ---------------------------------------------------------------------------
  // register()
  // ---------------------------------------------------------------------------
  describe('register', () => {
    const registerDto = {
      email: 'juan.garcia@example.com',
      password: 'Password123!',
      name: 'Juan',
      paternal_last_name: 'Garcia',
      maternal_last_name: 'Lopez',
      accepted_terms_version: '2.0.0-family',
      accepted_privacy_version: '2.0.0-family',
    };
    const acceptedVersions = { terms: '2.0.0-family', privacy: '2.0.0-family' };

    const mockBaResult = {
      user: {
        id: 'user-123',
        email: registerDto.email,
        name: registerDto.name,
      },
      session: {
        token: 'ba-session-token',
        expiresAt: new Date(Date.now() + 7 * 86400 * 1000),
      },
      accessToken: 'sacdia-jwt-token',
    };

    it('should register a user successfully', async () => {
      mockBetterAuthService.createUser.mockResolvedValue(mockBaResult);
      mockTx.users_pr.create.mockResolvedValue({ user_id: 'user-123' });
      mockTx.roles.findFirst.mockResolvedValue({
        role_id: 1,
        role_name: 'user',
      });
      mockTx.users_roles.create.mockResolvedValue({
        user_id: 'user-123',
        role_id: 1,
      });
      mockPrismaService.verification.create.mockResolvedValue({});

      const context = { ipAddress: '203.0.113.7', userAgent: 'Dart/3.11' };
      const result = await service.register(registerDto, context);

      expect(mockBetterAuthService.createUser).toHaveBeenCalledWith(
        registerDto.email,
        registerDto.password,
        registerDto.name,
        context,
      );
      expect(mockTx.users_pr.create).toHaveBeenCalled();
      expect(mockTx.users_roles.create).toHaveBeenCalled();
      expect(mockLegalService.assertCurrentVersions).toHaveBeenCalledWith(
        acceptedVersions,
      );
      expect(mockLegalService.recordOnRegister).toHaveBeenCalledWith(
        mockTx,
        'user-123',
        acceptedVersions,
        context,
      );
      expect(result).toMatchObject({
        success: true,
        userId: 'user-123',
        message: 'Usuario registrado exitosamente',
        emailVerificationPending: true,
        status: 'success',
        data: expect.objectContaining({
          user: expect.objectContaining({
            id: 'user-123',
            email: registerDto.email,
            name: registerDto.name,
            paternal_last_name: registerDto.paternal_last_name,
            maternal_last_name: registerDto.maternal_last_name,
            roles: ['user'],
          }),
          needsPostRegistration: true,
          postRegistrationStatus: expect.objectContaining({
            complete: false,
          }),
        }),
      });
    });

    describe('age gate (FP-23)', () => {
      const yearsAgo = (years: number, extraDays = 0): string => {
        const d = new Date();
        d.setUTCFullYear(d.getUTCFullYear() - years);
        d.setUTCDate(d.getUTCDate() + extraDays);
        return d.toISOString().slice(0, 10);
      };

      const stubSuccessfulCreate = () => {
        mockBetterAuthService.createUser.mockResolvedValue(mockBaResult);
        mockTx.users_pr.create.mockResolvedValue({ user_id: 'user-123' });
        mockTx.roles.findFirst.mockResolvedValue({
          role_id: 1,
          role_name: 'user',
        });
        mockTx.users_roles.create.mockResolvedValue({
          user_id: 'user-123',
          role_id: 1,
        });
        mockPrismaService.verification.create.mockResolvedValue({});
      };

      it('blocks a 12-year-old with 422 and creates no rows', async () => {
        await expect(
          service.register({ ...registerDto, birthday: yearsAgo(12) }),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_REGISTRATION_AGE_BELOW_MINIMUM,
          status: 422,
        });

        expect(mockBetterAuthService.createUser).not.toHaveBeenCalled();
        expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
        expect(mockLegalService.recordOnRegister).not.toHaveBeenCalled();
      });

      it('an under-age attempt sets the email block', async () => {
        await expect(
          service.register({ ...registerDto, birthday: yearsAgo(12) }),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_REGISTRATION_AGE_BELOW_MINIMUM,
        });
        expect(mockAgeBlock.block).toHaveBeenCalledWith(registerDto.email);
      });

      it('a blocked email is refused with an adult birthday', async () => {
        mockAgeBlock.isBlocked.mockResolvedValue(true);
        await expect(
          service.register({ ...registerDto, birthday: yearsAgo(30) }),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_REGISTRATION_AGE_BELOW_MINIMUM,
          status: 422,
        });
        expect(mockAgeBlock.isBlocked).toHaveBeenCalledWith(registerDto.email);
        expect(mockBetterAuthService.createUser).not.toHaveBeenCalled();
      });

      it('a blocked email is refused when no birthday is sent', async () => {
        mockAgeBlock.isBlocked.mockResolvedValue(true);
        await expect(
          service.register({ ...registerDto }),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_REGISTRATION_AGE_BELOW_MINIMUM,
        });
        expect(mockBetterAuthService.createUser).not.toHaveBeenCalled();
      });

      it('an adult attempt does not set the block', async () => {
        stubSuccessfulCreate();
        await service.register({ ...registerDto, birthday: yearsAgo(30) });
        expect(mockAgeBlock.block).not.toHaveBeenCalled();
      });

      it('lets a user who turned 13 yesterday register', async () => {
        stubSuccessfulCreate();

        await expect(
          service.register({ ...registerDto, birthday: yearsAgo(13, -1) }),
        ).resolves.toMatchObject({ success: true });
        expect(mockBetterAuthService.createUser).toHaveBeenCalled();
      });

      it('blocks a user who turns 13 tomorrow', async () => {
        await expect(
          service.register({ ...registerDto, birthday: yearsAgo(13, 2) }),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_REGISTRATION_AGE_BELOW_MINIMUM,
        });
        expect(mockBetterAuthService.createUser).not.toHaveBeenCalled();
      });

      it('uses the selected country policy (min 16 blocks a 14-year-old)', async () => {
        mockCountryAgePolicy.getPolicy.mockResolvedValue({
          minSelfLoginAge: 16,
          ageOfMajority: 18,
          timeZone: 'America/Mexico_City',
        });

        await expect(
          service.register({
            ...registerDto,
            birthday: yearsAgo(14),
            country_id: 9,
          }),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_REGISTRATION_AGE_BELOW_MINIMUM,
        });
        expect(mockCountryAgePolicy.getPolicy).toHaveBeenCalledWith(9);
        expect(mockBetterAuthService.createUser).not.toHaveBeenCalled();
      });

      it('does not gate when the birthday is omitted (FP-24 is authoritative)', async () => {
        stubSuccessfulCreate();

        await service.register(registerDto);

        expect(mockCountryAgePolicy.getPolicy).not.toHaveBeenCalled();
        expect(mockBetterAuthService.createUser).toHaveBeenCalled();
      });

      it.each([
        ['15', 15],
        ['13 (turned 13 yesterday)', 13],
        ['17', 17],
      ])(
        'creates the self_registered supervised row (clock starts now) inside the register transaction for a %s-year-old',
        async (_label, years) => {
          stubSuccessfulCreate();
          mockTx.supervised_logins.create.mockResolvedValue({});

          await service.register({
            ...registerDto,
            birthday: yearsAgo(years, years === 13 ? -1 : -10),
          });

          expect(mockTx.supervised_logins.create).toHaveBeenCalledWith({
            data: {
              user_id: 'user-123',
              method: 'email',
              origin: 'self_registered',
              password_set_by: 'self',
              pending_since: expect.any(Date),
            },
          });
        },
      );

      it('creates no supervised row for an adult (18+)', async () => {
        stubSuccessfulCreate();

        await service.register({ ...registerDto, birthday: yearsAgo(18, -5) });

        expect(mockTx.supervised_logins.create).not.toHaveBeenCalled();
      });

      it('creates no supervised row when the birthday is omitted (it is created when the birthday is saved)', async () => {
        stubSuccessfulCreate();

        await service.register(registerDto);

        expect(mockTx.supervised_logins.create).not.toHaveBeenCalled();
      });

      it('a 12-year-old stays blocked and nothing is created', async () => {
        await expect(
          service.register({ ...registerDto, birthday: yearsAgo(12) }),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_REGISTRATION_AGE_BELOW_MINIMUM,
        });
        expect(mockTx.supervised_logins.create).not.toHaveBeenCalled();
      });

      it('follows the country majority: a 17-year-old is an adult where the majority is 16', async () => {
        mockCountryAgePolicy.getPolicy.mockResolvedValue({
          minSelfLoginAge: 13,
          ageOfMajority: 16,
          timeZone: 'America/Mexico_City',
        });
        stubSuccessfulCreate();

        await service.register({
          ...registerDto,
          birthday: yearsAgo(17, -10),
          country_id: 9,
        });

        expect(mockTx.supervised_logins.create).not.toHaveBeenCalled();
      });

      it('rolls the registration back (revokes the BA session) when the supervised row cannot be written', async () => {
        stubSuccessfulCreate();
        mockBetterAuthService.signOut.mockResolvedValue(undefined);
        mockTx.supervised_logins.create.mockRejectedValue(new Error('db'));

        await expect(
          service.register({ ...registerDto, birthday: yearsAgo(15, -10) }),
        ).rejects.toThrow('db');
        expect(mockBetterAuthService.signOut).toHaveBeenCalled();
      });

      describe('persists the age facts (QA BUG-3)', () => {
        // Without the birthday on file the principal resolver sees an adult,
        // so a self-registered 15-year-old had ADULT powers until PATCH /users.
        it('stores the birthday as UTC midnight and the country inside the register transaction', async () => {
          stubSuccessfulCreate();
          mockTx.supervised_logins.create.mockResolvedValue({});
          const birthday = yearsAgo(15, -10);

          await service.register({ ...registerDto, birthday, country_id: 9 });

          expect(mockTx.users.update).toHaveBeenCalledWith({
            where: { user_id: 'user-123' },
            data: {
              paternal_last_name: registerDto.paternal_last_name,
              maternal_last_name: registerDto.maternal_last_name,
              birthday: new Date(`${birthday}T00:00:00.000Z`),
              country_id: 9,
            },
          });
        });

        it('stores the birthday of an adult too', async () => {
          stubSuccessfulCreate();
          const birthday = yearsAgo(30);

          await service.register({ ...registerDto, birthday });

          expect(mockTx.users.update.mock.calls[0][0].data).toMatchObject({
            birthday: new Date(`${birthday}T00:00:00.000Z`),
          });
          expect(mockTx.users.update.mock.calls[0][0].data).not.toHaveProperty(
            'country_id',
          );
        });

        it('does not store an unknown country (the age was checked with the default policy)', async () => {
          stubSuccessfulCreate();
          mockPrismaService.countries.findUnique.mockResolvedValueOnce(null);

          await service.register({
            ...registerDto,
            birthday: yearsAgo(30),
            country_id: 404,
          });

          expect(mockTx.users.update.mock.calls[0][0].data).not.toHaveProperty(
            'country_id',
          );
        });

        it('writes neither field when they are omitted', async () => {
          stubSuccessfulCreate();

          await service.register(registerDto);

          const data = mockTx.users.update.mock.calls[0][0].data;
          expect(data).not.toHaveProperty('birthday');
          expect(data).not.toHaveProperty('country_id');
        });
      });

      it('rejects an unparsable calendar date before creating anything', async () => {
        await expect(
          service.register({ ...registerDto, birthday: '2017-02-31' }),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_REGISTRATION_AGE_BELOW_MINIMUM,
        });
        expect(mockBetterAuthService.createUser).not.toHaveBeenCalled();
      });
    });

    it('should reject a legal version mismatch BEFORE creating any user', async () => {
      mockLegalService.assertCurrentVersions.mockImplementation(() => {
        throw new AppBadRequestException(ErrorCode.LEGAL_VERSION_MISMATCH);
      });

      await expect(
        service.register({ ...registerDto, accepted_terms_version: '0.9' }),
      ).rejects.toMatchObject({ code: ErrorCode.LEGAL_VERSION_MISMATCH });

      expect(mockBetterAuthService.createUser).not.toHaveBeenCalled();
      expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
      expect(mockLegalService.recordOnRegister).not.toHaveBeenCalled();
    });

    it('should revoke BA session when recording the legal acceptance fails', async () => {
      mockBetterAuthService.createUser.mockResolvedValue(mockBaResult);
      mockBetterAuthService.signOut.mockResolvedValue(undefined);
      mockTx.users_pr.create.mockResolvedValue({ user_id: 'user-123' });
      mockTx.roles.findFirst.mockResolvedValue({
        role_id: 1,
        role_name: 'user',
      });
      mockTx.users_roles.create.mockResolvedValue({
        user_id: 'user-123',
        role_id: 1,
      });
      mockLegalService.recordOnRegister.mockRejectedValue(
        new Error('legal insert failed'),
      );

      await expect(service.register(registerDto)).rejects.toThrow(
        'legal insert failed',
      );
      expect(mockBetterAuthService.signOut).toHaveBeenCalledWith(
        mockBaResult.session.token,
      );
    });

    it('should throw when BA createUser fails', async () => {
      mockBetterAuthService.createUser.mockRejectedValue(
        new UnauthorizedException('Email already in use'),
      );

      await expect(service.register(registerDto)).rejects.toThrow(
        UnauthorizedException,
      );
      expect(mockBetterAuthService.signOut).not.toHaveBeenCalled();
    });

    it('should revoke BA session when database transaction fails', async () => {
      mockBetterAuthService.createUser.mockResolvedValue(mockBaResult);
      mockBetterAuthService.signOut.mockResolvedValue(undefined);
      mockTx.users_pr.create.mockRejectedValue(new Error('Database exploded'));

      await expect(service.register(registerDto)).rejects.toThrow(
        'Database exploded',
      );
      expect(mockBetterAuthService.signOut).toHaveBeenCalledWith(
        mockBaResult.session.token,
      );
    });

    it('should revoke BA session when default role does not exist', async () => {
      mockBetterAuthService.createUser.mockResolvedValue(mockBaResult);
      mockBetterAuthService.signOut.mockResolvedValue(undefined);
      mockTx.users_pr.create.mockResolvedValue({ user_id: 'user-123' });
      mockTx.roles.findFirst.mockResolvedValue(null);

      await expect(service.register(registerDto)).rejects.toMatchObject({
        code: ErrorCode.AUTH_USER_ROLE_NOT_FOUND,
      });
      expect(mockBetterAuthService.signOut).toHaveBeenCalledWith(
        mockBaResult.session.token,
      );
    });
  });

  // ---------------------------------------------------------------------------
  // login()
  // ---------------------------------------------------------------------------
  describe('login', () => {
    const loginDto = {
      email: 'juan.garcia@example.com',
      password: 'Password123!',
    };

    const sessionExpiresAt = new Date(1900000000 * 1000);
    const mockBaResult = {
      user: { id: 'user-123', email: loginDto.email },
      session: {
        token: 'ba-opaque-session-token',
        expiresAt: sessionExpiresAt,
      },
      accessToken: 'sacdia-hs256-jwt',
    };

    it('should throw UnauthorizedException when BA credentials are invalid', async () => {
      const warnSpy = jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation();
      mockBetterAuthService.signInWithIdentifier.mockRejectedValue(
        new UnauthorizedException('Invalid login credentials'),
      );

      await expect(service.login(loginDto)).rejects.toMatchObject({
        code: ErrorCode.AUTH_INVALID_CREDENTIALS,
      });

      const warnMessage = String(warnSpy.mock.calls[0]?.[0] ?? '');
      expect(warnMessage).toContain('ju***@example.com');
      expect(warnMessage).not.toContain(loginDto.email);
    });

    it('should throw UnauthorizedException when user is not in local database', async () => {
      mockBetterAuthService.signInWithIdentifier.mockResolvedValue(
        mockBaResult,
      );
      mockPrismaService.users.findUnique.mockResolvedValue(null);

      await expect(service.login(loginDto)).rejects.toMatchObject({
        code: ErrorCode.AUTH_INVALID_CREDENTIALS,
      });
    });

    it('should return tokens, user data, and post-registration state', async () => {
      mockBetterAuthService.signInWithIdentifier.mockResolvedValue(
        mockBaResult,
      );
      mockPrismaService.users.findUnique.mockResolvedValue({
        user_id: 'user-123',
        email: loginDto.email,
        name: 'Juan',
        paternal_last_name: 'Garcia',
        maternal_last_name: 'Lopez',
        user_image: 'https://avatar.test/user-123.png',
        users_pr: {
          complete: false,
          profile_picture_complete: false,
          personal_info_complete: false,
          club_selection_complete: false,
        },
        users_roles: [
          { roles: { role_name: 'user', role_category: 'GLOBAL' } },
          { roles: { role_name: 'director', role_category: 'GLOBAL' } },
        ],
      });

      const context = { ipAddress: '203.0.113.7', userAgent: 'Dart/3.11' };
      const result = await service.login(loginDto, context);

      expect(mockBetterAuthService.signInWithIdentifier).toHaveBeenCalledWith(
        loginDto.email,
        loginDto.password,
        context,
      );
      expect(result).toEqual({
        status: 'success',
        data: {
          // accessToken = SACDIA HS256 JWT (8h)
          accessToken: 'sacdia-hs256-jwt',
          // refreshToken = BA opaque session token (7-day sliding credential)
          refreshToken: 'ba-opaque-session-token',
          expiresAt: 1900000000,
          tokenType: 'bearer',
          user: {
            id: 'user-123',
            email: loginDto.email,
            name: 'Juan',
            paternal_last_name: 'Garcia',
            maternal_last_name: 'Lopez',
            avatar: 'https://avatar.test/user-123.png',
            roles: ['user', 'director'],
            principal: { kind: 'user', supervision: null },
          },
          needsPostRegistration: true,
          postRegistrationStatus: {
            complete: false,
            profile_picture_complete: false,
            personal_info_complete: false,
            club_selection_complete: false,
          },
          onboarding_mode: 'club',
        },
      });
    });

    describe('onboarding mode (R1.4, R1.9)', () => {
      const loginUser = (usersPr: Record<string, boolean> | null) => ({
        user_id: 'user-123',
        email: loginDto.email,
        name: 'Juan',
        paternal_last_name: 'Garcia',
        maternal_last_name: 'Lopez',
        user_image: null,
        users_pr: usersPr,
        users_roles: [],
      });
      const incomplete = {
        complete: false,
        profile_picture_complete: false,
        personal_info_complete: false,
        club_selection_complete: false,
      };
      const profileOf = (
        globalRoles: string[],
        clubAssignments: unknown[],
      ) => ({
        authorization: {
          grants: {
            global_roles: globalRoles.map((role_name) => ({
              role_name,
              permissions: [],
              scope: {},
            })),
            club_assignments: clubAssignments,
            direct_permissions: [],
          },
          active_assignment: { assignment_id: null },
          effective: { permissions: [], scope: { global: {}, club: null } },
        },
        legacy: { roles: globalRoles },
      });

      beforeEach(() => {
        mockBetterAuthService.signInWithIdentifier.mockResolvedValue(
          mockBaResult,
        );
      });

      it('club: unchanged, needsPostRegistration follows complete', async () => {
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          profileOf(['user'], []),
        );
        mockPrismaService.users.findUnique.mockResolvedValue(
          loginUser(incomplete),
        );

        const result = await service.login(loginDto);

        expect(result.data).toMatchObject({
          onboarding_mode: 'club',
          needsPostRegistration: true,
        });
        expect(mockPrismaService.users_pr.updateMany).not.toHaveBeenCalled();
      });

      it('club_exempt: asks for the steps, and reconciles + reports complete when both are done', async () => {
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          profileOf(['pastor'], []),
        );
        mockPrismaService.users.findUnique.mockResolvedValue(
          loginUser(incomplete),
        );
        const pending = await service.login(loginDto);
        expect(pending.data).toMatchObject({
          onboarding_mode: 'club_exempt',
          needsPostRegistration: true,
        });

        mockPrismaService.users.findUnique.mockResolvedValue(
          loginUser({
            ...incomplete,
            profile_picture_complete: true,
            personal_info_complete: true,
          }),
        );
        mockPrismaService.users_pr.updateMany.mockResolvedValue({ count: 1 });
        const healed = await service.login(loginDto);

        expect(healed.data).toMatchObject({
          onboarding_mode: 'club_exempt',
          needsPostRegistration: false,
          postRegistrationStatus: { complete: true },
        });
        expect(
          mockAuthorizationContextService.invalidateUserAuthorizationCache,
        ).toHaveBeenCalledWith('user-123');
        expect(mockActingForCache.bump).toHaveBeenCalledWith('user-123');
      });

      // Every catalog role now has a surface; `future-panel-role` stands for a global role without one.
      it('panel_only: needsPostRegistration false, stored complete reported as is, nothing written', async () => {
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          profileOf(['future-panel-role'], []),
        );
        mockPrismaService.users.findUnique.mockResolvedValue(
          loginUser(incomplete),
        );

        const result = await service.login(loginDto);

        expect(result.data).toMatchObject({
          onboarding_mode: 'panel_only',
          needsPostRegistration: false,
          postRegistrationStatus: { complete: false },
        });
        expect(mockPrismaService.users_pr.updateMany).not.toHaveBeenCalled();
      });

      it('S1.9 a self-registered user (only role user, no club) is club and still needs post-registration', async () => {
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          profileOf(['user'], []),
        );
        mockPrismaService.users.findUnique.mockResolvedValue(loginUser(null));

        const result = await service.login(loginDto);

        expect(result.data).toMatchObject({
          onboarding_mode: 'club',
          needsPostRegistration: true,
          postRegistrationStatus: null,
        });
      });

      it('falls back to club (the behavior before the mode) when the profile cannot be resolved', async () => {
        const warn = jest
          .spyOn((service as any).onboardingMode.logger, 'warn')
          .mockImplementation();
        mockAuthorizationContextService.resolveUserAuthorization.mockRejectedValue(
          new Error('redis down'),
        );
        mockPrismaService.users.findUnique.mockResolvedValue(
          loginUser(incomplete),
        );

        const result = await service.login(loginDto);

        expect(result.data).toMatchObject({
          onboarding_mode: 'club',
          needsPostRegistration: true,
        });
        expect(warn).toHaveBeenCalled();
      });
    });

    it('should compute needsPostRegistration=false when users_pr.complete is true', async () => {
      mockBetterAuthService.signInWithIdentifier.mockResolvedValue(
        mockBaResult,
      );
      mockPrismaService.users.findUnique.mockResolvedValue({
        user_id: 'user-123',
        email: loginDto.email,
        name: 'Juan',
        paternal_last_name: 'Garcia',
        maternal_last_name: 'Lopez',
        user_image: null,
        users_pr: {
          complete: true,
          profile_picture_complete: true,
          personal_info_complete: true,
          club_selection_complete: true,
        },
        users_roles: [],
      });

      const result = await service.login(loginDto);

      expect(result.data.needsPostRegistration).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // login() with identifiers, lockout and the principal (phase 3a)
  // ---------------------------------------------------------------------------
  describe('login by identifier (phase 3a)', () => {
    const sessionExpiresAt = new Date(1900000000 * 1000);
    const baResult = (id = 'teen-1') => ({
      user: { id, email: null },
      session: {
        token: 'ba-opaque-session-token',
        expiresAt: sessionExpiresAt,
      },
      accessToken: 'sacdia-hs256-jwt',
    });
    const userRow = (id = 'teen-1') => ({
      user_id: id,
      email: null,
      name: 'Ana',
      paternal_last_name: 'Perez',
      maternal_last_name: null,
      user_image: null,
      users_pr: {
        complete: true,
        profile_picture_complete: true,
        personal_info_complete: true,
        club_selection_complete: true,
      },
      users_roles: [],
    });
    const context = { ipAddress: '203.0.113.7', userAgent: 'Dart/3.11' };

    it('passes a handle through as the identifier (trimmed) and logs it nowhere', async () => {
      const warn = jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation();
      mockBetterAuthService.signInWithIdentifier.mockRejectedValue(
        new AppUnauthorizedException(ErrorCode.AUTH_INVALID_CREDENTIALS),
      );

      await expect(
        service.login(
          { identifier: '  ana-7kq4m9tx ', password: 'Password123!' },
          context,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.AUTH_INVALID_CREDENTIALS });

      expect(mockBetterAuthService.signInWithIdentifier).toHaveBeenCalledWith(
        'ana-7kq4m9tx',
        'Password123!',
        context,
      );
      const logged = warn.mock.calls.map((call) => String(call[0])).join('\n');
      expect(logged).not.toContain('ana-7kq4m9tx');
      expect(logged).toContain('[handle]');
    });

    it('keeps the legacy email field working and masks it in the log', async () => {
      const warn = jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation();
      mockBetterAuthService.signInWithIdentifier.mockRejectedValue(
        new AppUnauthorizedException(ErrorCode.AUTH_INVALID_CREDENTIALS),
      );

      await expect(
        service.login({ email: 'juan.garcia@example.com', password: 'x' }),
      ).rejects.toMatchObject({ code: ErrorCode.AUTH_INVALID_CREDENTIALS });

      expect(mockBetterAuthService.signInWithIdentifier).toHaveBeenCalledWith(
        'juan.garcia@example.com',
        'x',
        undefined,
      );
      expect(String(warn.mock.calls[0]?.[0])).not.toContain('juan.garcia@');
    });

    it('logs in an email teen and a handle teen with the standard payload plus the principal', async () => {
      mockBetterAuthService.signInWithIdentifier.mockResolvedValue(baResult());
      mockPrismaService.users.findUnique.mockResolvedValue(userRow());
      mockSupervisedResolver.resolve.mockResolvedValue({
        state: 'supervised',
        supervision: 'pending_guardian',
      });

      for (const identifier of ['teen@example.com', 'ana-7kq4m9tx']) {
        const result = await service.login(
          { identifier, password: 'Password123!' },
          context,
        );
        expect(result.data.user.principal).toEqual({
          kind: 'supervised_user',
          supervision: 'pending_guardian',
        });
        expect(result.data).toMatchObject({
          accessToken: 'sacdia-hs256-jwt',
          refreshToken: 'ba-opaque-session-token',
          tokenType: 'bearer',
        });
      }
    });

    it('answers an active teen with supervision active and an adult with kind user', async () => {
      mockBetterAuthService.signInWithIdentifier.mockResolvedValue(baResult());
      mockPrismaService.users.findUnique.mockResolvedValue(userRow());

      mockSupervisedResolver.resolve.mockResolvedValue({
        state: 'supervised',
        supervision: 'active',
      });
      expect(
        (await service.login({ identifier: 'ana-7kq4m9tx', password: 'p' }))
          .data.user.principal,
      ).toEqual({ kind: 'supervised_user', supervision: 'active' });

      mockSupervisedResolver.resolve.mockResolvedValue({ state: 'adult' });
      expect(
        (await service.login({ identifier: 'ana-7kq4m9tx', password: 'p' }))
          .data.user.principal,
      ).toEqual({ kind: 'user', supervision: null });
    });

    it('answers an unknown-age account (NULL birthday, post-registration open) with kind age_unknown_user', async () => {
      mockBetterAuthService.signInWithIdentifier.mockResolvedValue(baResult());
      mockPrismaService.users.findUnique.mockResolvedValue(userRow());
      mockSupervisedResolver.resolve.mockResolvedValue({
        state: 'profile_incomplete',
      });

      expect(
        (await service.login({ identifier: 'ana-7kq4m9tx', password: 'p' }))
          .data.user.principal,
      ).toEqual({ kind: 'age_unknown_user', supervision: null });
    });

    describe('guardian notices', () => {
      beforeEach(() => {
        mockBetterAuthService.signInWithIdentifier.mockResolvedValue(
          baResult(),
        );
        mockPrismaService.users.findUnique.mockResolvedValue(userRow());
      });

      it('a supervised teen password login tells the verified guardians (new session)', async () => {
        mockSupervisedResolver.resolve.mockResolvedValue({
          state: 'supervised',
          supervision: 'active',
        });

        await service.login({ identifier: 'ana-7kq4m9tx', password: 'p' });
        await flushEvents();

        expect(mockEvents.onTeenSessionStarted).toHaveBeenCalledWith({
          userId: 'teen-1',
        });
      });

      it('an adult login sends nothing', async () => {
        await service.login({ identifier: 'adult@example.com', password: 'p' });
        await flushEvents();
        expect(mockEvents.onTeenSessionStarted).not.toHaveBeenCalled();
      });

      it('the login still answers 200 when the notifier throws', async () => {
        mockSupervisedResolver.resolve.mockResolvedValue({
          state: 'supervised',
          supervision: 'active',
        });
        mockEvents.onTeenSessionStarted.mockRejectedValue(
          new Error('fcm down'),
        );

        await expect(
          service.login({ identifier: 'ana-7kq4m9tx', password: 'p' }),
        ).resolves.toMatchObject({ status: 'success' });
        await flushEvents();
      });

      it('a failed login (wrong password) sends no new-session notice', async () => {
        mockBetterAuthService.signInWithIdentifier.mockRejectedValue(
          new AppUnauthorizedException(ErrorCode.AUTH_INVALID_CREDENTIALS),
        );
        await expect(
          service.login({ identifier: 'ana-7kq4m9tx', password: 'wrong' }),
        ).rejects.toBeDefined();
        await flushEvents();
        expect(mockEvents.onTeenSessionStarted).not.toHaveBeenCalled();
      });
    });

    describe('lockout', () => {
      it('checks the lock BEFORE the credentials: 429 AUTH_LOGIN_LOCKED, no credential check, no failure counted', async () => {
        mockLoginFailures.check.mockResolvedValue({
          locked: true,
          retryAfterSeconds: 900,
        });

        let thrown: unknown;
        try {
          await service.login(
            { identifier: 'ana-7kq4m9tx', password: 'Password123!' },
            context,
          );
        } catch (error) {
          thrown = error;
        }

        expect(thrown).toBeInstanceOf(AppException);
        expect(thrown).toMatchObject({
          code: ErrorCode.AUTH_LOGIN_LOCKED,
          status: 429,
        });
        expect((thrown as AppException).getResponse().namedArgs).toEqual({
          retry_after_seconds: 900,
        });
        expect(mockLoginFailures.check).toHaveBeenCalledWith(
          'ana-7kq4m9tx',
          '203.0.113.7',
        );
        expect(
          mockBetterAuthService.signInWithIdentifier,
        ).not.toHaveBeenCalled();
        expect(mockLoginFailures.recordFailure).not.toHaveBeenCalled();
        expect(mockLoginFailures.recordSuccess).not.toHaveBeenCalled();
      });

      it('counts a wrong password against the identifier and the IP', async () => {
        mockBetterAuthService.signInWithIdentifier.mockRejectedValue(
          new AppUnauthorizedException(ErrorCode.AUTH_INVALID_CREDENTIALS),
        );

        await expect(
          service.login(
            { identifier: 'ana-7kq4m9tx', password: 'wrong' },
            context,
          ),
        ).rejects.toMatchObject({ code: ErrorCode.AUTH_INVALID_CREDENTIALS });

        expect(mockLoginFailures.recordFailure).toHaveBeenCalledWith(
          'ana-7kq4m9tx',
          '203.0.113.7',
        );
      });

      it('does not count unexpected errors (a database blip is not a guess) but still answers the uniform 401', async () => {
        mockBetterAuthService.signInWithIdentifier.mockRejectedValue(
          new Error('db down'),
        );

        await expect(
          service.login({ identifier: 'ana-7kq4m9tx', password: 'p' }),
        ).rejects.toMatchObject({ code: ErrorCode.AUTH_INVALID_CREDENTIALS });

        expect(mockLoginFailures.recordFailure).not.toHaveBeenCalled();
      });

      it('resets the counter of the identifier after a successful login', async () => {
        mockBetterAuthService.signInWithIdentifier.mockResolvedValue(
          baResult(),
        );
        mockPrismaService.users.findUnique.mockResolvedValue(userRow());

        await service.login({ identifier: 'ana-7kq4m9tx', password: 'p' });

        expect(mockLoginFailures.recordSuccess).toHaveBeenCalledWith(
          'ana-7kq4m9tx',
        );
      });

      it('a counter that cannot be reset never fails a good login', async () => {
        mockBetterAuthService.signInWithIdentifier.mockResolvedValue(
          baResult(),
        );
        mockPrismaService.users.findUnique.mockResolvedValue(userRow());
        mockLoginFailures.recordSuccess.mockRejectedValue(new Error('redis'));

        await expect(
          service.login({ identifier: 'ana-7kq4m9tx', password: 'p' }),
        ).resolves.toMatchObject({ status: 'success' });
      });

      it('a counter that cannot record never turns the 401 into a 500', async () => {
        mockBetterAuthService.signInWithIdentifier.mockRejectedValue(
          new AppUnauthorizedException(ErrorCode.AUTH_INVALID_CREDENTIALS),
        );
        mockLoginFailures.recordFailure.mockRejectedValue(new Error('redis'));

        await expect(
          service.login({ identifier: 'ana-7kq4m9tx', password: 'p' }),
        ).rejects.toMatchObject({ code: ErrorCode.AUTH_INVALID_CREDENTIALS });
      });
    });

    describe('blocked after a CORRECT password', () => {
      it.each([
        [ErrorCode.AUTH_SUPERVISED_LOGIN_DISABLED],
        [ErrorCode.AUTH_ACCOUNT_FROZEN],
      ])(
        'passes the 403 %s through untouched and counts no failure',
        async (code) => {
          mockBetterAuthService.signInWithIdentifier.mockRejectedValue(
            new AppForbiddenException(code),
          );

          await expect(
            service.login({ identifier: 'ana-7kq4m9tx', password: 'p' }),
          ).rejects.toMatchObject({ code, status: 403 });

          expect(mockLoginFailures.recordFailure).not.toHaveBeenCalled();
        },
      );
    });
  });

  // ---------------------------------------------------------------------------
  // Attributed session audit (Auditoria V2): LOGIN / LOGIN_FAILED / LOGOUT
  // ---------------------------------------------------------------------------
  describe('attributed session audit', () => {
    afterEach(() => {
      mockBetterAuthService.getSessionOwnerId.mockReset();
    });

    const loginDto = {
      email: 'juan.garcia@example.com',
      password: 'Password123!',
    };
    const context = { ipAddress: '203.0.113.7', userAgent: 'SACDIA/1.2 (iOS)' };
    const baResult = {
      user: { id: 'user-123', email: loginDto.email },
      session: { token: 'ba-token', expiresAt: new Date(1900000000 * 1000) },
      accessToken: 'sacdia-hs256-jwt',
    };
    const userRow = (roles: Array<[string, string]>) => ({
      user_id: 'user-123',
      email: loginDto.email,
      name: 'Juan',
      paternal_last_name: 'Garcia',
      maternal_last_name: null,
      user_image: null,
      users_pr: {
        complete: true,
        profile_picture_complete: true,
        personal_info_complete: true,
        club_selection_complete: true,
      },
      users_roles: roles.map(([role_name, role_category]) => ({
        roles: { role_name, role_category },
      })),
    });

    it('a good login records LOGIN for the person, under their non-baseline global role', async () => {
      mockBetterAuthService.signInWithIdentifier.mockResolvedValue(baResult);
      mockPrismaService.users.findUnique.mockResolvedValue(
        userRow([
          ['user', 'GLOBAL'],
          ['super-admin', 'GLOBAL'],
        ]),
      );

      await service.login(loginDto, context);

      expect(mockAuthAudit.recordLoginSucceeded).toHaveBeenCalledWith({
        userId: 'user-123',
        roleName: 'super-admin',
        context,
        path: '/api/v1/auth/login',
        statusCode: 200,
      });
      expect(mockAuthAudit.recordLoginFailed).not.toHaveBeenCalled();
    });

    it('a person with no role is audited without role', async () => {
      mockBetterAuthService.signInWithIdentifier.mockResolvedValue(baResult);
      mockPrismaService.users.findUnique.mockResolvedValue(userRow([]));

      await service.login(loginDto, context);

      expect(mockAuthAudit.recordLoginSucceeded).toHaveBeenCalledWith(
        expect.objectContaining({ roleName: null }),
      );
    });

    it('bad credentials record LOGIN_FAILED with the raw identifier (the audit service masks it) and answer the same 401', async () => {
      mockBetterAuthService.signInWithIdentifier.mockRejectedValue(
        new AppUnauthorizedException(ErrorCode.AUTH_INVALID_CREDENTIALS),
      );

      await expect(service.login(loginDto, context)).rejects.toMatchObject({
        code: ErrorCode.AUTH_INVALID_CREDENTIALS,
      });

      expect(mockAuthAudit.recordLoginFailed).toHaveBeenCalledWith({
        identifier: loginDto.email,
        context,
        path: '/api/v1/auth/login',
        statusCode: 401,
      });
      expect(mockAuthAudit.recordLoginSucceeded).not.toHaveBeenCalled();
    });

    it('a 403 after a CORRECT password is not a failed login attempt', async () => {
      mockBetterAuthService.signInWithIdentifier.mockRejectedValue(
        new AppForbiddenException(ErrorCode.AUTH_ACCOUNT_FROZEN),
      );

      await expect(service.login(loginDto, context)).rejects.toBeDefined();

      expect(mockAuthAudit.recordLoginFailed).not.toHaveBeenCalled();
    });

    it('logout by refresh token records LOGOUT for the verified session owner, resolved before the session is deleted', async () => {
      const order: string[] = [];
      mockBetterAuthService.getSessionOwnerId.mockImplementation(() => {
        order.push('owner');
        return Promise.resolve('user-123');
      });
      mockBetterAuthService.signOut.mockImplementation(() => {
        order.push('signOut');
        return Promise.resolve(undefined);
      });

      await service.logout({
        refreshToken: 'ba-session-token',
        userAgent: 'SACDIA/1.2 (iOS)',
        ipAddress: '203.0.113.7',
      });

      expect(order).toEqual(['owner', 'signOut']);
      expect(mockAuthAudit.recordLogout).toHaveBeenCalledWith({
        userId: 'user-123',
        context: { ipAddress: '203.0.113.7', userAgent: 'SACDIA/1.2 (iOS)' },
        path: '/api/v1/auth/logout',
        statusCode: 200,
      });
    });

    it('access-only logout takes the actor from a genuine access JWT', async () => {
      mockTokenBlacklistService.blacklistToken.mockResolvedValue(undefined);

      await service.logout({ accessToken: signAccessJwt('user-9') });

      expect(mockAuthAudit.recordLogout).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'user-9' }),
      );
    });

    it('an unverifiable token attributes nothing (no event on an unproven claim)', async () => {
      mockBetterAuthService.getSessionOwnerId.mockResolvedValue(null);

      await service.logout({
        refreshToken: 'unknown-token',
        accessToken: 'not-a-jwt',
      });

      expect(mockAuthAudit.recordLogout).not.toHaveBeenCalled();
    });

    it('a failing owner lookup never breaks the logout', async () => {
      mockBetterAuthService.getSessionOwnerId.mockRejectedValue(
        new Error('db down'),
      );
      mockBetterAuthService.signOut.mockResolvedValue(undefined);

      await expect(
        service.logout({ refreshToken: 'ba-session-token' }),
      ).resolves.toMatchObject({ success: true });
      expect(mockAuthAudit.recordLogout).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // logout()
  // ---------------------------------------------------------------------------
  describe('logout', () => {
    it('should revoke BA session when refreshToken (BA session token) is provided', async () => {
      mockBetterAuthService.signOut.mockResolvedValue(undefined);

      const result = await service.logout({
        refreshToken: 'ba-session-token',
        userAgent: 'test-agent',
      });

      expect(mockBetterAuthService.signOut).toHaveBeenCalledWith(
        'ba-session-token',
      );
      expect(result).toEqual({
        success: true,
        message: 'Sesión cerrada (best effort)',
        revocationAttempted: true,
        revocationSucceeded: true,
        path: 'session',
      });
    });

    it('a device logging out ("Desvincular") revokes the device BEFORE the session is deleted (the revoke deletes the session atomically)', async () => {
      const device = {
        sessionId: 'sid-device',
        linkedDeviceId: 'device-1',
        dependentUserId: 'child-1',
        revokedAt: null,
        absoluteExpiresAt: new Date(Date.now() + 86_400_000),
      };
      mockBetterAuthService.findLinkedDeviceOfSession.mockResolvedValue(device);
      const order: string[] = [];
      mockBetterAuthService.signOut.mockImplementation(() => {
        order.push('signOut');
        return Promise.resolve(undefined);
      });
      mockLinkedDevices.revokeByLogout.mockImplementation(() => {
        order.push('revoke');
        return Promise.resolve(undefined);
      });

      const result = await service.logout({ refreshToken: 'device-session' });

      expect(order).toEqual(['revoke', 'signOut']);
      expect(mockLinkedDevices.revokeByLogout).toHaveBeenCalledWith('device-1');
      expect(result.revocationSucceeded).toBe(true);
    });

    it('when the device revoke fails the session is STILL signed out (the cap self-heals the orphan row later)', async () => {
      mockBetterAuthService.findLinkedDeviceOfSession.mockResolvedValue({
        sessionId: 's',
        linkedDeviceId: 'device-1',
        dependentUserId: 'child-1',
        revokedAt: null,
        absoluteExpiresAt: new Date(Date.now() + 86_400_000),
      });
      mockLinkedDevices.revokeByLogout.mockRejectedValue(new Error('boom'));
      mockBetterAuthService.signOut.mockResolvedValue(undefined);

      const result = await service.logout({ refreshToken: 'device-session' });

      expect(mockBetterAuthService.signOut).toHaveBeenCalledWith(
        'device-session',
      );
      expect(result).toMatchObject({
        success: true,
        revocationAttempted: true,
        revocationSucceeded: true,
      });
    });

    it('an already revoked device is not revoked again on logout', async () => {
      mockBetterAuthService.findLinkedDeviceOfSession.mockResolvedValue({
        sessionId: 's',
        linkedDeviceId: 'device-1',
        dependentUserId: 'child-1',
        revokedAt: new Date(),
        absoluteExpiresAt: new Date(),
      });
      mockBetterAuthService.signOut.mockResolvedValue(undefined);

      await service.logout({ refreshToken: 'device-session' });

      expect(mockLinkedDevices.revokeByLogout).not.toHaveBeenCalled();
    });

    it('a user logout never touches the device service', async () => {
      mockBetterAuthService.signOut.mockResolvedValue(undefined);

      await service.logout({ refreshToken: 'ba-session-token' });

      expect(mockLinkedDevices.revokeByLogout).not.toHaveBeenCalled();
    });

    it('a failing device revoke or lookup never breaks the logout', async () => {
      mockBetterAuthService.findLinkedDeviceOfSession.mockResolvedValue({
        sessionId: 's',
        linkedDeviceId: 'device-1',
        dependentUserId: 'child-1',
        revokedAt: null,
        absoluteExpiresAt: new Date(),
      });
      mockBetterAuthService.signOut.mockResolvedValue(undefined);
      mockLinkedDevices.revokeByLogout.mockRejectedValue(new Error('boom'));

      await expect(
        service.logout({ refreshToken: 'device-session' }),
      ).resolves.toMatchObject({ success: true });

      mockBetterAuthService.findLinkedDeviceOfSession.mockRejectedValue(
        new Error('db'),
      );
      await expect(
        service.logout({ refreshToken: 'device-session' }),
      ).resolves.toMatchObject({ success: true });
    });

    it('should return success even when BA signOut throws (best effort)', async () => {
      mockBetterAuthService.signOut.mockRejectedValue(
        new Error('Session not found'),
      );

      const result = await service.logout({
        refreshToken: 'ba-session-token',
      });

      expect(result).toEqual({
        success: true,
        message: 'Sesión cerrada (best effort)',
        revocationAttempted: true,
        revocationSucceeded: false,
        path: 'session',
      });
    });

    it('should return access_only path when only SACDIA JWT access token is provided', async () => {
      // SACDIA JWT: BA has no record of it — cannot revoke server-side
      const result = await service.logout({
        accessToken: 'sacdia-hs256-jwt',
      });

      expect(mockBetterAuthService.signOut).not.toHaveBeenCalled();
      expect(result).toEqual({
        success: true,
        message: 'Sesión cerrada (best effort)',
        revocationAttempted: false,
        revocationSucceeded: false,
        path: 'access_only',
      });
    });

    it('should return none path when no tokens are provided', async () => {
      const result = await service.logout({});

      expect(mockBetterAuthService.signOut).not.toHaveBeenCalled();
      expect(result).toEqual({
        success: true,
        message: 'Sesión cerrada (best effort)',
        revocationAttempted: false,
        revocationSucceeded: false,
        path: 'none',
      });
    });

    it('should prefer refreshToken over accessToken when both are provided', async () => {
      mockBetterAuthService.signOut.mockResolvedValue(undefined);

      const result = await service.logout({
        accessToken: 'sacdia-hs256-jwt',
        refreshToken: 'ba-session-token',
      });

      expect(mockBetterAuthService.signOut).toHaveBeenCalledWith(
        'ba-session-token',
      );
      expect(result.path).toBe('session');
    });
  });

  // ---------------------------------------------------------------------------
  // refreshSession()
  // ---------------------------------------------------------------------------
  describe('refreshSession', () => {
    const sessionExpiresAt = new Date(1900000000 * 1000);
    const mockBaResult = {
      user: { id: 'user-123', email: 'juan.garcia@example.com' },
      session: { token: 'same-ba-session-token', expiresAt: sessionExpiresAt },
      accessToken: 'new-sacdia-jwt',
    };

    it('should throw BadRequestException when refresh token is missing', async () => {
      await expect(service.refreshSession({})).rejects.toMatchObject({
        code: ErrorCode.AUTH_REFRESH_TOKEN_REQUIRED,
      });
    });

    it('should throw UnauthorizedException when BA refreshSession fails', async () => {
      mockBetterAuthService.refreshSession.mockRejectedValue(
        new UnauthorizedException('Session not found or expired'),
      );

      await expect(
        service.refreshSession({ refreshToken: 'invalid-session-token' }),
      ).rejects.toMatchObject({ code: ErrorCode.AUTH_REFRESH_TOKEN_INVALID });
    });

    it('should reject legacy snake_case field by default', async () => {
      process.env.AUTH_REJECT_SNAKE_CASE = 'true';

      await expect(
        service.refreshSession({ refresh_token: 'legacy-token' }),
      ).rejects.toMatchObject({
        code: ErrorCode.AUTH_REFRESH_TOKEN_LEGACY_REMOVED,
      });
    });

    it('should return new SACDIA JWT with same BA session token', async () => {
      mockBetterAuthService.refreshSession.mockResolvedValue(mockBaResult);

      const result = await service.refreshSession({
        refreshToken: 'ba-session-token',
      });

      expect(mockBetterAuthService.refreshSession).toHaveBeenCalledWith(
        'ba-session-token',
      );
      expect(result).toEqual({
        status: 'success',
        data: {
          accessToken: 'new-sacdia-jwt',
          refreshToken: 'same-ba-session-token',
          expiresAt: 1900000000,
          tokenType: 'bearer',
        },
      });
    });

    it('should allow snake_case input when rollback flag is disabled', async () => {
      process.env.AUTH_REJECT_SNAKE_CASE = 'false';
      mockBetterAuthService.refreshSession.mockResolvedValue(mockBaResult);

      const result = await service.refreshSession({
        refresh_token: 'legacy-ba-session-token',
      });

      expect(mockBetterAuthService.refreshSession).toHaveBeenCalledWith(
        'legacy-ba-session-token',
      );
      expect(result.data.accessToken).toBe('new-sacdia-jwt');
      expect(result.data.refreshToken).toBe('same-ba-session-token');
    });

    it('blacklists the presented access JWT when it belongs to the same user', async () => {
      mockBetterAuthService.refreshSession.mockResolvedValue(mockBaResult);
      mockTokenBlacklistService.blacklistToken.mockResolvedValue(undefined);
      const presented = signAccessJwt();

      await service.refreshSession(
        { refreshToken: 'ba-session-token' },
        { accessToken: presented },
      );

      expect(mockTokenBlacklistService.blacklistToken).toHaveBeenCalledWith(
        presented,
        28800,
      );
    });

    it('does not blacklist when no access JWT is presented', async () => {
      mockBetterAuthService.refreshSession.mockResolvedValue(mockBaResult);

      await service.refreshSession({ refreshToken: 'ba-session-token' });

      expect(mockTokenBlacklistService.blacklistToken).not.toHaveBeenCalled();
    });

    it('does not blacklist a foreign user access JWT', async () => {
      mockBetterAuthService.refreshSession.mockResolvedValue(mockBaResult);
      const presented = signAccessJwt('other-user');

      await service.refreshSession(
        { refreshToken: 'ba-session-token' },
        { accessToken: presented },
      );

      expect(mockTokenBlacklistService.blacklistToken).not.toHaveBeenCalled();
    });

    describe('supervised state (FP3-35: a cut handle session cannot slide back in)', () => {
      beforeEach(() => {
        mockBetterAuthService.getSessionOwnerId
          .mockReset()
          .mockResolvedValue('user-123');
      });

      it.each(['teen_login_disabled', 'login_disabled', 'frozen'])(
        'refuses a blocked (%s) principal with 401 AUTH_SUPERVISED_ACCESS_REVOKED and hands out no token',
        async (cause) => {
          mockBetterAuthService.refreshSession.mockResolvedValue(mockBaResult);
          mockSupervisedResolver.resolve.mockResolvedValue({
            state: 'blocked',
            cause,
          });

          await expect(
            service.refreshSession({ refreshToken: 'ba-session-token' }),
          ).rejects.toMatchObject({
            code: ErrorCode.AUTH_SUPERVISED_ACCESS_REVOKED,
            status: 401,
          });
          expect(mockBetterAuthService.getSessionOwnerId).toHaveBeenCalledWith(
            'ba-session-token',
          );
          expect(mockSupervisedResolver.resolve).toHaveBeenCalledWith(
            'user-123',
          );
        },
      );

      it('a refused refresh never touches the session row (the state is checked BEFORE the slide)', async () => {
        mockBetterAuthService.refreshSession.mockResolvedValue(mockBaResult);
        mockSupervisedResolver.resolve.mockResolvedValue({
          state: 'blocked',
          cause: 'teen_login_disabled',
        });

        await expect(
          service.refreshSession({ refreshToken: 'ba-session-token' }),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_SUPERVISED_ACCESS_REVOKED,
        });

        // refreshSession is what slides the session expiry.
        expect(mockBetterAuthService.refreshSession).not.toHaveBeenCalled();
        expect(mockTokenBlacklistService.blacklistToken).not.toHaveBeenCalled();
      });

      it('resolves the state before it refreshes', async () => {
        const order: string[] = [];
        mockSupervisedResolver.resolve.mockImplementation(() => {
          order.push('resolve');
          return Promise.resolve({ state: 'adult' });
        });
        mockBetterAuthService.refreshSession.mockImplementation(() => {
          order.push('refresh');
          return Promise.resolve(mockBaResult);
        });

        await service.refreshSession({ refreshToken: 'ba-session-token' });

        expect(order).toEqual(['resolve', 'refresh']);
      });

      it('an unknown or expired token has no owner: it goes straight to the refresh, which reports it', async () => {
        mockBetterAuthService.getSessionOwnerId.mockResolvedValue(null);
        mockBetterAuthService.refreshSession.mockRejectedValue(
          new UnauthorizedException('Session not found or expired'),
        );

        await expect(
          service.refreshSession({ refreshToken: 'expired-token' }),
        ).rejects.toMatchObject({ code: ErrorCode.AUTH_REFRESH_TOKEN_INVALID });

        expect(mockSupervisedResolver.resolve).not.toHaveBeenCalled();
        expect(mockBetterAuthService.refreshSession).toHaveBeenCalledWith(
          'expired-token',
        );
      });

      it('a failed owner lookup is the invalid-token 401 and nothing is refreshed', async () => {
        mockBetterAuthService.getSessionOwnerId.mockRejectedValue(
          new Error('db down'),
        );

        await expect(
          service.refreshSession({ refreshToken: 'ba-session-token' }),
        ).rejects.toMatchObject({ code: ErrorCode.AUTH_REFRESH_TOKEN_INVALID });

        expect(mockBetterAuthService.refreshSession).not.toHaveBeenCalled();
      });

      it('a supervised teen who is not blocked (an email teen while the flag is off) refreshes normally', async () => {
        mockBetterAuthService.refreshSession.mockResolvedValue(mockBaResult);
        mockSupervisedResolver.resolve.mockResolvedValue({
          state: 'supervised',
          supervision: 'active',
          login_method: 'email',
        });

        const result = await service.refreshSession({
          refreshToken: 'ba-session-token',
        });

        expect(result.data.accessToken).toBe('new-sacdia-jwt');
      });

      it('a failed state lookup is the 503, never a refresh that fails open (and the session is not slid)', async () => {
        mockBetterAuthService.refreshSession.mockResolvedValue(mockBaResult);
        mockSupervisedResolver.resolve.mockRejectedValue(
          new AppServiceUnavailableException(
            ErrorCode.AUTH_REVOCATION_CHECK_UNAVAILABLE,
          ),
        );

        await expect(
          service.refreshSession({ refreshToken: 'ba-session-token' }),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_REVOCATION_CHECK_UNAVAILABLE,
          status: 503,
        });
        expect(mockBetterAuthService.refreshSession).not.toHaveBeenCalled();
      });
    });

    describe('a device session (3b)', () => {
      const device = {
        sessionId: 'sid-device',
        linkedDeviceId: 'device-1',
        dependentUserId: 'child-1',
        revokedAt: null as Date | null,
        absoluteExpiresAt: new Date(Date.now() + 90 * 86_400_000),
      };

      beforeEach(() => {
        mockBetterAuthService.getSessionOwnerId
          .mockReset()
          .mockResolvedValue('child-1');
        mockBetterAuthService.findLinkedDeviceOfSession.mockResolvedValue(
          device,
        );
      });

      it('runs the DEVICE gate (not the supervised resolver) before the session slides, and refreshes as a device', async () => {
        const order: string[] = [];
        mockDeviceGate.assertActive.mockImplementation(() => {
          order.push('gate');
          return Promise.resolve({ active: true });
        });
        mockBetterAuthService.refreshSession.mockImplementation(() => {
          order.push('refresh');
          return Promise.resolve(mockBaResult);
        });

        await service.refreshSession({ refreshToken: 'device-session' });

        expect(order).toEqual(['gate', 'refresh']);
        expect(mockDeviceGate.assertActive).toHaveBeenCalledWith({
          dependentId: 'child-1',
          sid: 'sid-device',
          deviceId: 'device-1',
        });
        expect(mockSupervisedResolver.resolve).not.toHaveBeenCalled();
        expect(mockBetterAuthService.refreshSession).toHaveBeenCalledWith(
          'device-session',
          { device },
        );
      });

      it('a revoked device row answers AUTH_DEVICE_REVOKED and never slides the session', async () => {
        mockBetterAuthService.findLinkedDeviceOfSession.mockResolvedValue({
          ...device,
          revokedAt: new Date(),
        });

        await expect(
          service.refreshSession({ refreshToken: 'device-session' }),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_DEVICE_REVOKED,
          status: 401,
        });
        expect(mockBetterAuthService.refreshSession).not.toHaveBeenCalled();
      });

      it('the gate refusals (guardianship gone, majority, flag off) are passed through untouched', async () => {
        const refusal = Object.assign(new Error('revoked'), {
          code: ErrorCode.AUTH_DEVICE_REVOKED,
        });
        mockDeviceGate.assertActive.mockRejectedValue(refusal);

        await expect(
          service.refreshSession({ refreshToken: 'device-session' }),
        ).rejects.toBe(refusal);
        expect(mockBetterAuthService.refreshSession).not.toHaveBeenCalled();
      });

      it('past the absolute cap the device code (not the generic refresh failure) reaches the app', async () => {
        mockBetterAuthService.refreshSession.mockRejectedValue(
          new AppException(ErrorCode.AUTH_DEVICE_SESSION_EXPIRED, 401),
        );

        await expect(
          service.refreshSession({ refreshToken: 'device-session' }),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_DEVICE_SESSION_EXPIRED,
          status: 401,
        });
      });

      it('a user session never runs the device gate (adult regression)', async () => {
        mockBetterAuthService.findLinkedDeviceOfSession.mockResolvedValue(null);
        mockBetterAuthService.refreshSession.mockResolvedValue(mockBaResult);

        await service.refreshSession({ refreshToken: 'ba-session-token' });

        expect(mockDeviceGate.assertActive).not.toHaveBeenCalled();
        expect(mockSupervisedResolver.resolve).toHaveBeenCalledWith('child-1');
        expect(mockBetterAuthService.refreshSession).toHaveBeenCalledWith(
          'ba-session-token',
          { device: null },
        );
      });

      it('a failed device lookup is the invalid-token 401 and nothing is refreshed', async () => {
        mockBetterAuthService.findLinkedDeviceOfSession.mockRejectedValue(
          new Error('db down'),
        );

        await expect(
          service.refreshSession({ refreshToken: 'device-session' }),
        ).rejects.toMatchObject({ code: ErrorCode.AUTH_REFRESH_TOKEN_INVALID });
        expect(mockBetterAuthService.refreshSession).not.toHaveBeenCalled();
      });

      it('blacklists the old device JWT presented with the refresh (same subject)', async () => {
        mockBetterAuthService.refreshSession.mockResolvedValue({
          ...mockBaResult,
          user: { ...mockBaResult.user, id: 'child-1' },
        });
        const presented = new JwtService({ secret: TEST_ACCESS_SECRET }).sign(
          {
            sub: 'child-1',
            sid: 'sid-device',
            dev: 'device-1',
            ...deviceJwtClaims(),
          },
          { algorithm: 'HS256', expiresIn: '1h' },
        );

        await service.refreshSession(
          { refreshToken: 'device-session' },
          { accessToken: presented },
        );

        expect(mockTokenBlacklistService.blacklistToken).toHaveBeenCalledWith(
          presented,
          28800,
        );
      });
    });

    it('does not fail refresh when blacklist storage rejects', async () => {
      mockBetterAuthService.refreshSession.mockResolvedValue(mockBaResult);
      mockTokenBlacklistService.blacklistToken.mockRejectedValue(
        new Error('redis down'),
      );
      const presented = signAccessJwt();

      const result = await service.refreshSession(
        { refreshToken: 'ba-session-token' },
        { accessToken: presented },
      );

      expect(result.data.accessToken).toBe('new-sacdia-jwt');
    });
  });

  // ---------------------------------------------------------------------------
  // requestPasswordReset()
  // ---------------------------------------------------------------------------
  describe('requestPasswordReset', () => {
    it('should call BA resetPasswordForEmail with redirectTo when FRONTEND_URL is set', async () => {
      process.env.FRONTEND_URL = 'https://sacdia.app';
      mockBetterAuthService.resetPasswordForEmail.mockResolvedValue(undefined);

      const result = await service.requestPasswordReset({
        email: 'juan.garcia@example.com',
      });

      expect(mockBetterAuthService.resetPasswordForEmail).toHaveBeenCalledWith(
        'juan.garcia@example.com',
        'https://sacdia.app/reset-password',
      );
      expect(result).toEqual({
        success: true,
        message: 'Correo de recuperación enviado',
      });
    });

    it('should call BA resetPasswordForEmail without redirectTo when FRONTEND_URL is unset', async () => {
      delete process.env.FRONTEND_URL;
      mockBetterAuthService.resetPasswordForEmail.mockResolvedValue(undefined);

      await service.requestPasswordReset({ email: 'juan.garcia@example.com' });

      expect(mockBetterAuthService.resetPasswordForEmail).toHaveBeenCalledWith(
        'juan.garcia@example.com',
        undefined,
      );
    });

    it('answers the neutral response for a login handle and queues NO email (guardian resets handle passwords)', async () => {
      const log = jest
        .spyOn((service as any).logger, 'log')
        .mockImplementation();

      const result = await service.requestPasswordReset({
        email: 'ana-7kq4m9tx',
      });

      expect(result).toEqual({
        success: true,
        message: 'Correo de recuperación enviado',
      });
      expect(
        mockBetterAuthService.resetPasswordForEmail,
      ).not.toHaveBeenCalled();
      expect(mockPrismaService.users.findUnique).not.toHaveBeenCalled();
      // The response is byte-identical to the one for an email.
      mockBetterAuthService.resetPasswordForEmail.mockResolvedValue(undefined);
      expect(
        await service.requestPasswordReset({
          email: 'juan.garcia@example.com',
        }),
      ).toEqual(result);
      // The handle is never logged.
      expect(
        log.mock.calls.map((call) => String(call[0])).join('\n'),
      ).not.toContain('ana-7kq4m9tx');
    });

    it('should throw BadRequestException when BA resetPasswordForEmail throws', async () => {
      mockBetterAuthService.resetPasswordForEmail.mockRejectedValue(
        new Error('BA error'),
      );

      await expect(
        service.requestPasswordReset({ email: 'juan.garcia@example.com' }),
      ).rejects.toMatchObject({ code: ErrorCode.AUTH_PASSWORD_RESET_FAILED });
    });

    it('should propagate ServiceUnavailableException from BA as-is (503)', async () => {
      mockBetterAuthService.resetPasswordForEmail.mockRejectedValue(
        new ServiceUnavailableException(
          'Password reset is temporarily unavailable',
        ),
      );

      await expect(
        service.requestPasswordReset({ email: 'juan.garcia@example.com' }),
      ).rejects.toThrow(ServiceUnavailableException);
    });
  });

  // ---------------------------------------------------------------------------
  // confirmPasswordReset()
  // ---------------------------------------------------------------------------
  describe('confirmPasswordReset', () => {
    it('should consume the token, revoke sessions, and blacklist JWTs without issuing a session', async () => {
      mockBetterAuthService.resetPasswordWithToken.mockResolvedValue({
        userId: 'user-123',
      });
      mockPrismaService.session.deleteMany.mockResolvedValue({ count: 2 });
      mockTokenBlacklistService.blacklistAllUserTokens.mockResolvedValue(
        undefined,
      );

      const result = await service.confirmPasswordReset({
        token: 'reset-token',
        password: 'NewPassword123!',
      });

      expect(mockBetterAuthService.resetPasswordWithToken).toHaveBeenCalledWith(
        'reset-token',
        'NewPassword123!',
      );
      expect(mockPrismaService.session.deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-123' },
      });
      expect(
        mockTokenBlacklistService.blacklistAllUserTokens,
      ).toHaveBeenCalledWith('user-123', 28800);
      expect(result).toEqual({
        success: true,
        message: 'Contraseña actualizada. Inicie sesión de nuevo',
      });
    });

    it('tells the verified guardians when a (teen) password is reset by email, and never breaks the reset', async () => {
      mockBetterAuthService.resetPasswordWithToken.mockResolvedValue({
        userId: 'teen-1',
      });
      mockPrismaService.session.deleteMany.mockResolvedValue({ count: 1 });
      mockTokenBlacklistService.blacklistAllUserTokens.mockResolvedValue(
        undefined,
      );
      mockEvents.onPasswordReset.mockRejectedValue(new Error('push down'));

      await expect(
        service.confirmPasswordReset({
          token: 'reset-token',
          password: 'NewPassword123!',
        }),
      ).resolves.toMatchObject({ success: true });
      await flushEvents();

      expect(mockEvents.onPasswordReset).toHaveBeenCalledWith({
        dependentUserId: 'teen-1',
      });
    });

    it('should still succeed when the JWT blacklist write fails after the password changed', async () => {
      mockBetterAuthService.resetPasswordWithToken.mockResolvedValue({
        userId: 'user-123',
      });
      mockPrismaService.session.deleteMany.mockResolvedValue({ count: 2 });
      mockTokenBlacklistService.blacklistAllUserTokens.mockRejectedValue(
        new Error('Redis down'),
      );
      const errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      await expect(
        service.confirmPasswordReset({
          token: 'reset-token',
          password: 'NewPassword123!',
        }),
      ).resolves.toEqual({
        success: true,
        message: 'Contraseña actualizada. Inicie sesión de nuevo',
      });

      expect(mockPrismaService.session.deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-123' },
      });
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('auth_password_blacklist_failed'),
      );
      expect(errorSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('Password reset confirm error'),
        expect.anything(),
      );
      errorSpy.mockRestore();
    });

    it('should propagate invalid token errors without revoking sessions', async () => {
      mockBetterAuthService.resetPasswordWithToken.mockRejectedValue(
        new AppBadRequestException(ErrorCode.AUTH_PASSWORD_RESET_TOKEN_INVALID),
      );

      await expect(
        service.confirmPasswordReset({
          token: 'bad-token',
          password: 'NewPassword123!',
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.AUTH_PASSWORD_RESET_TOKEN_INVALID,
      });
      expect(mockPrismaService.session.deleteMany).not.toHaveBeenCalled();
      expect(
        mockTokenBlacklistService.blacklistAllUserTokens,
      ).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // acceptInvitation()
  // ---------------------------------------------------------------------------
  describe('acceptInvitation', () => {
    it('consumes the invitation, revokes sessions and JWTs, and issues no session (S3.1)', async () => {
      mockBetterAuthService.acceptInvitationWithToken.mockResolvedValue({
        userId: 'user-123',
      });
      mockPrismaService.session.deleteMany.mockResolvedValue({ count: 1 });
      mockTokenBlacklistService.blacklistAllUserTokens.mockResolvedValue(
        undefined,
      );

      const result = await service.acceptInvitation({
        token: 'invite-token',
        password: 'NewPassword123!',
      });

      expect(
        mockBetterAuthService.acceptInvitationWithToken,
      ).toHaveBeenCalledWith('invite-token', 'NewPassword123!');
      expect(
        mockBetterAuthService.resetPasswordWithToken,
      ).not.toHaveBeenCalled();
      expect(mockPrismaService.session.deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-123' },
      });
      expect(
        mockTokenBlacklistService.blacklistAllUserTokens,
      ).toHaveBeenCalledWith('user-123', 28800);
      expect(result).toEqual({
        success: true,
        message: 'Contraseña creada. Inicie sesión',
      });
    });

    it('propagates invalid and expired codes without revoking sessions', async () => {
      for (const code of [
        ErrorCode.AUTH_INVITATION_TOKEN_INVALID,
        ErrorCode.AUTH_INVITATION_TOKEN_EXPIRED,
      ]) {
        mockPrismaService.session.deleteMany.mockClear();
        mockBetterAuthService.acceptInvitationWithToken.mockRejectedValue(
          new AppBadRequestException(code),
        );

        await expect(
          service.acceptInvitation({
            token: 'bad-token',
            password: 'NewPassword123!',
          }),
        ).rejects.toMatchObject({ code });
        expect(mockPrismaService.session.deleteMany).not.toHaveBeenCalled();
      }
    });

    it('answers an unexpected failure with the invalid-token code, never an existence hint', async () => {
      mockBetterAuthService.acceptInvitationWithToken.mockRejectedValue(
        new Error('db down'),
      );
      const errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      await expect(
        service.acceptInvitation({
          token: 'invite-token',
          password: 'NewPassword123!',
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.AUTH_INVITATION_TOKEN_INVALID,
      });
      errorSpy.mockRestore();
    });

    it('still succeeds when the JWT blacklist write fails after the password changed', async () => {
      mockBetterAuthService.acceptInvitationWithToken.mockResolvedValue({
        userId: 'user-123',
      });
      mockPrismaService.session.deleteMany.mockResolvedValue({ count: 1 });
      mockTokenBlacklistService.blacklistAllUserTokens.mockRejectedValue(
        new Error('Redis down'),
      );
      const errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      await expect(
        service.acceptInvitation({
          token: 'invite-token',
          password: 'NewPassword123!',
        }),
      ).resolves.toMatchObject({ success: true });
      errorSpy.mockRestore();
    });
  });

  // ---------------------------------------------------------------------------
  // updatePassword()
  // ---------------------------------------------------------------------------
  describe('updatePassword', () => {
    it('should require the current password and revoke sessions/tokens after a successful update', async () => {
      mockBetterAuthService.updateOwnPassword.mockResolvedValue(undefined);
      mockPrismaService.session.deleteMany.mockResolvedValue({ count: 2 });
      mockTokenBlacklistService.blacklistAllUserTokens.mockResolvedValue(
        undefined,
      );

      await expect(
        service.updateOwnPassword(
          'user-123',
          'CurrentPassword123!',
          'NewPassword123!',
        ),
      ).resolves.toBeUndefined();

      expect(mockBetterAuthService.updateOwnPassword).toHaveBeenCalledWith(
        'user-123',
        'CurrentPassword123!',
        'NewPassword123!',
      );
      expect(mockPrismaService.session.deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-123' },
      });
      expect(
        mockTokenBlacklistService.blacklistAllUserTokens,
      ).toHaveBeenCalledWith('user-123', 28800);
    });

    describe('supervised teen (phase 3a)', () => {
      beforeEach(() => {
        mockBetterAuthService.updateOwnPassword.mockResolvedValue(undefined);
        mockPrismaService.session.deleteMany.mockResolvedValue({ count: 1 });
        mockTokenBlacklistService.blacklistAllUserTokens.mockResolvedValue(
          undefined,
        );
      });

      it('after the CORRECT current password the guardians are told and password_set_by becomes self', async () => {
        await service.updateOwnPassword(
          'teen-1',
          'Current123!',
          'NewPass123!',
          {
            supervised: true,
          },
        );
        await flushEvents();

        expect(mockEvents.onTeenPasswordChanged).toHaveBeenCalledWith({
          userId: 'teen-1',
        });
        expect(
          mockPrismaService.supervised_logins.updateMany,
        ).toHaveBeenCalledWith({
          where: { user_id: 'teen-1' },
          data: { password_set_by: 'self' },
        });
      });

      it('a WRONG current password sends no notice and changes nothing', async () => {
        mockBetterAuthService.updateOwnPassword.mockRejectedValue(
          new UnauthorizedException('Invalid password'),
        );

        await expect(
          service.updateOwnPassword('teen-1', 'wrong', 'NewPass123!', {
            supervised: true,
          }),
        ).rejects.toThrow(UnauthorizedException);
        await flushEvents();

        expect(mockEvents.onTeenPasswordChanged).not.toHaveBeenCalled();
        expect(
          mockPrismaService.supervised_logins.updateMany,
        ).not.toHaveBeenCalled();
      });

      it('an adult (or any non-supervised caller) triggers no notice', async () => {
        await service.updateOwnPassword('user-1', 'Current123!', 'NewPass123!');
        await flushEvents();
        expect(mockEvents.onTeenPasswordChanged).not.toHaveBeenCalled();
        expect(
          mockPrismaService.supervised_logins.updateMany,
        ).not.toHaveBeenCalled();
      });

      it('the update succeeds even when the notifier throws', async () => {
        mockEvents.onTeenPasswordChanged.mockRejectedValue(new Error('x'));
        await expect(
          service.updateOwnPassword('teen-1', 'Current123!', 'NewPass123!', {
            supervised: true,
          }),
        ).resolves.toBeUndefined();
        await flushEvents();
      });

      it('a failure recording password_set_by never fails the update', async () => {
        mockPrismaService.supervised_logins.updateMany.mockRejectedValue(
          new Error('db'),
        );
        await expect(
          service.updateOwnPassword('teen-1', 'Current123!', 'NewPass123!', {
            supervised: true,
          }),
        ).resolves.toBeUndefined();
      });
    });

    it('should still succeed when the JWT blacklist write fails after the password changed', async () => {
      mockBetterAuthService.updateOwnPassword.mockResolvedValue(undefined);
      mockPrismaService.session.deleteMany.mockResolvedValue({ count: 2 });
      mockTokenBlacklistService.blacklistAllUserTokens.mockRejectedValue(
        new Error('Redis down'),
      );
      const errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      await expect(
        service.updateOwnPassword(
          'user-123',
          'CurrentPassword123!',
          'NewPassword123!',
        ),
      ).resolves.toBeUndefined();

      expect(mockPrismaService.session.deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-123' },
      });
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('auth_password_blacklist_failed'),
      );
      errorSpy.mockRestore();
    });

    it('should not revoke sessions when current password validation fails', async () => {
      mockBetterAuthService.updateOwnPassword.mockRejectedValue(
        new UnauthorizedException('Invalid password'),
      );

      await expect(
        service.updateOwnPassword(
          'user-123',
          'WrongPassword123!',
          'NewPassword123!',
        ),
      ).rejects.toThrow(UnauthorizedException);

      expect(mockPrismaService.session.deleteMany).not.toHaveBeenCalled();
      expect(
        mockTokenBlacklistService.blacklistAllUserTokens,
      ).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // getProfile()
  // ---------------------------------------------------------------------------
  describe('getProfile', () => {
    it('should throw UnauthorizedException when user is not found', async () => {
      mockAuthorizationContextService.resolveUserAuthorization.mockRejectedValue(
        new UnauthorizedException('Usuario no encontrado'),
      );

      await expect(service.getProfile('missing-user')).rejects.toThrow(
        UnauthorizedException,
      );
    });

    describe('onboarding_mode (R1.4, S1.16)', () => {
      const base = (
        globalRoles: string[],
        clubAssignments: unknown[],
        postRegisterComplete: boolean,
      ) => ({
        profile: {
          user_id: 'u-1',
          email: 'u@example.com',
          name: 'U',
          user_image: null,
          local_field_id: null,
        },
        post_register_complete: postRegisterComplete,
        authorization: {
          grants: {
            global_roles: globalRoles.map((role_name) => ({
              role_name,
              permissions: [],
              scope: {},
            })),
            club_assignments: clubAssignments,
            direct_permissions: [],
          },
          active_assignment: { assignment_id: null },
          effective: { permissions: [], scope: { global: {}, club: null } },
        },
        legacy: {
          roles: globalRoles,
          permissions: [],
          club: null,
          club_context: {
            active_assignment_id: null,
            active: null,
            available: [],
          },
        },
      });

      it.each([
        ['club_exempt', ['pastor'], []],
        ['club_exempt', ['director-union'], []],
        ['panel_only', ['future-panel-role'], []],
        ['club', ['user'], []],
        ['club', ['pastor'], [{ assignment_id: 'a', status: 'pending' }]],
      ])(
        'publishes %s next to post_register_complete',
        async (mode, roles, clubs) => {
          mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
            base(roles as string[], clubs as unknown[], false),
          );

          const result = await service.getProfile('u-1');

          expect(result.data.onboarding_mode).toBe(mode);
          expect(result.data.post_register_complete).toBe(false);
        },
      );

      it('S1.16 follows the freshly resolved profile: no stale mode after complete flips or a club is gained', async () => {
        mockAuthorizationContextService.resolveUserAuthorization
          .mockResolvedValueOnce(base(['pastor'], [], false))
          .mockResolvedValueOnce(base(['pastor'], [], true))
          .mockResolvedValueOnce(
            base(['pastor'], [{ assignment_id: 'a', status: 'active' }], true),
          );

        const first = await service.getProfile('u-1');
        const second = await service.getProfile('u-1');
        const third = await service.getProfile('u-1');

        expect([
          first.data.onboarding_mode,
          first.data.post_register_complete,
        ]).toEqual(['club_exempt', false]);
        expect([
          second.data.onboarding_mode,
          second.data.post_register_complete,
        ]).toEqual(['club_exempt', true]);
        expect(third.data.onboarding_mode).toBe('club');
      });

      it('uses the fully resolved profile, not the club-stripped one', async () => {
        // A teen without a verified guardian is stripped of club data; the mode
        // must still see the real assignment (club), not look club-less.
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          base(['pastor'], [{ assignment_id: 'a', status: 'active' }], false),
        );

        const result = await service.getProfile('u-1', {
          kind: 'age_unknown_user',
        } as never);

        expect(result.data.onboarding_mode).toBe('club');
      });
    });

    describe('authorization summary (phase 7)', () => {
      const directorLfProfile = () => ({
        profile: {
          user_id: 'lf-1',
          email: 'lf@example.com',
          name: 'Luis',
          paternal_last_name: 'Perez',
          maternal_last_name: null,
          user_image: null,
          local_field_id: 3,
        },
        post_register_complete: true,
        authorization: {
          grants: {
            global_roles: [
              {
                role_name: 'director-lf',
                permissions: ['club_roles:assign'],
                scope: {
                  union: { id: 2, name: 'Union' },
                  local_field: { id: 3, name: 'Campo' },
                },
              },
            ],
            club_assignments: [],
            direct_permissions: [],
          },
          active_assignment: { assignment_id: null },
          effective: {
            permissions: ['club_roles:assign'],
            scope: {
              global: {
                union: { id: 2, name: 'Union' },
                local_field: { id: 3, name: 'Campo' },
              },
              club: null,
            },
          },
        },
        legacy: {
          roles: ['director-lf'],
          permissions: ['club_roles:assign'],
          club: null,
          club_context: {
            active_assignment_id: null,
            active: null,
            available: [],
          },
        },
      });

      const clubGrant = {
        assignment_id: 'assign-1',
        role_name: 'director',
        permissions: ['club_members:read'],
        operational: true,
        ecclesiastical_year_id: 7,
        club: { club_id: 10, club_name: 'Club Aguila' },
        section: { club_section_id: 20, club_type_id: 2 },
        scope: {},
        status: 'active',
      };

      const clubDirectorProfile = () => ({
        ...directorLfProfile(),
        profile: {
          ...directorLfProfile().profile,
          user_id: 'teen-1',
          local_field_id: null,
        },
        authorization: {
          grants: {
            global_roles: [{ role_name: 'user', permissions: [], scope: {} }],
            club_assignments: [clubGrant],
            direct_permissions: [],
          },
          active_assignment: { assignment_id: 'assign-1' },
          effective: {
            permissions: ['club_members:read'],
            scope: {
              global: {},
              club: {
                assignment_id: 'assign-1',
                role_name: 'director',
                club: clubGrant.club,
                section: clubGrant.section,
              },
            },
          },
        },
        legacy: {
          roles: ['user'],
          permissions: [],
          club: { club_id: 10, club_name: 'Club Aguila', club_type: null },
          club_context: {
            active_assignment_id: 'assign-1',
            active: null,
            available: [],
          },
        },
      });

      it('publishes capabilities, territory and assignable_global_roles next to the snapshot', async () => {
        const resolved = directorLfProfile();
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          resolved,
        );

        const result = await service.getProfile('lf-1');
        const authorization = result.data.authorization as Record<
          string,
          unknown
        >;

        expect(authorization.grants).toEqual(resolved.authorization.grants);
        expect(authorization.active_assignment).toEqual({
          assignment_id: null,
        });
        expect(authorization.effective).toEqual(
          resolved.authorization.effective,
        );
        expect(authorization.territory).toEqual({
          level: 'local_field',
          name: 'Campo',
          division_id: null,
          union_id: 2,
          local_field_id: 3,
        });
        expect(authorization.assignable_global_roles).toEqual([
          'coordinator',
          'general-coordinator',
          'pastor',
          'user',
          'zone-coordinator',
        ]);
        // R4.3: the roles of that list that need a Field, same name form.
        expect(authorization.local_field_required_roles).toEqual(['pastor']);
        const capabilities = authorization.capabilities as string[];
        expect(capabilities).toEqual([...capabilities].sort());
        expect(capabilities).toEqual(
          expect.arrayContaining([
            'admin_panel.access',
            'club_roles.assign_section',
            'coordination.manage',
            'reports.view_local_field',
            'users.create_in_scope',
          ]),
        );
        expect(capabilities).not.toContain('club.staff_mode');
        expect(capabilities).not.toContain('rbac.manage');
      });

      it('computes the summary per request and never writes it into the cached profile', async () => {
        const resolved = directorLfProfile();
        const snapshot = JSON.stringify(resolved);
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          resolved,
        );

        await service.getProfile('lf-1');

        expect(JSON.stringify(resolved)).toBe(snapshot);
        expect(resolved.authorization).not.toHaveProperty('capabilities');
        expect(
          mockAuthorizationContextService.resolveUserAuthorization,
        ).toHaveBeenCalledTimes(1);
      });

      it('exposes the club capabilities of an active club director', async () => {
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          clubDirectorProfile(),
        );

        const result = await service.getProfile('teen-1');
        const authorization = result.data.authorization as Record<
          string,
          unknown
        >;

        expect(authorization.capabilities).toEqual([
          'camporee_orders.issue',
          'camporee_supplies.plan',
          'club.active_director',
          'club.administrative_staff',
          'club.operational_staff',
          'club.staff_mode',
          'club_members.annual_continuations',
          'club_roles.assign_section',
          'club_sections.create_active',
          'club_sections.manage',
          'clubs.manage_active',
          'investiture.board',
          'scoring_categories.manage',
          'units.manage',
        ]);
        expect(authorization.territory).toEqual({
          level: 'open',
          name: null,
          division_id: null,
          union_id: null,
          local_field_id: null,
        });
        expect(authorization.assignable_global_roles).toEqual([]);
        expect(authorization.local_field_required_roles).toEqual([]);
      });

      it('computes the summary after the club context is stripped for a pending teen', async () => {
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          clubDirectorProfile(),
        );

        const result = await service.getProfile('teen-1', {
          kind: 'supervised_user',
          supervision: 'pending_guardian',
          scopes: ['self:read'],
        } as any);
        const authorization = result.data.authorization as Record<
          string,
          unknown
        >;

        expect(authorization.capabilities).toEqual([]);
        expect(authorization.territory).toEqual({
          level: 'open',
          name: null,
          division_id: null,
          union_id: null,
          local_field_id: null,
        });
        expect(authorization.assignable_global_roles).toEqual([]);
        expect(
          (authorization.effective as { scope: { club: unknown } }).scope.club,
        ).toBeNull();
        expect(result.data.club).toBeNull();
      });
    });

    describe('acting_for and family', () => {
      const resolvedProfile = (userId: string) => ({
        profile: {
          user_id: userId,
          email: null,
          name: 'Ana',
          paternal_last_name: 'Perez',
          maternal_last_name: null,
          user_image: null,
        },
        post_register_complete: false,
        authorization: {
          grants: { global_roles: [], club_assignments: [] },
          active_assignment: { assignment_id: null },
          effective: { permissions: [], scope: { global: {}, club: null } },
        },
        legacy: {
          roles: ['user'],
          permissions: [],
          club: null,
          club_context: {
            active_assignment_id: null,
            active: null,
            available: [],
          },
        },
      });

      it('exposes acting_for and hides family while a guardian acts for a dependent', async () => {
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          resolvedProfile('dependent-1'),
        );

        const result = await service.getProfile('dependent-1', {
          acting_for: true,
          actor_sub: 'guardian-1',
          guardianship_id: 'gs-1',
          consent_status: 'pending',
          scopes: ['self:read', 'profile:write'],
        });

        expect(result.data.acting_for).toEqual({
          actor_user_id: 'guardian-1',
          dependent_user_id: 'dependent-1',
          guardianship_id: 'gs-1',
          consent_status: 'pending',
          scopes: ['self:read', 'profile:write'],
        });
        expect(result.data.family).toBeNull();
        expect(mockPrismaService.guardianships.count).not.toHaveBeenCalled();
      });

      it('reports email_verified from the DB, and null for a profile without email', async () => {
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValueOnce(
          {
            ...resolvedProfile('user-1'),
            profile: {
              ...resolvedProfile('user-1').profile,
              email: 'ana@example.com',
            },
          },
        );
        mockPrismaService.users.findUnique.mockResolvedValueOnce({
          email_verified: false,
        });

        const unverified = await service.getProfile('user-1');
        expect(unverified.data.email_verified).toBe(false);
        expect(mockPrismaService.users.findUnique).toHaveBeenCalledWith({
          where: { user_id: 'user-1' },
          select: { email_verified: true },
        });

        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValueOnce(
          resolvedProfile('dependent-1'),
        );
        mockPrismaService.users.findUnique.mockResolvedValueOnce({
          email_verified: false,
        });
        const noEmail = await service.getProfile('dependent-1');
        expect(noEmail.data.email_verified).toBeNull();
      });

      it('returns acting_for null and the family summary for a regular user', async () => {
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          resolvedProfile('guardian-1'),
        );
        mockPrismaService.guardianships.count.mockResolvedValueOnce(2);

        const result = await service.getProfile('guardian-1', {
          acting_for: false,
          actor_sub: 'guardian-1',
          scopes: null,
        });

        expect(result.data.acting_for).toBeNull();
        expect(result.data.family).toEqual({
          is_guardian: true,
          dependents_count: 2,
        });
        expect(mockPrismaService.guardianships.count).toHaveBeenCalledWith({
          where: expect.objectContaining({
            guardian_user_id: 'guardian-1',
            is_custodian: false,
            is_test_data: false,
          }),
        });
      });

      it('flag on: the family summary drops dependents already of age (pre-cron window)', async () => {
        mockFamilyFlags.isEnabled.mockReturnValue(true);
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          resolvedProfile('guardian-1'),
        );
        const daysAgo = (years: number, extraDays = 0) => {
          const d = new Date();
          d.setFullYear(d.getFullYear() - years);
          d.setDate(d.getDate() - extraDays);
          return d;
        };
        mockPrismaService.guardianships.findMany.mockResolvedValueOnce([
          { dependent: { birthday: daysAgo(10), country_id: 9 } },
          { dependent: { birthday: daysAgo(18, 1), country_id: 9 } },
          { dependent: { birthday: null, country_id: 9 } },
        ]);

        const result = await service.getProfile('guardian-1', {
          acting_for: false,
          actor_sub: 'guardian-1',
          scopes: null,
        });

        expect(result.data.family).toEqual({
          is_guardian: true,
          dependents_count: 2,
        });
        expect(mockPrismaService.guardianships.count).not.toHaveBeenCalled();
      });

      it('flag on: a guardian whose only dependent is of age is not a guardian', async () => {
        mockFamilyFlags.isEnabled.mockReturnValue(true);
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          resolvedProfile('guardian-1'),
        );
        const adult = new Date();
        adult.setFullYear(adult.getFullYear() - 25);
        mockPrismaService.guardianships.findMany.mockResolvedValueOnce([
          { dependent: { birthday: adult, country_id: 9 } },
        ]);

        const result = await service.getProfile('guardian-1');

        expect(result.data.family).toEqual({
          is_guardian: false,
          dependents_count: 0,
        });
      });

      it('reports is_guardian false when the user has no dependents', async () => {
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          resolvedProfile('user-1'),
        );

        const result = await service.getProfile('user-1');

        expect(result.data.family).toEqual({
          is_guardian: false,
          dependents_count: 0,
        });
      });
    });

    describe('a linked device (3b)', () => {
      const resolvedChild = {
        profile: {
          user_id: 'child-1',
          email: null,
          name: 'Ana',
          paternal_last_name: 'Perez',
          maternal_last_name: null,
          birthday: new Date('2017-03-01T00:00:00.000Z'),
          country_id: 1,
          user_image: null,
        },
        post_register_complete: true,
        authorization: {
          grants: { global_roles: [], club_assignments: [] },
          active_assignment: { assignment_id: null },
          effective: { permissions: [], scope: { global: {}, club: null } },
        },
        legacy: {
          roles: ['user'],
          permissions: [],
          club: null,
          club_context: {
            active_assignment_id: null,
            active: null,
            available: [],
          },
        },
      };

      beforeEach(() => {
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          resolvedChild,
        );
        mockPrismaService.linked_devices = {
          findUnique: jest.fn().mockResolvedValue({
            label: 'Tablet de Ana',
            paired_at: new Date('2026-10-20T12:00:00.000Z'),
          }),
        };
      });

      const devicePrincipal = {
        acting_for: false,
        actor_sub: 'child-1',
        scopes: ['self:read'],
        kind: 'linked_device' as const,
        linked_device_id: 'device-1',
      };

      it('reports principal.device {id, label, paired_at}, mode device, family null and anonymous analytics', async () => {
        const result = await service.getProfile('child-1', devicePrincipal);

        expect(result.data.principal).toEqual({
          kind: 'linked_device',
          scopes: ['self:read'],
          supervision: null,
          device: {
            linked_device_id: 'device-1',
            label: 'Tablet de Ana',
            paired_at: '2026-10-20T12:00:00.000Z',
          },
        });
        expect(result.data.mode).toBe('device');
        expect(result.data.family).toBeNull();
        expect(result.data.acting_for).toBeNull();
        expect(result.data.analytics_anonymous).toBe(true);
        expect(result.data.legal).toEqual(LEGAL_STATUS);
        expect(mockPrismaService.guardianships.count).not.toHaveBeenCalled();
        expect(mockSupervisionState.describe).not.toHaveBeenCalled();
      });

      it('analytics stay anonymous even if the birthday/country policy could not prove a minor', async () => {
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          {
            ...resolvedChild,
            profile: { ...resolvedChild.profile, birthday: null },
          },
        );

        const result = await service.getProfile('child-1', devicePrincipal);

        expect(result.data.analytics_anonymous).toBe(true);
      });

      it('an adult principal carries NO device key (the adult payload is unchanged)', async () => {
        const result = await service.getProfile('child-1', {
          acting_for: false,
          actor_sub: 'child-1',
          scopes: null,
          kind: 'user',
        });

        expect(result.data.principal).toEqual({
          kind: 'user',
          scopes: null,
          supervision: null,
        });
        expect('device' in result.data.principal).toBe(false);
      });

      describe('pending_club_membership', () => {
        const pendingRow = {
          club_section_id: 166,
          created_at: new Date('2026-10-28T15:04:00.000Z'),
          club_sections: {
            clubs: { name: 'Club Panteras' },
            club_types: { name: 'Aventureros' },
          },
        };
        const activeClub = {
          ...resolvedChild,
          legacy: {
            ...resolvedChild.legacy,
            club: {
              club_id: 7,
              club_name: 'Club Panteras',
              club_type: 'Aventureros',
            },
          },
        };

        beforeEach(() => {
          mockPrismaService.club_role_assignments.findFirst.mockReset();
        });

        it('fills a minimal block from the device own pending request', async () => {
          mockPrismaService.club_role_assignments.findFirst.mockResolvedValueOnce(
            pendingRow,
          );

          const result = await service.getProfile('child-1', devicePrincipal);

          expect(result.data.pending_club_membership).toEqual({
            club_name: 'Club Panteras',
            club_type_name: 'Aventureros',
            club_section_id: 166,
            requested_at: '2026-10-28T15:04:00.000Z',
          });
          expect(result.data.club).toBeNull();
          expect(
            mockPrismaService.club_role_assignments.findFirst,
          ).toHaveBeenCalledWith({
            where: {
              user_id: 'child-1',
              status: 'pending',
              active: true,
              club_section_id: { not: null },
            },
            orderBy: { created_at: 'desc' },
            select: expect.any(Object),
          });
        });

        it('exposes no reviewer, consent, contact or assignment identifiers', async () => {
          mockPrismaService.club_role_assignments.findFirst.mockResolvedValueOnce(
            {
              ...pendingRow,
              assignment_id: 'a-1',
              user_id: 'child-1',
              rejection_reason: 'x',
              reviewed_by: 'director-1',
            },
          );

          const result = await service.getProfile('child-1', devicePrincipal);

          expect(
            Object.keys(result.data.pending_club_membership!).sort(),
          ).toEqual([
            'club_name',
            'club_section_id',
            'club_type_name',
            'requested_at',
          ]);
        });

        it('is null when the device has no pending request', async () => {
          mockPrismaService.club_role_assignments.findFirst.mockResolvedValueOnce(
            null,
          );

          const result = await service.getProfile('child-1', devicePrincipal);

          expect(result.data.pending_club_membership).toBeNull();
        });

        it('is null, and not even queried, when the device already has an active club', async () => {
          mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
            activeClub,
          );

          const result = await service.getProfile('child-1', devicePrincipal);

          expect(result.data.club).toEqual(activeClub.legacy.club);
          expect(result.data.pending_club_membership).toBeNull();
          expect(
            mockPrismaService.club_role_assignments.findFirst,
          ).not.toHaveBeenCalled();
        });

        it('is also filled for an active supervised teen', async () => {
          mockPrismaService.club_role_assignments.findFirst.mockResolvedValueOnce(
            pendingRow,
          );

          const result = await service.getProfile('child-1', {
            acting_for: false,
            actor_sub: 'child-1',
            scopes: ['self:read'],
            kind: 'supervised_user',
            supervision: 'active',
          });

          expect(result.data.pending_club_membership).toEqual({
            club_name: 'Club Panteras',
            club_type_name: 'Aventureros',
            club_section_id: 166,
            requested_at: '2026-10-28T15:04:00.000Z',
          });
        });

        it.each([
          ['an adult user', { kind: 'user' as const, scopes: null }],
          ['no principal', undefined],
          [
            'a teen pending a guardian',
            {
              kind: 'supervised_user' as const,
              supervision: 'pending_guardian' as const,
              scopes: ['self:read'],
            },
          ],
          [
            'an unknown-age account',
            { kind: 'age_unknown_user' as const, scopes: ['self:read'] },
          ],
          [
            'a guardian acting for a dependent',
            {
              kind: 'guardian_acting' as const,
              acting_for: true,
              actor_sub: 'guardian-1',
              scopes: ['self:read'],
            },
          ],
        ])('stays null and unqueried for %s', async (_label, principal) => {
          mockPrismaService.club_role_assignments.findFirst.mockResolvedValue(
            pendingRow,
          );

          const result = await service.getProfile(
            'child-1',
            principal as Parameters<AuthService['getProfile']>[1],
          );

          expect(result.data.pending_club_membership).toBeNull();
          // The pending-request read never runs (the latest-outcome read of
          // R5-04 may, and is covered below).
          const pendingReads =
            mockPrismaService.club_role_assignments.findFirst.mock.calls.filter(
              ([args]: [{ where: { status?: string } }]) =>
                args.where.status === 'pending',
            );
          expect(pendingReads).toHaveLength(0);
        });
      });

      describe('last_club_membership_outcome (R5-04)', () => {
        const userPrincipal = { kind: 'user' as const, scopes: null };
        const outcomeRow = (status: string, reason: string | null) => ({
          status,
          rejection_reason: reason,
          created_at: new Date('2026-11-20T10:00:00.000Z'),
          modified_at: new Date('2026-12-04T17:00:00.000Z'),
          club_sections: {
            clubs: { name: 'Club Orión' },
            club_types: { name: 'Guías Mayores' },
          },
        });

        beforeEach(() => {
          mockPrismaService.club_role_assignments.findFirst.mockReset();
        });

        it('reports a rejection with its reason', async () => {
          mockPrismaService.club_role_assignments.findFirst.mockResolvedValue(
            outcomeRow('rejected', '  Club equivocado  '),
          );

          const result = await service.getProfile('child-1', userPrincipal);

          expect(result.data.last_club_membership_outcome).toEqual({
            status: 'rejected',
            club_name: 'Club Orión',
            club_type_name: 'Guías Mayores',
            reason: 'Club equivocado',
            decided_at: '2026-12-04T17:00:00.000Z',
          });
        });

        it('reports an expiry without a reason', async () => {
          mockPrismaService.club_role_assignments.findFirst.mockResolvedValue(
            outcomeRow('expired', 'ignored'),
          );

          const result = await service.getProfile('child-1', userPrincipal);

          expect(result.data.last_club_membership_outcome).toMatchObject({
            status: 'expired',
            reason: null,
          });
        });

        it.each(['pending', 'active', 'cancelled'])(
          'is null when the latest request is %s',
          async (status) => {
            mockPrismaService.club_role_assignments.findFirst.mockResolvedValue(
              outcomeRow(status, null),
            );

            const result = await service.getProfile('child-1', userPrincipal);

            expect(result.data.last_club_membership_outcome).toBeNull();
          },
        );

        it('is null and unqueried for a linked device', async () => {
          mockPrismaService.club_role_assignments.findFirst.mockResolvedValue(
            null,
          );

          const result = await service.getProfile('child-1', devicePrincipal);

          expect(result.data.last_club_membership_outcome).toBeNull();
          const outcomeReads =
            mockPrismaService.club_role_assignments.findFirst.mock.calls.filter(
              ([args]: [{ where: { status?: string } }]) =>
                args.where.status === undefined,
            );
          expect(outcomeReads).toHaveLength(0);
        });
      });
    });

    describe('supervised principal, mode and analytics (phase 3a)', () => {
      const resolvedWith = (
        birthday: Date | null,
        email: string | null = 'teen@example.com',
      ) => ({
        profile: {
          user_id: 'teen-1',
          email,
          name: 'Ana',
          paternal_last_name: 'Perez',
          maternal_last_name: null,
          birthday,
          country_id: 1,
          user_image: null,
        },
        post_register_complete: false,
        authorization: {
          grants: { global_roles: [], club_assignments: [] },
          active_assignment: { assignment_id: null },
          effective: { permissions: [], scope: { global: {}, club: null } },
        },
        legacy: {
          roles: ['user'],
          permissions: [],
          club: null,
          club_context: {
            active_assignment_id: null,
            active: null,
            available: [],
          },
        },
      });
      const yearsAgo = (years: number): Date => {
        const d = new Date();
        d.setUTCFullYear(d.getUTCFullYear() - years);
        d.setUTCDate(d.getUTCDate() - 5);
        return d;
      };

      it('adult: kind user, mode adult, no supervision, family summary kept, identify allowed', async () => {
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          resolvedWith(yearsAgo(30)),
        );

        const result = await service.getProfile('teen-1', {
          acting_for: false,
          actor_sub: 'teen-1',
          scopes: null,
          kind: 'user',
        });

        expect(result.data.principal).toEqual({
          kind: 'user',
          scopes: null,
          supervision: null,
        });
        expect(result.data.mode).toBe('adult');
        expect(result.data.analytics_anonymous).toBe(false);
        expect(result.data.family_features).toEqual(FAMILY_FEATURES);
        expect(result.data.family).not.toBeNull();
        expect(mockSupervisionState.describe).not.toHaveBeenCalled();
      });

      it('unknown age (social sign-up before step 2): kind age_unknown_user, mode profile_incomplete, family hidden, anonymous', async () => {
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          resolvedWith(null),
        );

        const result = await service.getProfile('teen-1', {
          acting_for: false,
          actor_sub: 'teen-1',
          scopes: ['self:read', 'account:manage'],
          kind: 'age_unknown_user',
        });

        expect(result.data.principal).toEqual({
          kind: 'age_unknown_user',
          scopes: ['self:read', 'account:manage'],
          supervision: null,
        });
        expect(result.data.mode).toBe('profile_incomplete');
        expect(result.data.family).toBeNull();
        expect(result.data.analytics_anonymous).toBe(true);
        expect(mockSupervisionState.describe).not.toHaveBeenCalled();
        expect(mockPrismaService.guardianships.count).not.toHaveBeenCalled();
      });

      it('released adult (Phase 4): kind released_user, mode released, release block, family hidden, anonymous-safe, legal counts only release rows', async () => {
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          resolvedWith(yearsAgo(19)),
        );
        const released = new Date('2026-10-01T00:00:00.000Z');
        const deadline = new Date('2026-10-31T00:00:00.000Z');
        mockPrismaService.users.findUnique.mockResolvedValue({
          email: null,
          email_verified: false,
          supervised_login: { method: 'handle' },
          dependent_profile: {
            released_at: released,
            release_deadline_at: deadline,
            release_accepted_at: null,
            frozen_at: null,
            purge_after: null,
          },
        });

        const result = await service.getProfile('rel-1', {
          acting_for: false,
          actor_sub: 'rel-1',
          scopes: ['self:read', 'release:read'],
          kind: 'released_user',
        });

        expect(result.data.principal).toEqual({
          kind: 'released_user',
          scopes: ['self:read', 'release:read'],
          supervision: null,
          release: {
            status: 'pending',
            released_at: released.toISOString(),
            deadline_at: deadline.toISOString(),
            frozen_at: null,
            purge_after: null,
            needs_acceptance: true,
            needs_email: true,
            login_method: 'handle',
          },
        });
        expect(result.data.mode).toBe('released');
        // FP4-21: an adult by age, but anonymous for analytics until completed.
        expect(result.data.analytics_anonymous).toBe(true);
        expect(result.data.family).toBeNull();
        expect(mockLegalService.getStatus).toHaveBeenCalledWith(
          'rel-1',
          undefined,
          { releaseOnly: true },
        );
        expect(mockSupervisionState.describe).not.toHaveBeenCalled();
      });

      it('frozen released adult: status frozen and never a purge date (R6)', async () => {
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          resolvedWith(yearsAgo(19)),
        );
        const frozenAt = new Date('2026-11-01T00:00:00.000Z');
        mockPrismaService.users.findUnique.mockResolvedValue({
          email: 'a@b.c',
          email_verified: false,
          supervised_login: null,
          dependent_profile: {
            released_at: new Date('2026-10-01T00:00:00.000Z'),
            release_deadline_at: new Date('2026-10-31T00:00:00.000Z'),
            release_accepted_at: null,
            frozen_at: frozenAt,
            purge_after: null,
          },
        });

        const result = await service.getProfile('rel-1', {
          acting_for: false,
          actor_sub: 'rel-1',
          scopes: ['self:read'],
          kind: 'released_user',
        });

        expect(result.data.principal).toMatchObject({
          release: {
            status: 'frozen',
            frozen_at: frozenAt.toISOString(),
            purge_after: null,
            needs_acceptance: true,
            needs_email: false,
            login_method: null,
          },
        });
      });

      it('a non-released principal carries no release block', async () => {
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          resolvedWith(yearsAgo(30)),
        );
        const result = await service.getProfile('u-1', {
          acting_for: false,
          actor_sub: 'u-1',
          scopes: null,
          kind: 'user',
        });
        expect(result.data.principal).not.toHaveProperty('release');
      });

      it('no principal at all behaves as an adult user', async () => {
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          resolvedWith(yearsAgo(30)),
        );

        const result = await service.getProfile('teen-1');

        expect(result.data.principal).toEqual({
          kind: 'user',
          scopes: null,
          supervision: null,
        });
        expect(result.data.mode).toBe('adult');
      });

      it('pending teen: mode teen_pending, supervision view with days_left, family null, anonymous analytics', async () => {
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          resolvedWith(yearsAgo(15)),
        );
        const view = {
          status: 'pending_guardian',
          pending_since: '2026-10-01T00:00:00.000Z',
          guardians: [],
          summary_visible_to_guardians: true,
          days_left: 70,
        };
        mockSupervisionState.describe.mockResolvedValue(view);

        const result = await service.getProfile('teen-1', {
          acting_for: false,
          actor_sub: 'teen-1',
          scopes: ['self:read'],
          kind: 'supervised_user',
          supervision: 'pending_guardian',
        });

        expect(mockSupervisionState.describe).toHaveBeenCalledWith(
          'teen-1',
          'pending_guardian',
        );
        expect(result.data.principal).toEqual({
          kind: 'supervised_user',
          scopes: ['self:read'],
          supervision: view,
        });
        expect(result.data.mode).toBe('teen_pending');
        expect(result.data.family).toBeNull();
        expect(result.data.analytics_anonymous).toBe(true);
        expect(mockPrismaService.guardianships.count).not.toHaveBeenCalled();
      });

      it('active teen: mode teen_supervised and the guardians carry names only (no contact data)', async () => {
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          resolvedWith(yearsAgo(16)),
        );
        const view = {
          status: 'active',
          pending_since: null,
          guardians: [
            { display_name: 'Maria Perez', relationship_type_name: 'Madre' },
          ],
          summary_visible_to_guardians: true,
          days_left: null,
        };
        mockSupervisionState.describe.mockResolvedValue(view);

        const result = await service.getProfile('teen-1', {
          acting_for: false,
          actor_sub: 'teen-1',
          scopes: ['self:read'],
          kind: 'supervised_user',
          supervision: 'active',
        });

        expect(result.data.mode).toBe('teen_supervised');
        expect(result.data.principal.supervision).toEqual(view);
        const serialized = JSON.stringify(result.data.principal);
        for (const forbidden of ['email', 'phone', 'handle', 'login_handle']) {
          expect(serialized).not.toContain(forbidden);
        }
      });

      it('a NULL birthday is anonymous (unknown age fails closed)', async () => {
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          resolvedWith(null),
        );

        const result = await service.getProfile('teen-1');

        expect(result.data.analytics_anonymous).toBe(true);
      });

      it('a birthday that comes back from the cache as an ISO string never 500s (teen stays anonymous)', async () => {
        const teen = yearsAgo(15).toISOString();
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          resolvedWith(teen as unknown as Date),
        );

        const result = await service.getProfile('teen-1');

        expect(result.data.analytics_anonymous).toBe(true);
      });

      it('an adult birthday as an ISO string is still identifiable', async () => {
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          resolvedWith(yearsAgo(30).toISOString() as unknown as Date),
        );

        const result = await service.getProfile('teen-1');

        expect(result.data.analytics_anonymous).toBe(false);
      });

      it('an unreadable birthday fails closed (anonymous), never a 500', async () => {
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          resolvedWith('garbage' as unknown as Date),
        );

        const result = await service.getProfile('teen-1');

        expect(result.data.analytics_anonymous).toBe(true);
      });

      it('analytics follow the country policy (majority 16 makes a 17-year-old identifiable)', async () => {
        mockCountryAgePolicy.getPolicy.mockResolvedValue({
          minSelfLoginAge: 13,
          ageOfMajority: 16,
          timeZone: 'America/Mexico_City',
        });
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          resolvedWith(yearsAgo(17)),
        );

        const result = await service.getProfile('teen-1');

        expect(result.data.analytics_anonymous).toBe(false);
        expect(mockCountryAgePolicy.getPolicy).toHaveBeenCalledWith(1);
      });

      it('a guardian acting keeps the acting contract and mode adult', async () => {
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          resolvedWith(yearsAgo(9), null),
        );

        const result = await service.getProfile('teen-1', {
          acting_for: true,
          actor_sub: 'guardian-1',
          guardianship_id: 'gs-1',
          consent_status: 'verified',
          scopes: ['self:read'],
          kind: 'guardian_acting',
        });

        expect(result.data.mode).toBe('adult');
        expect(result.data.principal).toEqual({
          kind: 'guardian_acting',
          scopes: ['self:read'],
          supervision: null,
        });
        expect(result.data.acting_for).not.toBeNull();
        expect(result.data.family).toBeNull();
      });
    });

    describe('club data for a principal without club-data rights (option A)', () => {
      const clubGrant = {
        assignment_id: 'assign-1',
        role_name: 'member',
        permissions: ['club_members:read'],
        operational: true,
        ecclesiastical_year_id: 7,
        club: { club_id: 10, club_name: 'Club Aguila' },
        section: { club_section_id: 20, club_type_id: 2 },
        scope: {},
        status: 'active',
      };
      // A user with an ACTIVE club assignment from before the deploy.
      const withActiveAssignment = () => ({
        profile: {
          user_id: 'teen-1',
          email: 'teen@example.com',
          name: 'Ana',
          paternal_last_name: 'Perez',
          maternal_last_name: null,
          birthday: new Date('2011-01-01'),
          country_id: 1,
          user_image: null,
        },
        post_register_complete: true,
        authorization: {
          grants: {
            global_roles: [],
            club_assignments: [clubGrant],
            direct_permissions: [],
          },
          active_assignment: { assignment_id: 'assign-1' },
          effective: {
            permissions: ['club_members:read'],
            scope: {
              global: {},
              club: {
                assignment_id: 'assign-1',
                role_name: 'member',
                club: clubGrant.club,
                section: clubGrant.section,
              },
            },
          },
        },
        legacy: {
          roles: ['user'],
          permissions: [],
          club: { club_id: 10, club_name: 'Club Aguila', club_type: 'JA' },
          club_context: {
            active_assignment_id: 'assign-1',
            active: { assignment_id: 'assign-1', club_name: 'Club Aguila' },
            available: [
              { assignment_id: 'assign-1', club_name: 'Club Aguila' },
            ],
          },
        },
      });
      const emptyContext = {
        active_assignment_id: null,
        active: null,
        available: [],
      };

      beforeEach(() => {
        mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
          withActiveAssignment(),
        );
        mockSupervisionState.describe.mockResolvedValue({
          status: 'pending_guardian',
          pending_since: null,
          guardians: [],
          summary_visible_to_guardians: true,
          days_left: 70,
        });
      });

      const expectNoClubData = (data: Record<string, any>) => {
        expect(data.club).toBeNull();
        expect(data.club_context).toEqual(emptyContext);
        expect(data.authorization.grants.club_assignments).toEqual([]);
        expect(data.authorization.active_assignment).toEqual({
          assignment_id: null,
        });
        expect(data.authorization.effective.scope.club).toBeNull();
        expect(data.authorization.effective.permissions).toEqual([]);
        expect(JSON.stringify(data)).not.toContain('Club Aguila');
      };

      it('pending teen with an active pre-deploy assignment: no club in /auth/me, structure intact', async () => {
        const result = await service.getProfile('teen-1', {
          acting_for: false,
          actor_sub: 'teen-1',
          scopes: ['self:read'],
          kind: 'supervised_user',
          supervision: 'pending_guardian',
        });

        expectNoClubData(result.data);
        // The app parser keeps working: same keys, empty lists, not a missing block.
        expect(result.data.authorization.grants.global_roles).toEqual([]);
        expect(result.data.mode).toBe('teen_pending');
        expect(result.data.user_id).toBe('teen-1');
      });

      it('unknown age with an active assignment: no club in /auth/me', async () => {
        const result = await service.getProfile('teen-1', {
          acting_for: false,
          actor_sub: 'teen-1',
          scopes: ['self:read'],
          kind: 'age_unknown_user',
        });

        expectNoClubData(result.data);
        expect(result.data.mode).toBe('profile_incomplete');
      });

      it('a supervised principal with no supervision status fails closed', async () => {
        const result = await service.getProfile('teen-1', {
          acting_for: false,
          actor_sub: 'teen-1',
          scopes: ['self:read'],
          kind: 'supervised_user',
        });

        expectNoClubData(result.data);
      });

      it('an ACTIVE teen keeps the club context', async () => {
        const result = await service.getProfile('teen-1', {
          acting_for: false,
          actor_sub: 'teen-1',
          scopes: ['self:read'],
          kind: 'supervised_user',
          supervision: 'active',
        });

        expect(result.data.club?.club_name).toBe('Club Aguila');
        expect(result.data.authorization.grants.club_assignments).toHaveLength(
          1,
        );
        expect(result.data.authorization.active_assignment).toEqual({
          assignment_id: 'assign-1',
        });
      });

      it('an adult and a guardian acting keep the club context', async () => {
        const adult = await service.getProfile('teen-1');
        expect(adult.data.club?.club_name).toBe('Club Aguila');

        const acting = await service.getProfile('teen-1', {
          acting_for: true,
          actor_sub: 'guardian-1',
          guardianship_id: 'gs-1',
          consent_status: 'verified',
          scopes: ['self:read'],
          kind: 'guardian_acting',
        });
        expect(acting.data.club?.club_name).toBe('Club Aguila');
      });
    });

    it('should return email null (no 500) for a profile without email', async () => {
      mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
        {
          profile: {
            user_id: 'dependent-1',
            email: null,
            name: 'Ana',
            paternal_last_name: 'Perez',
            maternal_last_name: null,
            user_image: null,
          },
          post_register_complete: false,
          authorization: {
            grants: { global_roles: [], club_assignments: [] },
            active_assignment: { assignment_id: null },
            effective: { permissions: [], scope: { global: {}, club: null } },
          },
          legacy: {
            roles: ['user'],
            permissions: [],
            club: null,
            club_context: {
              active_assignment_id: null,
              active: null,
              available: [],
            },
          },
        },
      );

      const result = await service.getProfile('dependent-1');

      expect(result.status).toBe('success');
      expect(result.data.email).toBeNull();
      expect(result.data.name).toBe('Ana');
    });

    it('should return profile with canonical authorization and legacy fields', async () => {
      mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
        {
          profile: {
            user_id: 'user-123',
            email: 'juan.garcia@example.com',
            name: 'Juan',
            paternal_last_name: 'Garcia',
            maternal_last_name: 'Lopez',
            gender: 'M',
            birthday: new Date('2000-01-01'),
            baptism: true,
            baptism_date: new Date('2015-01-01'),
            user_image: 'https://avatar.test/user-123.png',
            country_id: 1,
            union_id: 2,
            local_field_id: 3,
            created_at: new Date('2026-02-10'),
          },
          post_register_complete: true,
          authorization: {
            grants: {
              global_roles: [
                {
                  role_name: 'user',
                  permissions: ['read', 'write'],
                  scope: {
                    country: { id: 1, name: 'México' },
                    union: { id: 2, name: 'UMS' },
                    local_field: { id: 3, name: 'Campo Sur' },
                  },
                },
              ],
              club_assignments: [],
            },
            active_assignment: { assignment_id: null },
            effective: {
              permissions: ['read', 'write'],
              scope: {
                global: {
                  country: { id: 1, name: 'México' },
                  union: { id: 2, name: 'UMS' },
                  local_field: { id: 3, name: 'Campo Sur' },
                },
                club: null,
              },
            },
          },
          legacy: {
            roles: ['user', 'leader'],
            permissions: ['read', 'write'],
            club: null,
            club_context: {
              active_assignment_id: null,
              active: null,
              available: [],
            },
          },
        },
      );

      const result = await service.getProfile('user-123');

      expect(result.status).toBe('success');
      expect(result.data.roles).toEqual(['user', 'leader']);
      expect(result.data.permissions).toEqual(['read', 'write']);
      expect(result.data.authorization).toEqual({
        grants: {
          global_roles: [
            {
              role_name: 'user',
              permissions: ['read', 'write'],
              scope: {
                country: { id: 1, name: 'México' },
                union: { id: 2, name: 'UMS' },
                local_field: { id: 3, name: 'Campo Sur' },
              },
            },
          ],
          club_assignments: [],
        },
        active_assignment: { assignment_id: null },
        effective: {
          permissions: ['read', 'write'],
          scope: {
            global: {
              country: { id: 1, name: 'México' },
              union: { id: 2, name: 'UMS' },
              local_field: { id: 3, name: 'Campo Sur' },
            },
            club: null,
          },
        },
        // Phase 7 per-request summary (see 'authorization summary').
        capabilities: [],
        territory: {
          level: 'open',
          name: null,
          division_id: null,
          union_id: null,
          local_field_id: null,
        },
        assignable_global_roles: [],
        local_field_required_roles: [],
      });
      expect(result.data.post_register_complete).toBe(true);
      expect(mockLegalService.getStatus).toHaveBeenCalledWith('user-123');
      expect(result.data.legal).toEqual(LEGAL_STATUS);
    });

    it('should expose a pending legal status for users who have not accepted', async () => {
      const pending = { ...LEGAL_STATUS, requires_acceptance: true };
      mockLegalService.getStatus.mockResolvedValue(pending);
      mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
        {
          profile: { user_id: 'user-123', user_image: null },
          post_register_complete: true,
          authorization: {},
          legacy: {
            roles: ['user'],
            permissions: [],
            club: null,
            club_context: { active_assignment_id: null, active: null },
          },
        },
      );

      const result = await service.getProfile('user-123');

      expect(result.data.legal.requires_acceptance).toBe(true);
    });

    it('should prioritize active context from authorization resolver', async () => {
      mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
        {
          profile: {
            user_id: 'user-123',
            email: 'juan.garcia@example.com',
            name: 'Juan',
            paternal_last_name: 'Garcia',
            maternal_last_name: 'Lopez',
            gender: 'M',
            birthday: new Date('2000-01-01'),
            baptism: true,
            baptism_date: new Date('2015-01-01'),
            user_image: 'https://avatar.test/user-123.png',
            country_id: 1,
            union_id: 2,
            local_field_id: 3,
            created_at: new Date('2026-02-10'),
          },
          post_register_complete: true,
          authorization: {
            grants: {
              global_roles: [
                {
                  role_name: 'user',
                  permissions: ['read'],
                  scope: {},
                },
              ],
              club_assignments: [
                {
                  assignment_id: 'assignment-1',
                  role_name: 'member',
                  permissions: ['clubs:read'],
                  club: { club_id: 1, club_name: 'Club A' },
                  instance: {
                    type: 'adventurers',
                    instance_id: 11,
                    instance_name: 'Aventureros',
                  },
                  scope: {},
                  status: 'active',
                  start_date: new Date('2026-01-01'),
                  end_date: null,
                },
                {
                  assignment_id: 'assignment-2',
                  role_name: 'member',
                  permissions: ['clubs:read'],
                  club: { club_id: 2, club_name: 'Club B' },
                  instance: {
                    type: 'pathfinders',
                    instance_id: 22,
                    instance_name: 'Conquistadores',
                  },
                  scope: {},
                  status: 'active',
                  start_date: new Date('2026-01-01'),
                  end_date: null,
                },
              ],
            },
            active_assignment: {
              assignment_id: 'assignment-2',
            },
            effective: {
              permissions: ['clubs:read', 'read'],
              scope: {
                global: {},
                club: {
                  assignment_id: 'assignment-2',
                  role_name: 'member',
                  club: { club_id: 2, club_name: 'Club B' },
                  instance: {
                    type: 'pathfinders',
                    instance_id: 22,
                    instance_name: 'Conquistadores',
                  },
                },
              },
            },
          },
          legacy: {
            roles: ['user'],
            permissions: ['read'],
            club: {
              club_id: 2,
              club_name: 'Club B',
              club_type: 'Conquistadores',
            },
            club_context: {
              active_assignment_id: 'assignment-2',
              active: {
                assignment_id: 'assignment-2',
                role_name: 'member',
                instance_type: 'pathfinders',
                instance_id: 22,
                club_id: 2,
                club_name: 'Club B',
                club_type: 'Conquistadores',
              },
              available: [
                {
                  assignment_id: 'assignment-1',
                  role_name: 'member',
                  instance_type: 'adventurers',
                  instance_id: 11,
                  club_id: 1,
                  club_name: 'Club A',
                  club_type: 'Aventureros',
                },
                {
                  assignment_id: 'assignment-2',
                  role_name: 'member',
                  instance_type: 'pathfinders',
                  instance_id: 22,
                  club_id: 2,
                  club_name: 'Club B',
                  club_type: 'Conquistadores',
                },
              ],
            },
          },
        },
      );

      const result = await service.getProfile('user-123');

      expect(result.data.club).toEqual({
        club_id: 2,
        club_name: 'Club B',
        club_type: 'Conquistadores',
      });
      expect(result.data.club_context.active!.assignment_id).toBe(
        'assignment-2',
      );
    });
  });

  // ---------------------------------------------------------------------------
  // setActiveClubContext()
  // ---------------------------------------------------------------------------
  describe('setActiveClubContext', () => {
    it('should throw BadRequestException when assignment is not active for user', async () => {
      mockPrismaService.club_role_assignments.findFirst.mockResolvedValue(null);

      await expect(
        service.setActiveClubContext('user-123', {
          assignment_id: 'missing-assignment',
        }),
      ).rejects.toMatchObject({ code: ErrorCode.AUTH_ASSIGNMENT_NOT_FOUND });
    });

    it('should persist active assignment and return normalized context', async () => {
      mockPrismaService.club_role_assignments.findFirst.mockResolvedValue({
        assignment_id: 'assignment-1',
        ecclesiastical_year_id: CURRENT_YEAR_ID,
        active: true,
        status: 'active',
        start_date: new Date('2026-01-01'),
        end_date: null,
        expires_at: null,
        roles: { role_name: 'member' },
        club_sections: {
          club_section_id: 22,
          club_types: { name: 'Conquistadores' },
          clubs: { club_id: 2, name: 'Club B' },
        },
      });
      mockPrismaService.users_pr.upsert.mockResolvedValue({
        user_id: 'user-123',
        active_club_assignment_id: 'assignment-1',
      });
      mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
        {
          profile: {
            user_id: 'user-123',
            email: 'juan.garcia@example.com',
            name: 'Juan',
            paternal_last_name: 'Garcia',
            maternal_last_name: 'Lopez',
            gender: 'M',
            birthday: new Date('2000-01-01'),
            baptism: true,
            baptism_date: new Date('2015-01-01'),
            user_image: 'https://avatar.test/user-123.png',
            country_id: 1,
            union_id: 2,
            local_field_id: 3,
            created_at: new Date('2026-02-10'),
          },
          post_register_complete: true,
          authorization: {
            grants: {
              global_roles: [],
              club_assignments: [
                {
                  assignment_id: 'assignment-1',
                  role_name: 'member',
                  permissions: ['clubs:read'],
                  club: { club_id: 2, club_name: 'Club B' },
                  instance: {
                    type: 'pathfinders',
                    instance_id: 22,
                    instance_name: 'Conquistadores',
                  },
                  scope: {},
                  status: 'active',
                  start_date: new Date('2026-01-01'),
                  end_date: null,
                },
              ],
            },
            active_assignment: { assignment_id: 'assignment-1' },
            effective: {
              permissions: ['clubs:read'],
              scope: {
                global: {},
                club: {
                  assignment_id: 'assignment-1',
                  role_name: 'member',
                  club: { club_id: 2, club_name: 'Club B' },
                  instance: {
                    type: 'pathfinders',
                    instance_id: 22,
                    instance_name: 'Conquistadores',
                  },
                },
              },
            },
          },
          legacy: {
            roles: [],
            permissions: [],
            club: {
              club_id: 2,
              club_name: 'Club B',
              club_type: 'Conquistadores',
            },
            club_context: {
              active_assignment_id: 'assignment-1',
              active: {
                assignment_id: 'assignment-1',
                role_name: 'member',
                instance_type: 'pathfinders',
                instance_id: 22,
                club_id: 2,
                club_name: 'Club B',
                club_type: 'Conquistadores',
              },
              available: [
                {
                  assignment_id: 'assignment-1',
                  role_name: 'member',
                  instance_type: 'pathfinders',
                  instance_id: 22,
                  club_id: 2,
                  club_name: 'Club B',
                  club_type: 'Conquistadores',
                },
              ],
            },
          },
        },
      );

      const result = await service.setActiveClubContext('user-123', {
        assignment_id: 'assignment-1',
      });

      expect(mockPrismaService.users_pr.upsert).toHaveBeenCalledWith({
        where: { user_id: 'user-123' },
        update: { active_club_assignment_id: 'assignment-1' },
        create: {
          user_id: 'user-123',
          active_club_assignment_id: 'assignment-1',
        },
      });
      expect(result).toEqual({
        status: 'success',
        data: {
          active_assignment_id: 'assignment-1',
          club: {
            club_id: 2,
            club_name: 'Club B',
            club_type: 'Conquistadores',
          },
          authorization: {
            grants: {
              global_roles: [],
              club_assignments: [
                {
                  assignment_id: 'assignment-1',
                  role_name: 'member',
                  permissions: ['clubs:read'],
                  club: { club_id: 2, club_name: 'Club B' },
                  instance: {
                    type: 'pathfinders',
                    instance_id: 22,
                    instance_name: 'Conquistadores',
                  },
                  scope: {},
                  status: 'active',
                  start_date: new Date('2026-01-01'),
                  end_date: null,
                },
              ],
            },
            active_assignment: { assignment_id: 'assignment-1' },
            effective: {
              permissions: ['clubs:read'],
              scope: {
                global: {},
                club: {
                  assignment_id: 'assignment-1',
                  role_name: 'member',
                  club: { club_id: 2, club_name: 'Club B' },
                  instance: {
                    type: 'pathfinders',
                    instance_id: 22,
                    instance_name: 'Conquistadores',
                  },
                },
              },
            },
          },
          active: {
            assignment_id: 'assignment-1',
            role_name: 'member',
            instance_type: 'pathfinders',
            instance_id: 22,
            club_id: 2,
            club_name: 'Club B',
            club_type: 'Conquistadores',
          },
        },
      });
    });

    it('throws AUTH_ASSIGNMENT_YEAR_MISMATCH when assignment has status=designated', async () => {
      mockPrismaService.club_role_assignments.findFirst.mockResolvedValue({
        assignment_id: 'designated-assignment',
        ecclesiastical_year_id: CURRENT_YEAR_ID,
        status: 'designated',
        roles: { role_name: 'director' },
        club_sections: {
          club_section_id: 10,
          club_types: { name: 'Conquistadores' },
          clubs: { club_id: 1, name: 'Club A' },
        },
      });

      await expect(
        service.setActiveClubContext('user-123', {
          assignment_id: 'designated-assignment',
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.AUTH_ASSIGNMENT_YEAR_MISMATCH,
      });
    });

    it('throws AUTH_ASSIGNMENT_YEAR_MISMATCH when assignment is from a past year', async () => {
      mockPrismaService.club_role_assignments.findFirst.mockResolvedValue({
        assignment_id: 'past-assignment',
        ecclesiastical_year_id: CURRENT_YEAR_ID - 1,
        active: true,
        status: 'active',
        start_date: new Date('2026-01-01'),
        end_date: null,
        expires_at: null,
        roles: { role_name: 'director' },
        club_sections: {
          club_section_id: 10,
          club_types: { name: 'Aventureros' },
          clubs: { club_id: 1, name: 'Club A' },
        },
      });

      await expect(
        service.setActiveClubContext('user-123', {
          assignment_id: 'past-assignment',
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.AUTH_ASSIGNMENT_YEAR_MISMATCH,
      });
    });

    it('throws AUTH_ASSIGNMENT_YEAR_MISMATCH for inactive not-enrolled assignment', async () => {
      mockPrismaService.club_role_assignments.findFirst.mockResolvedValue({
        assignment_id: 'inactive-assignment',
        ecclesiastical_year_id: CURRENT_YEAR_ID,
        status: 'inactive',
        roles: { role_name: 'member' },
        club_sections: {
          club_section_id: 10,
          club_types: { name: 'Guías Mayores' },
          clubs: { club_id: 1, name: 'Club A' },
        },
      });

      await expect(
        service.setActiveClubContext('user-123', {
          assignment_id: 'inactive-assignment',
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.AUTH_ASSIGNMENT_YEAR_MISMATCH,
      });
    });

    it('throws AUTH_ASSIGNMENT_YEAR_MISMATCH when the assignment end_date was yesterday', async () => {
      mockPrismaService.club_role_assignments.findFirst.mockResolvedValue({
        assignment_id: 'expired-assignment',
        ecclesiastical_year_id: CURRENT_YEAR_ID,
        active: true,
        status: 'active',
        // Test clock: 2026-06-01T12:00Z => business date 2026-06-01.
        start_date: new Date('2026-01-01'),
        end_date: new Date('2026-05-31'),
        expires_at: null,
        roles: { role_name: 'director' },
        club_sections: {
          club_section_id: 10,
          club_types: { name: 'Conquistadores' },
          clubs: {
            club_id: 1,
            name: 'Club A',
            local_fields: {
              local_field_id: 3,
              timezone: 'America/Mexico_City',
            },
          },
        },
      });

      await expect(
        service.setActiveClubContext('user-123', {
          assignment_id: 'expired-assignment',
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.AUTH_ASSIGNMENT_YEAR_MISMATCH,
      });
      expect(mockPrismaService.users_pr.upsert).not.toHaveBeenCalled();
    });

    it('throws AUTH_ASSIGNMENT_YEAR_MISMATCH for ended assignment', async () => {
      mockPrismaService.club_role_assignments.findFirst.mockResolvedValue({
        assignment_id: 'ended-assignment',
        ecclesiastical_year_id: CURRENT_YEAR_ID - 1,
        status: 'ended',
        roles: { role_name: 'director' },
        club_sections: {
          club_section_id: 10,
          club_types: { name: 'Conquistadores' },
          clubs: { club_id: 1, name: 'Club A' },
        },
      });

      await expect(
        service.setActiveClubContext('user-123', {
          assignment_id: 'ended-assignment',
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.AUTH_ASSIGNMENT_YEAR_MISMATCH,
      });
    });

    it('A06: throws CLUB_CYCLE_NOT_READY when the club cut has not completed', async () => {
      mockPrismaService.club_role_assignments.findFirst.mockResolvedValue({
        assignment_id: 'assignment-1',
        ecclesiastical_year_id: CURRENT_YEAR_ID,
        active: true,
        status: 'active',
        start_date: new Date('2026-01-01'),
        end_date: null,
        expires_at: null,
        roles: { role_name: 'director' },
        club_sections: {
          club_section_id: 10,
          club_types: { name: 'Conquistadores' },
          clubs: { club_id: 1, name: 'Club A' },
        },
      });
      mockClubCycleReadiness.assertReady.mockRejectedValue(
        Object.assign(new Error('not ready'), {
          code: ErrorCode.CLUB_CYCLE_NOT_READY,
        }),
      );

      await expect(
        service.setActiveClubContext('user-123', {
          assignment_id: 'assignment-1',
        }),
      ).rejects.toMatchObject({ code: ErrorCode.CLUB_CYCLE_NOT_READY });
      expect(mockPrismaService.users_pr.upsert).not.toHaveBeenCalled();
    });

    it('R09: does not blacklist JWT when switching club context', async () => {
      mockPrismaService.club_role_assignments.findFirst.mockResolvedValue({
        assignment_id: 'assignment-1',
        ecclesiastical_year_id: CURRENT_YEAR_ID,
        active: true,
        status: 'active',
        start_date: new Date('2026-01-01'),
        end_date: null,
        expires_at: null,
        roles: { role_name: 'member' },
        club_sections: {
          club_section_id: 22,
          club_types: { name: 'Conquistadores' },
          clubs: { club_id: 2, name: 'Club B' },
        },
      });
      mockPrismaService.users_pr.upsert.mockResolvedValue({
        user_id: 'user-123',
        active_club_assignment_id: 'assignment-1',
      });
      mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
        {
          profile: { user_id: 'user-123' },
          post_register_complete: true,
          authorization: {
            grants: {
              global_roles: [],
              club_assignments: [],
              direct_permissions: [],
            },
            active_assignment: { assignment_id: 'assignment-1' },
            effective: { permissions: [], scope: { global: {}, club: null } },
          },
          legacy: {
            roles: [],
            permissions: [],
            club: {
              club_id: 2,
              club_name: 'Club B',
              club_type: 'Conquistadores',
            },
            club_context: {
              active_assignment_id: 'assignment-1',
              active: { assignment_id: 'assignment-1' },
              available: [],
            },
          },
        },
      );

      await service.setActiveClubContext('user-123', {
        assignment_id: 'assignment-1',
      });

      expect(mockTokenBlacklistService.blacklist).not.toHaveBeenCalled();
      expect(mockTokenBlacklistService.blacklistToken).not.toHaveBeenCalled();
      expect(
        mockTokenBlacklistService.blacklistAllUserTokens,
      ).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // getCompletionStatus()
  // ---------------------------------------------------------------------------
  describe('getCompletionStatus', () => {
    it('should throw BadRequestException when the user does not exist', async () => {
      mockPrismaService.users_pr.findUnique.mockResolvedValue(null);
      mockPrismaService.users.findUnique.mockResolvedValue(null);

      await expect(
        service.getCompletionStatus('user-123'),
      ).rejects.toMatchObject({
        code: ErrorCode.AUTH_POST_REGISTRATION_NOT_STARTED,
      });
      expect(mockPrismaService.users_pr.createMany).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException when the user is deactivated', async () => {
      mockPrismaService.users_pr.findUnique.mockResolvedValue(null);
      mockPrismaService.users.findUnique.mockResolvedValue({ active: false });

      await expect(
        service.getCompletionStatus('user-123'),
      ).rejects.toMatchObject({
        code: ErrorCode.AUTH_POST_REGISTRATION_NOT_STARTED,
      });
      expect(mockPrismaService.users_pr.createMany).not.toHaveBeenCalled();
    });

    it('should lazily create the row and report nothing completed for a user without one', async () => {
      mockPrismaService.users_pr.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValue({
          complete: false,
          profile_picture_complete: false,
          personal_info_complete: false,
          club_selection_complete: false,
          date_completed: null,
        });
      mockPrismaService.users.findUnique.mockResolvedValue({ active: true });
      mockPrismaService.users_pr.createMany.mockResolvedValue({ count: 1 });

      const result = await service.getCompletionStatus('user-123');

      expect(mockPrismaService.users_pr.createMany).toHaveBeenCalledWith({
        data: [
          {
            user_id: 'user-123',
            complete: false,
            profile_picture_complete: false,
            personal_info_complete: false,
            club_selection_complete: false,
          },
        ],
        skipDuplicates: true,
      });
      expect(result).toEqual({
        status: 'success',
        data: {
          complete: false,
          steps: {
            profilePicture: false,
            personalInfo: false,
            clubSelection: false,
          },
          nextStep: 'profilePicture',
          dateCompleted: null,
        },
      });
    });

    it('should not touch the row of a user that already has one', async () => {
      mockPrismaService.users_pr.findUnique.mockResolvedValue({
        complete: true,
        profile_picture_complete: true,
        personal_info_complete: true,
        club_selection_complete: true,
        date_completed: new Date('2026-02-10'),
      });

      await service.getCompletionStatus('user-123');

      expect(mockPrismaService.users_pr.createMany).not.toHaveBeenCalled();
    });

    it('should set nextStep to profilePicture when first step is pending', async () => {
      mockPrismaService.users_pr.findUnique.mockResolvedValue({
        complete: false,
        profile_picture_complete: false,
        personal_info_complete: false,
        club_selection_complete: false,
        date_completed: null,
      });

      const result = await service.getCompletionStatus('user-123');

      expect(result.data.nextStep).toBe('profilePicture');
    });

    it('should set nextStep to personalInfo when second step is pending', async () => {
      mockPrismaService.users_pr.findUnique.mockResolvedValue({
        complete: false,
        profile_picture_complete: true,
        personal_info_complete: false,
        club_selection_complete: false,
        date_completed: null,
      });

      const result = await service.getCompletionStatus('user-123');

      expect(result.data.nextStep).toBe('personalInfo');
    });

    it('should set nextStep to clubSelection when third step is pending', async () => {
      mockPrismaService.users_pr.findUnique.mockResolvedValue({
        complete: false,
        profile_picture_complete: true,
        personal_info_complete: true,
        club_selection_complete: false,
        date_completed: null,
      });

      const result = await service.getCompletionStatus('user-123');

      expect(result.data.nextStep).toBe('clubSelection');
    });

    it('should return nextStep as null when all steps are complete', async () => {
      const completionDate = new Date('2026-02-10');
      mockPrismaService.users_pr.findUnique.mockResolvedValue({
        complete: true,
        profile_picture_complete: true,
        personal_info_complete: true,
        club_selection_complete: true,
        date_completed: completionDate,
      });

      const result = await service.getCompletionStatus('user-123');

      expect(result).toEqual({
        status: 'success',
        data: {
          complete: true,
          steps: {
            profilePicture: true,
            personalInfo: true,
            clubSelection: true,
          },
          nextStep: null,
          dateCompleted: completionDate,
        },
      });
    });
  });

  // ---------------------------------------------------------------------------
  // sendVerificationEmail()
  // ---------------------------------------------------------------------------
  describe('sendVerificationEmail', () => {
    const originalAdminPanelUrl = process.env.ADMIN_PANEL_URL;

    beforeEach(() => {
      process.env.ADMIN_PANEL_URL = 'https://admin.sacdia.test/';
    });

    afterEach(() => {
      if (originalAdminPanelUrl === undefined) {
        delete process.env.ADMIN_PANEL_URL;
      } else {
        process.env.ADMIN_PANEL_URL = originalAdminPanelUrl;
      }
    });

    it('should email an https link to the admin verify-email page', async () => {
      mockPrismaService.users.findUnique.mockResolvedValue({
        email: 'juan.garcia@example.com',
        email_verified: false,
      });
      mockPrismaService.verification.create.mockResolvedValue({});

      await service.sendVerificationEmail('user-123');

      const token: string =
        mockPrismaService.verification.create.mock.calls[0][0].data.value;
      expect(mockEmailService.sendEmailVerification).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'juan.garcia@example.com',
          verificationUrl: `https://admin.sacdia.test/verify-email?token=${encodeURIComponent(token)}`,
        }),
      );
    });

    it('should fail with 503 and create no token when ADMIN_PANEL_URL is missing', async () => {
      delete process.env.ADMIN_PANEL_URL;
      mockPrismaService.users.findUnique.mockResolvedValue({
        email: 'juan.garcia@example.com',
        email_verified: false,
      });

      await expect(
        service.sendVerificationEmail('user-123'),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(mockPrismaService.verification.create).not.toHaveBeenCalled();
      expect(mockEmailService.sendEmailVerification).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException when user is not found', async () => {
      mockPrismaService.users.findUnique.mockResolvedValue(null);

      await expect(
        service.sendVerificationEmail('missing-user'),
      ).rejects.toMatchObject({ code: ErrorCode.AUTH_USER_NOT_FOUND });
    });

    it('should return alreadyVerified=true when email is already verified', async () => {
      mockPrismaService.users.findUnique.mockResolvedValue({
        email: 'juan.garcia@example.com',
        email_verified: true,
      });

      const result = await service.sendVerificationEmail('user-123');

      expect(result).toEqual({
        success: true,
        message: 'El email ya está verificado',
        alreadyVerified: true,
      });
      expect(mockPrismaService.verification.create).not.toHaveBeenCalled();
    });

    it('should skip silently (no token, no email enqueued) when the account has no email', async () => {
      mockPrismaService.users.findUnique.mockResolvedValue({
        email: null,
        email_verified: false,
      });

      const result = await service.sendVerificationEmail('dependent-1');

      expect(result).toEqual({
        success: true,
        message: 'La cuenta no tiene correo electrónico',
        skipped: true,
      });
      expect(mockPrismaService.verification.create).not.toHaveBeenCalled();
    });

    it('should create a verification token and return success when email is unverified', async () => {
      mockPrismaService.users.findUnique.mockResolvedValue({
        email: 'juan.garcia@example.com',
        email_verified: false,
      });
      mockPrismaService.verification.create.mockResolvedValue({});

      const result = await service.sendVerificationEmail('user-123');

      expect(mockPrismaService.verification.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            identifier: 'juan.garcia@example.com',
          }),
        }),
      );
      expect(result).toEqual({
        success: true,
        message: 'Email de verificación enviado',
      });
    });

    it('should set token expiry to approximately 24h from now', async () => {
      const before = Date.now();
      mockPrismaService.users.findUnique.mockResolvedValue({
        email: 'juan.garcia@example.com',
        email_verified: false,
      });
      mockPrismaService.verification.create.mockResolvedValue({});

      await service.sendVerificationEmail('user-123');

      const createCall = mockPrismaService.verification.create.mock.calls[0][0];
      const expiresAt: Date = createCall.data.expiresAt;
      const expectedExpiry = before + 24 * 60 * 60 * 1000;

      // Allow 5 second tolerance
      expect(expiresAt.getTime()).toBeGreaterThanOrEqual(expectedExpiry - 5000);
      expect(expiresAt.getTime()).toBeLessThanOrEqual(expectedExpiry + 5000);
    });
  });

  // ---------------------------------------------------------------------------
  // confirmEmailVerification()
  // ---------------------------------------------------------------------------
  describe('confirmEmailVerification', () => {
    const validToken = 'valid-base64url-token';
    const futureDate = new Date(Date.now() + 60 * 60 * 1000); // 1h from now

    it('should reject namespaced tokens without consuming them', async () => {
      mockPrismaService.verification.findFirst.mockResolvedValue({
        id: 'verification-reset-1',
        identifier: 'password-reset:juan.garcia@example.com',
        value: validToken,
        expiresAt: futureDate,
      });

      await expect(
        service.confirmEmailVerification({ token: validToken }),
      ).rejects.toMatchObject({
        code: ErrorCode.AUTH_EMAIL_VERIFICATION_TOKEN_INVALID,
      });
      expect(mockPrismaService.users.update).not.toHaveBeenCalled();
      expect(mockPrismaService.verification.delete).not.toHaveBeenCalled();
    });

    it('should reject an invitation token without consuming it (S3.13)', async () => {
      mockPrismaService.verification.findFirst.mockResolvedValue({
        id: 'verification-invite-1',
        identifier: 'admin-invitation:user-123',
        value: validToken,
        expiresAt: futureDate,
      });

      await expect(
        service.confirmEmailVerification({ token: validToken }),
      ).rejects.toMatchObject({
        code: ErrorCode.AUTH_EMAIL_VERIFICATION_TOKEN_INVALID,
      });
      expect(mockPrismaService.users.update).not.toHaveBeenCalled();
      expect(mockPrismaService.verification.delete).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException when token does not exist', async () => {
      mockPrismaService.verification.findFirst.mockResolvedValue(null);

      await expect(
        service.confirmEmailVerification({ token: 'nonexistent-token' }),
      ).rejects.toMatchObject({
        code: ErrorCode.AUTH_EMAIL_VERIFICATION_TOKEN_INVALID,
      });
    });

    it('should throw BadRequestException and delete token when token is expired', async () => {
      const expiredDate = new Date(Date.now() - 1000); // 1 second in the past
      mockPrismaService.verification.findFirst.mockResolvedValue({
        id: 'verification-id-1',
        identifier: 'juan.garcia@example.com',
        value: validToken,
        expiresAt: expiredDate,
      });
      mockPrismaService.verification.delete.mockResolvedValue({});

      await expect(
        service.confirmEmailVerification({ token: validToken }),
      ).rejects.toMatchObject({
        code: ErrorCode.AUTH_EMAIL_VERIFICATION_TOKEN_EXPIRED,
      });

      expect(mockPrismaService.verification.delete).toHaveBeenCalledWith({
        where: { id: 'verification-id-1' },
      });
    });

    it('should verify email and delete token when token is valid', async () => {
      mockPrismaService.verification.findFirst.mockResolvedValue({
        id: 'verification-id-1',
        identifier: 'juan.garcia@example.com',
        value: validToken,
        expiresAt: futureDate,
      });
      // $transaction with array of promises
      mockPrismaService.$transaction.mockImplementation(
        async (ops: Promise<unknown>[]) => Promise.all(ops),
      );
      mockPrismaService.users.update.mockResolvedValue({});
      mockPrismaService.verification.delete.mockResolvedValue({});

      const result = await service.confirmEmailVerification({
        token: validToken,
      });

      expect(result).toEqual({
        success: true,
        message: 'Email verificado exitosamente',
      });
    });

    it('should update email_verified to true for the correct user email', async () => {
      mockPrismaService.verification.findFirst.mockResolvedValue({
        id: 'verification-id-1',
        identifier: 'juan.garcia@example.com',
        value: validToken,
        expiresAt: futureDate,
      });
      mockPrismaService.$transaction.mockImplementation(
        async (ops: Promise<unknown>[]) => Promise.all(ops),
      );
      mockPrismaService.users.update.mockResolvedValue({});
      mockPrismaService.verification.delete.mockResolvedValue({});

      await service.confirmEmailVerification({ token: validToken });

      expect(mockPrismaService.users.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { email: 'juan.garcia@example.com' },
          data: { email_verified: true },
        }),
      );
    });
  });
});
