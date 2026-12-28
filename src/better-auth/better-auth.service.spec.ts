import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { ErrorCode } from '../common/errors/error-codes';
import { JwtService } from '@nestjs/jwt';
import { BetterAuthService, DUMMY_BCRYPT_HASH } from './better-auth.service';

const mockSupervisedResolver = {
  resolve: jest.fn(),
};

const mockFamilyFlags = {
  isEnabled: jest.fn(),
};

const mockEmailService = {
  sendDataExportReady: jest.fn().mockResolvedValue(undefined),
  sendEmailVerification: jest.fn().mockResolvedValue(undefined),
  sendPasswordReset: jest.fn().mockResolvedValue(undefined),
  sendInvitation: jest.fn().mockResolvedValue(undefined),
  sendAccountDeletionConfirmed: jest.fn().mockResolvedValue(undefined),
  enqueue: jest.fn().mockResolvedValue(undefined),
};

/**
 * BetterAuthService unit tests — Option C custom HS256 JWT.
 *
 * BetterAuthService now bypasses BA's adapter for user CRUD and writes directly
 * to Prisma. PrismaService and the BA instance are both mocked. We test the
 * orchestration logic, error mapping, and JWT structure without hitting a real
 * database or BA server.
 */
describe('BetterAuthService', () => {
  // -- Prisma method mocks ---------------------------------------------------
  const mockUsersFindUnique = jest.fn();
  const mockUsersCreate = jest.fn();
  const mockUsersUpdate = jest.fn();
  const mockSupervisedLoginsFindFirst = jest.fn();
  const mockAccountFindFirst = jest.fn();
  const mockAccountCreate = jest.fn();
  const mockAccountUpdate = jest.fn();
  const mockSessionCreate = jest.fn();
  const mockSessionFindFirst = jest.fn();
  const mockSessionDeleteMany = jest.fn();
  const mockSessionUpdate = jest.fn();
  const mockVerificationCreate = jest.fn();
  const mockVerificationFindFirst = jest.fn();
  const mockVerificationDelete = jest.fn();
  const mockVerificationDeleteMany = jest.fn();
  const mockQueryRaw = jest.fn();
  const mockTransaction = jest.fn();

  const mockPrisma = {
    users: {
      findUnique: mockUsersFindUnique,
      create: mockUsersCreate,
      update: mockUsersUpdate,
    },
    account: {
      findFirst: mockAccountFindFirst,
      create: mockAccountCreate,
      update: mockAccountUpdate,
    },
    session: {
      create: mockSessionCreate,
      findFirst: mockSessionFindFirst,
      deleteMany: mockSessionDeleteMany,
      update: mockSessionUpdate,
    },
    verification: {
      create: mockVerificationCreate,
      findFirst: mockVerificationFindFirst,
      delete: mockVerificationDelete,
      deleteMany: mockVerificationDeleteMany,
    },
    supervised_logins: {
      findFirst: mockSupervisedLoginsFindFirst,
    },
    $queryRaw: mockQueryRaw,
    $transaction: mockTransaction,
  };

  // -- Shared fixtures -------------------------------------------------------
  const mockDbUser = {
    user_id: 'user-uuid-123',
    email: 'test@example.com',
    name: 'Test User',
    email_verified: false,
    user_image: null,
    created_at: new Date('2026-01-01'),
    modified_at: new Date('2026-01-01'),
  };

  const mockDbSession = {
    id: 'session-id-abc',
    userId: 'user-uuid-123',
    token: 'raw-opaque-session-token',
    expiresAt: new Date(Date.now() + 7 * 86400 * 1000),
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ipAddress: null,
    userAgent: null,
  };

  const mockDbAccount = {
    id: 'account-id-xyz',
    accountId: 'user-uuid-123',
    providerId: 'credential',
    userId: 'user-uuid-123',
    password: '$2a$12$hashedpassword', // bcrypt hash placeholder
  };

  beforeEach(() => {
    jest.clearAllMocks();
    // Default: no TOTP enrolled — hasTotpEnabled returns null → mfa_pending: false
    mockVerificationFindFirst.mockResolvedValue(null);
    mockSupervisedResolver.resolve.mockReset().mockResolvedValue({
      state: 'adult',
    });
    mockFamilyFlags.isEnabled.mockReset().mockReturnValue(true);
  });

  // ---------------------------------------------------------------------------
  // signJwt — the core Option C method
  // ---------------------------------------------------------------------------

  describe('signJwt', () => {
    it('should return a valid 3-part JWT string', () => {
      const realJwtService = new JwtService({
        secret: 'test-secret-min-32-chars-for-hs256-hmac',
        signOptions: { expiresIn: '8h', algorithm: 'HS256' },
      });
      const service = new BetterAuthService(
        realJwtService,
        mockPrisma as any,
        mockEmailService as any,
        mockSupervisedResolver as any,
        mockFamilyFlags as any,
      );

      const token = service.signJwt({
        id: 'user-uuid-123',
        email: 'test@example.com',
      });
      const parts = token.split('.');
      expect(parts).toHaveLength(3);
    });

    it('should produce a JWT with alg=HS256 in the header', () => {
      const realJwtService = new JwtService({
        secret: 'test-secret-min-32-chars-for-hs256-hmac',
        signOptions: { expiresIn: '8h', algorithm: 'HS256' },
      });
      const service = new BetterAuthService(
        realJwtService,
        mockPrisma as any,
        mockEmailService as any,
        mockSupervisedResolver as any,
        mockFamilyFlags as any,
      );

      const token = service.signJwt({
        id: 'user-uuid-123',
        email: 'test@example.com',
      });
      const header = JSON.parse(
        Buffer.from(token.split('.')[0], 'base64url').toString(),
      );
      expect(header.alg).toBe('HS256');
    });

    it('should embed sub = user.id in the JWT payload', () => {
      const realJwtService = new JwtService({
        secret: 'test-secret-min-32-chars-for-hs256-hmac',
        signOptions: { expiresIn: '8h', algorithm: 'HS256' },
      });
      const service = new BetterAuthService(
        realJwtService,
        mockPrisma as any,
        mockEmailService as any,
        mockSupervisedResolver as any,
        mockFamilyFlags as any,
      );

      const token = service.signJwt({
        id: 'user-uuid-123',
        email: 'test@example.com',
      });
      const payload = JSON.parse(
        Buffer.from(token.split('.')[1], 'base64url').toString(),
      );
      expect(payload.sub).toBe('user-uuid-123');
      expect(payload.iss).toBe('https://api.sacdia.app');
      expect(payload.aud).toBe('sacdia:access');
    });

    it('should embed email in the JWT payload', () => {
      const realJwtService = new JwtService({
        secret: 'test-secret-min-32-chars-for-hs256-hmac',
        signOptions: { expiresIn: '8h', algorithm: 'HS256' },
      });
      const service = new BetterAuthService(
        realJwtService,
        mockPrisma as any,
        mockEmailService as any,
        mockSupervisedResolver as any,
        mockFamilyFlags as any,
      );

      const token = service.signJwt({
        id: 'user-uuid-123',
        email: 'test@example.com',
      });
      const payload = JSON.parse(
        Buffer.from(token.split('.')[1], 'base64url').toString(),
      );
      expect(payload.email).toBe('test@example.com');
    });

    it('should issue an 8-hour token (exp - iat = 28800)', () => {
      const realJwtService = new JwtService({
        secret: 'test-secret-min-32-chars-for-hs256-hmac',
        signOptions: { expiresIn: '8h', algorithm: 'HS256' },
      });
      const service = new BetterAuthService(
        realJwtService,
        mockPrisma as any,
        mockEmailService as any,
        mockSupervisedResolver as any,
        mockFamilyFlags as any,
      );

      const before = Math.floor(Date.now() / 1000);
      const token = service.signJwt({
        id: 'user-uuid-123',
        email: 'test@example.com',
      });
      const after = Math.floor(Date.now() / 1000);

      const payload = JSON.parse(
        Buffer.from(token.split('.')[1], 'base64url').toString(),
      );
      const duration = payload.exp - payload.iat;

      expect(duration).toBeGreaterThanOrEqual(28799);
      expect(duration).toBeLessThanOrEqual(28800);
      expect(payload.iat).toBeGreaterThanOrEqual(before);
      expect(payload.iat).toBeLessThanOrEqual(after);
    });
  });

  // ---------------------------------------------------------------------------
  // Helper: build service with mocked JwtService for non-signJwt tests
  // ---------------------------------------------------------------------------

  function buildService() {
    const mockJwtService = {
      sign: jest.fn().mockReturnValue('mocked-sacdia-jwt'),
    } as unknown as JwtService;
    const svc = new BetterAuthService(
      mockJwtService,
      mockPrisma as any,
      mockEmailService as any,
      mockSupervisedResolver as any,
      mockFamilyFlags as any,
    );
    return { svc, mockJwtService };
  }

  // ---------------------------------------------------------------------------
  // createUser
  // ---------------------------------------------------------------------------

  describe('createUser', () => {
    it('should return BaAuthResult with user, session, and accessToken on success', async () => {
      const { svc } = buildService();

      mockUsersFindUnique.mockResolvedValue(null); // no existing user
      mockUsersCreate.mockResolvedValue(mockDbUser);
      mockAccountCreate.mockResolvedValue(mockDbAccount);
      mockSessionCreate.mockResolvedValue(mockDbSession);

      const result = await svc.createUser(
        'test@example.com',
        'Password123!',
        'Test User',
      );

      expect(result).toMatchObject({
        user: expect.objectContaining({
          id: 'user-uuid-123',
          email: 'test@example.com',
          name: 'Test User',
          emailVerified: false,
        }),
        session: expect.objectContaining({
          token: 'raw-opaque-session-token',
          userId: 'user-uuid-123',
        }),
        accessToken: 'mocked-sacdia-jwt',
      });
    });

    it('should create the users row with snake_case fields', async () => {
      const { svc } = buildService();

      mockUsersFindUnique.mockResolvedValue(null);
      mockUsersCreate.mockResolvedValue(mockDbUser);
      mockAccountCreate.mockResolvedValue(mockDbAccount);
      mockSessionCreate.mockResolvedValue(mockDbSession);

      await svc.createUser('test@example.com', 'Password123!', 'Test User');

      // Verify prisma.users.create was called with snake_case fields
      expect(mockUsersCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            email: 'test@example.com',
            name: 'Test User',
            email_verified: false,
          }),
        }),
      );
      // Must NOT use camelCase field names
      const createCall = mockUsersCreate.mock.calls[0][0];
      expect(createCall.data).not.toHaveProperty('emailVerified');
      expect(createCall.data).not.toHaveProperty('id');
    });

    it('should create the account row with credential providerId', async () => {
      const { svc } = buildService();

      mockUsersFindUnique.mockResolvedValue(null);
      mockUsersCreate.mockResolvedValue(mockDbUser);
      mockAccountCreate.mockResolvedValue(mockDbAccount);
      mockSessionCreate.mockResolvedValue(mockDbSession);

      await svc.createUser('test@example.com', 'Password123!', 'Test User');

      expect(mockAccountCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            providerId: 'credential',
            // userId is a randomUUID generated at runtime — just verify it's a string
            userId: expect.any(String),
            password: expect.stringMatching(/^\$2[ab]\$12\$/), // bcrypt format
          }),
        }),
      );
    });

    it('stores and looks up the email lowercased', async () => {
      const { svc } = buildService();

      await svc.createUser(' Test@Example.COM ', 'Password123!', 'Test User');

      expect(mockUsersFindUnique).toHaveBeenCalledWith({
        where: { email: 'test@example.com' },
      });
      expect(mockUsersCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({ email: 'test@example.com' }),
      });
    });

    it('does not reveal that the email is already registered', async () => {
      const { svc } = buildService();

      mockUsersFindUnique.mockResolvedValue(mockDbUser);

      await expect(
        svc.createUser('test@example.com', 'Password123!', 'Test User'),
      ).rejects.toMatchObject({ code: ErrorCode.AUTH_INVALID_CREDENTIALS });

      expect(mockUsersCreate).not.toHaveBeenCalled();
    });

    it('maps a unique-email race to the same login-generic error', async () => {
      const { svc } = buildService();
      mockUsersFindUnique.mockResolvedValue(null);
      const conflict = Object.assign(new Error('Unique constraint failed'), {
        code: 'P2002',
      });
      mockUsersCreate.mockRejectedValue(conflict);

      await expect(
        svc.createUser('test@example.com', 'Password123!', 'Test User'),
      ).rejects.toMatchObject({ code: ErrorCode.AUTH_INVALID_CREDENTIALS });
    });
  });

  // ---------------------------------------------------------------------------
  // signInWithPassword
  // ---------------------------------------------------------------------------

  describe('signInWithIdentifier (email login)', () => {
    it('should return BaAuthResult on successful login', async () => {
      const { svc } = buildService();

      // Use a real bcrypt hash for the password check
      const bcrypt = require('@node-rs/bcrypt');
      const realHash = await bcrypt.hash('Password123!', { cost: 12 });
      const accountWithRealHash = { ...mockDbAccount, password: realHash };

      mockUsersFindUnique.mockResolvedValue(mockDbUser);
      mockAccountFindFirst.mockResolvedValue(accountWithRealHash);
      mockSessionCreate.mockResolvedValue(mockDbSession);

      const result = await svc.signInWithIdentifier(
        'test@example.com',
        'Password123!',
      );

      expect(result).toMatchObject({
        user: expect.objectContaining({ email: 'test@example.com' }),
        session: expect.objectContaining({ token: 'raw-opaque-session-token' }),
        accessToken: 'mocked-sacdia-jwt',
      });
      expect(mockSessionCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({ ipAddress: null, userAgent: null }),
      });
    });

    it.each([
      ['$2b$', 'Contraseña123!', true],
      ['$2a$', 'Contraseña123!', true],
      ['$2b$', 'Contraseña123', false],
    ])(
      'checks a stored %s hash created by bcryptjs against "%s": %s',
      async (prefix, password, accepted) => {
        const { svc } = buildService();
        // Every password saved before the switch to the native library.
        const stored =
          '$2b$12$bCcQwXWiWfG9caaESDtIMe0M4Yas9yrCC/jzv/n0A/4BHS75QdA0u';

        mockUsersFindUnique.mockResolvedValue(mockDbUser);
        mockAccountFindFirst.mockResolvedValue({
          ...mockDbAccount,
          password: stored.replace('$2b$', () => prefix),
        });
        mockSessionCreate.mockResolvedValue(mockDbSession);

        const login = svc.signInWithIdentifier('test@example.com', password);
        if (accepted) {
          await expect(login).resolves.toMatchObject({
            accessToken: 'mocked-sacdia-jwt',
          });
        } else {
          await expect(login).rejects.toMatchObject({
            code: ErrorCode.AUTH_INVALID_CREDENTIALS,
          });
        }
      },
    );

    it('should persist the request IP and User-Agent on the session row', async () => {
      const { svc } = buildService();

      const bcrypt = require('@node-rs/bcrypt');
      const realHash = await bcrypt.hash('Password123!', { cost: 12 });

      mockUsersFindUnique.mockResolvedValue(mockDbUser);
      mockAccountFindFirst.mockResolvedValue({
        ...mockDbAccount,
        password: realHash,
      });
      mockSessionCreate.mockResolvedValue(mockDbSession);

      await svc.signInWithIdentifier('test@example.com', 'Password123!', {
        ipAddress: '203.0.113.7',
        userAgent: 'Dart/3.11 (dart:io)',
      });

      expect(mockSessionCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: mockDbUser.user_id,
          ipAddress: '203.0.113.7',
          userAgent: 'Dart/3.11 (dart:io)',
        }),
      });
    });

    it('should throw UnauthorizedException when user is not found', async () => {
      const { svc } = buildService();

      mockUsersFindUnique.mockResolvedValue(null);

      await expect(
        svc.signInWithIdentifier('unknown@example.com', 'Password123!'),
      ).rejects.toMatchObject({ code: ErrorCode.AUTH_INVALID_CREDENTIALS });
    });

    it('should throw UnauthorizedException when account is not found', async () => {
      const { svc } = buildService();

      mockUsersFindUnique.mockResolvedValue(mockDbUser);
      mockAccountFindFirst.mockResolvedValue(null);

      await expect(
        svc.signInWithIdentifier('test@example.com', 'Password123!'),
      ).rejects.toMatchObject({ code: ErrorCode.AUTH_INVALID_CREDENTIALS });
    });

    it('should throw UnauthorizedException when password is wrong', async () => {
      const { svc } = buildService();

      const bcrypt = require('@node-rs/bcrypt');
      const realHash = await bcrypt.hash('CorrectPassword!', { cost: 12 });
      const accountWithRealHash = { ...mockDbAccount, password: realHash };

      mockUsersFindUnique.mockResolvedValue(mockDbUser);
      mockAccountFindFirst.mockResolvedValue(accountWithRealHash);

      await expect(
        svc.signInWithIdentifier('test@example.com', 'WrongPassword!'),
      ).rejects.toMatchObject({ code: ErrorCode.AUTH_INVALID_CREDENTIALS });
    });
  });

  // ---------------------------------------------------------------------------
  // signInWithIdentifier: handles, uniform timing, blocked states (phase 3a)
  // ---------------------------------------------------------------------------

  describe('signInWithIdentifier (handles and uniform failures)', () => {
    const bcrypt = require('@node-rs/bcrypt');
    const HANDLE = 'ana-7kq4m9tx';
    const handleUser = { ...mockDbUser, user_id: 'teen-uuid-1', email: null };

    async function realAccount(password = 'Password123!') {
      return {
        ...mockDbAccount,
        userId: handleUser.user_id,
        password: await bcrypt.hash(password, { cost: 12 }),
      };
    }

    afterEach(() => jest.restoreAllMocks());

    it('logs a handle teen in (the handle resolves through supervised_logins)', async () => {
      const { svc } = buildService();
      mockSupervisedLoginsFindFirst.mockResolvedValue({ user: handleUser });
      mockAccountFindFirst.mockResolvedValue(await realAccount());
      mockSessionCreate.mockResolvedValue(mockDbSession);

      const result = await svc.signInWithIdentifier(HANDLE, 'Password123!');

      expect(result.user.id).toBe('teen-uuid-1');
      expect(mockUsersFindUnique).not.toHaveBeenCalled();
      expect(mockSupervisedLoginsFindFirst).toHaveBeenCalledWith({
        where: { login_handle: HANDLE },
        select: { user: true },
      });
    });

    it('is case-insensitive and trims the handle', async () => {
      const { svc } = buildService();
      mockSupervisedLoginsFindFirst.mockResolvedValue({ user: handleUser });
      mockAccountFindFirst.mockResolvedValue(await realAccount());
      mockSessionCreate.mockResolvedValue(mockDbSession);

      await svc.signInWithIdentifier('  Ana-7KQ4M9TX ', 'Password123!');

      expect(mockSupervisedLoginsFindFirst).toHaveBeenCalledWith({
        where: { login_handle: HANDLE },
        select: { user: true },
      });
    });

    it('treats an identifier with "@" as an email, never as a handle', async () => {
      const { svc } = buildService();
      mockUsersFindUnique.mockResolvedValue(mockDbUser);
      mockAccountFindFirst.mockResolvedValue(await realAccount());
      mockSessionCreate.mockResolvedValue(mockDbSession);

      await svc.signInWithIdentifier('test@example.com', 'Password123!');

      expect(mockUsersFindUnique).toHaveBeenCalledWith({
        where: { email: 'test@example.com' },
      });
      expect(mockSupervisedLoginsFindFirst).not.toHaveBeenCalled();
    });

    it('finds an email account whatever the case of the typed email', async () => {
      const { svc } = buildService();
      mockUsersFindUnique.mockResolvedValue(mockDbUser);
      mockAccountFindFirst.mockResolvedValue(await realAccount());
      mockSessionCreate.mockResolvedValue(mockDbSession);

      await svc.signInWithIdentifier('  Test@Example.COM ', 'Password123!');

      expect(mockUsersFindUnique).toHaveBeenCalledWith({
        where: { email: 'test@example.com' },
      });
      expect(mockSupervisedLoginsFindFirst).not.toHaveBeenCalled();
    });

    describe('uniform failure and timing', () => {
      it.each([
        ['an unknown email', 'nobody@example.com'],
        ['an unknown handle', 'nobody-xx99zz'],
        ['a malformed handle', 'x'],
      ])(
        'runs a dummy bcrypt comparison and answers the uniform 401 for %s',
        async (_label, identifier) => {
          const { svc } = buildService();
          mockUsersFindUnique.mockResolvedValue(null);
          mockSupervisedLoginsFindFirst.mockResolvedValue(null);
          const compare = jest.spyOn(bcrypt, 'compare');

          await expect(
            svc.signInWithIdentifier(identifier, 'Password123!'),
          ).rejects.toMatchObject({
            code: ErrorCode.AUTH_INVALID_CREDENTIALS,
            status: 401,
          });

          expect(compare).toHaveBeenCalledTimes(1);
          expect(compare).toHaveBeenCalledWith(
            'Password123!',
            DUMMY_BCRYPT_HASH,
          );
          expect(mockSessionCreate).not.toHaveBeenCalled();
        },
      );

      it.each([
        ['an email', 'nobody@example.com', 'test@example.com'],
        ['a handle', 'nobody-xx99zz', HANDLE],
      ])(
        'an unknown %s makes the SAME lookups as a wrong password (no DB round-trip skipped, QA BUG-6)',
        async (_label, unknown, known) => {
          // Timing parity: the unknown path used to skip the credential lookup,
          // ~1 DB round-trip (~68 ms on Neon) faster than a wrong password.
          const lookups = () => ({
            users: mockUsersFindUnique.mock.calls.length,
            handles: mockSupervisedLoginsFindFirst.mock.calls.length,
            accounts: mockAccountFindFirst.mock.calls.length,
          });
          const { svc } = buildService();
          // Only the lookups matter here: no real cost-12 hashing (CPU-bound,
          // it times out under a loaded full run). The dummy compare itself is
          // covered by the tests around this one.
          const compare = jest
            .spyOn(bcrypt, 'compare')
            .mockResolvedValue(false);

          mockUsersFindUnique.mockResolvedValue(mockDbUser);
          mockSupervisedLoginsFindFirst.mockResolvedValue({ user: handleUser });
          mockAccountFindFirst.mockResolvedValue({
            ...mockDbAccount,
            userId: handleUser.user_id,
            password: '$2b$12$not-a-real-hash-only-a-non-empty-value',
          });
          await expect(
            svc.signInWithIdentifier(known, 'WrongPassword1!'),
          ).rejects.toMatchObject({ code: ErrorCode.AUTH_INVALID_CREDENTIALS });
          const wrongPassword = lookups();

          jest.clearAllMocks();
          mockUsersFindUnique.mockResolvedValue(null);
          mockSupervisedLoginsFindFirst.mockResolvedValue(null);
          mockAccountFindFirst.mockResolvedValue(null);
          await expect(
            svc.signInWithIdentifier(unknown, 'WrongPassword1!'),
          ).rejects.toMatchObject({ code: ErrorCode.AUTH_INVALID_CREDENTIALS });

          expect(lookups()).toEqual(wrongPassword);
          expect(mockAccountFindFirst).toHaveBeenCalledWith({
            where: {
              userId: '00000000-0000-0000-0000-000000000000',
              providerId: 'credential',
            },
          });
          expect(compare).toHaveBeenCalledTimes(1);
          expect(compare).toHaveBeenCalledWith(
            'WrongPassword1!',
            DUMMY_BCRYPT_HASH,
          );
        },
      );

      it('runs the dummy comparison when the user has no credential (email and handle)', async () => {
        const { svc } = buildService();
        mockUsersFindUnique.mockResolvedValue(mockDbUser);
        mockSupervisedLoginsFindFirst.mockResolvedValue({ user: handleUser });
        mockAccountFindFirst.mockResolvedValue(null);
        const compare = jest.spyOn(bcrypt, 'compare');

        for (const identifier of ['test@example.com', HANDLE]) {
          compare.mockClear();
          await expect(
            svc.signInWithIdentifier(identifier, 'Password123!'),
          ).rejects.toMatchObject({ code: ErrorCode.AUTH_INVALID_CREDENTIALS });
          expect(compare).toHaveBeenCalledTimes(1);
          expect(compare).toHaveBeenCalledWith(
            'Password123!',
            DUMMY_BCRYPT_HASH,
          );
        }
      });

      it('also runs the dummy comparison for an account with an empty password hash', async () => {
        const { svc } = buildService();
        mockUsersFindUnique.mockResolvedValue(mockDbUser);
        mockAccountFindFirst.mockResolvedValue({
          ...mockDbAccount,
          password: null,
        });
        const compare = jest.spyOn(bcrypt, 'compare');

        await expect(
          svc.signInWithIdentifier('test@example.com', 'x'),
        ).rejects.toMatchObject({ code: ErrorCode.AUTH_INVALID_CREDENTIALS });
        expect(compare).toHaveBeenCalledWith('x', DUMMY_BCRYPT_HASH);
      });

      it('answers byte-identical errors for an unknown handle, a known handle with a wrong password and a missing credential', async () => {
        const { svc } = buildService();
        const wrongHash = await realAccount('CorrectPassword!');
        const outcomes: string[] = [];
        const capture = async () => {
          try {
            await svc.signInWithIdentifier(HANDLE, 'WrongPassword!');
            return 'no-error';
          } catch (error) {
            const e = error as {
              code: string;
              status: number;
              getResponse: () => unknown;
            };
            return JSON.stringify({
              code: e.code,
              status: e.status,
              response: e.getResponse(),
            });
          }
        };

        mockSupervisedLoginsFindFirst.mockResolvedValue(null);
        outcomes.push(await capture()); // unknown handle

        mockSupervisedLoginsFindFirst.mockResolvedValue({ user: handleUser });
        mockAccountFindFirst.mockResolvedValue(wrongHash);
        outcomes.push(await capture()); // wrong password

        mockAccountFindFirst.mockResolvedValue(null);
        outcomes.push(await capture()); // no credential

        expect(new Set(outcomes).size).toBe(1);
        expect(JSON.parse(outcomes[0])).toMatchObject({
          code: 'AUTH_INVALID_CREDENTIALS',
          status: 401,
        });
      });

      it('with FAMILY_TEEN_LOGIN_ENABLED off a handle is the uniform 401 even with the right password (and a dummy compare)', async () => {
        const { svc } = buildService();
        mockFamilyFlags.isEnabled.mockReturnValue(false);
        mockSupervisedLoginsFindFirst.mockResolvedValue({ user: handleUser });
        mockAccountFindFirst.mockResolvedValue(await realAccount());
        const compare = jest.spyOn(bcrypt, 'compare');

        await expect(
          svc.signInWithIdentifier(HANDLE, 'Password123!'),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_INVALID_CREDENTIALS,
          status: 401,
        });

        expect(mockFamilyFlags.isEnabled).toHaveBeenCalledWith('teen_login');
        expect(mockSupervisedLoginsFindFirst).not.toHaveBeenCalled();
        expect(compare).toHaveBeenCalledWith('Password123!', DUMMY_BCRYPT_HASH);
      });

      it('with the flag off an EMAIL teen still logs in', async () => {
        const { svc } = buildService();
        mockFamilyFlags.isEnabled.mockReturnValue(false);
        mockUsersFindUnique.mockResolvedValue(mockDbUser);
        mockAccountFindFirst.mockResolvedValue(await realAccount());
        mockSessionCreate.mockResolvedValue(mockDbSession);

        await expect(
          svc.signInWithIdentifier('test@example.com', 'Password123!'),
        ).resolves.toMatchObject({ accessToken: 'mocked-sacdia-jwt' });
      });

      it('the dummy hash is a valid bcrypt hash at the same cost as real ones', () => {
        expect(DUMMY_BCRYPT_HASH).toMatch(/^\$2[aby]\$12\$[./A-Za-z0-9]{53}$/);
        expect(bcrypt.parseOptions(DUMMY_BCRYPT_HASH).cost).toBe(12);
      });
    });

    describe('blocked states are revealed only AFTER a correct password', () => {
      it('a disabled supervised login answers 403 AUTH_SUPERVISED_LOGIN_DISABLED with the right password', async () => {
        const { svc } = buildService();
        mockSupervisedLoginsFindFirst.mockResolvedValue({ user: handleUser });
        mockAccountFindFirst.mockResolvedValue(await realAccount());
        mockSupervisedResolver.resolve.mockResolvedValue({
          state: 'blocked',
          cause: 'login_disabled',
        });

        await expect(
          svc.signInWithIdentifier(HANDLE, 'Password123!'),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_SUPERVISED_LOGIN_DISABLED,
          status: 403,
        });
        expect(mockSessionCreate).not.toHaveBeenCalled();
      });

      it('a handle login cut by FAMILY_TEEN_LOGIN_ENABLED=false is the uniform 401 even with the right password (FP3-08/FP3-35), and no session is created', async () => {
        const { svc } = buildService();
        mockSupervisedLoginsFindFirst.mockResolvedValue({ user: handleUser });
        mockAccountFindFirst.mockResolvedValue(await realAccount());
        mockSupervisedResolver.resolve.mockResolvedValue({
          state: 'blocked',
          cause: 'teen_login_disabled',
        });

        await expect(
          svc.signInWithIdentifier(HANDLE, 'Password123!'),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_INVALID_CREDENTIALS,
          status: 401,
        });
        expect(mockSessionCreate).not.toHaveBeenCalled();
      });

      it('a deactivated account (users.active=false) answers 403 AUTH_ACCOUNT_DISABLED with the right password and creates no session', async () => {
        const { svc } = buildService();
        mockSupervisedLoginsFindFirst.mockResolvedValue({
          user: { ...handleUser, active: false },
        });
        mockAccountFindFirst.mockResolvedValue(await realAccount());

        await expect(
          svc.signInWithIdentifier(HANDLE, 'Password123!'),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_ACCOUNT_DISABLED,
          status: 403,
        });
        expect(mockSessionCreate).not.toHaveBeenCalled();
      });

      it('a deactivated account with a WRONG password is the uniform 401 AUTH_INVALID_CREDENTIALS', async () => {
        const { svc } = buildService();
        mockSupervisedLoginsFindFirst.mockResolvedValue({
          user: { ...handleUser, active: false },
        });
        mockAccountFindFirst.mockResolvedValue(await realAccount());

        await expect(
          svc.signInWithIdentifier(HANDLE, 'WrongPassword1!'),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_INVALID_CREDENTIALS,
          status: 401,
        });
      });

      it('a frozen account answers 403 AUTH_ACCOUNT_FROZEN with the right password', async () => {
        const { svc } = buildService();
        mockSupervisedLoginsFindFirst.mockResolvedValue({ user: handleUser });
        mockAccountFindFirst.mockResolvedValue(await realAccount());
        mockSupervisedResolver.resolve.mockResolvedValue({
          state: 'blocked',
          cause: 'frozen',
        });

        await expect(
          svc.signInWithIdentifier(HANDLE, 'Password123!'),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_ACCOUNT_FROZEN,
          status: 403,
        });
      });

      it.each(['login_disabled', 'frozen'])(
        'a WRONG password on a %s account is still the uniform 401 (nothing is revealed) and the state is not even read',
        async (cause) => {
          const { svc } = buildService();
          mockSupervisedLoginsFindFirst.mockResolvedValue({ user: handleUser });
          mockAccountFindFirst.mockResolvedValue(await realAccount());
          mockSupervisedResolver.resolve.mockResolvedValue({
            state: 'blocked',
            cause,
          });

          await expect(
            svc.signInWithIdentifier(HANDLE, 'WrongPassword!'),
          ).rejects.toMatchObject({
            code: ErrorCode.AUTH_INVALID_CREDENTIALS,
            status: 401,
          });
          expect(mockSupervisedResolver.resolve).not.toHaveBeenCalled();
        },
      );

      it('a teen who reached the age of majority keeps logging in (the resolver says adult)', async () => {
        const { svc } = buildService();
        mockSupervisedLoginsFindFirst.mockResolvedValue({ user: handleUser });
        mockAccountFindFirst.mockResolvedValue(await realAccount());
        mockSupervisedResolver.resolve.mockResolvedValue({ state: 'adult' });
        mockSessionCreate.mockResolvedValue(mockDbSession);

        await expect(
          svc.signInWithIdentifier(HANDLE, 'Password123!'),
        ).resolves.toMatchObject({ accessToken: 'mocked-sacdia-jwt' });
      });

      it('email logins of an adult never see a blocked state', async () => {
        const { svc } = buildService();
        mockUsersFindUnique.mockResolvedValue(mockDbUser);
        mockAccountFindFirst.mockResolvedValue(await realAccount());
        mockSessionCreate.mockResolvedValue(mockDbSession);

        await svc.signInWithIdentifier('test@example.com', 'Password123!');

        expect(mockSupervisedResolver.resolve).toHaveBeenCalledWith(
          mockDbUser.user_id,
        );
      });
    });

    it('keeps the deprecated signInWithPassword alias working (email)', async () => {
      const { svc } = buildService();
      mockUsersFindUnique.mockResolvedValue(mockDbUser);
      mockAccountFindFirst.mockResolvedValue(await realAccount());
      mockSessionCreate.mockResolvedValue(mockDbSession);

      await expect(
        svc.signInWithPassword('test@example.com', 'Password123!'),
      ).resolves.toMatchObject({ accessToken: 'mocked-sacdia-jwt' });
    });
  });

  // ---------------------------------------------------------------------------
  // signOut
  // ---------------------------------------------------------------------------

  describe('signOut', () => {
    it('should delete the session on successful sign-out', async () => {
      const { svc } = buildService();

      mockSessionDeleteMany.mockResolvedValue({ count: 1 });

      await expect(
        svc.signOut('raw-opaque-session-token'),
      ).resolves.toBeUndefined();
      expect(mockSessionDeleteMany).toHaveBeenCalledWith({
        where: {
          OR: [
            { token: 'raw-opaque-session-token' },
            { previousToken: 'raw-opaque-session-token' },
          ],
        },
      });
    });

    it('deletes the session when the presented token is the previous (grace) one', async () => {
      const { svc } = buildService();
      mockSessionDeleteMany.mockResolvedValue({ count: 1 });

      await svc.signOut('rotated-token');

      const where = mockSessionDeleteMany.mock.calls[0][0].where;
      expect(where.OR).toContainEqual({ previousToken: 'rotated-token' });
    });

    it('should NOT throw when session deletion fails (best-effort)', async () => {
      const { svc } = buildService();

      mockSessionDeleteMany.mockRejectedValue(new Error('DB connection lost'));

      await expect(
        svc.signOut('raw-opaque-session-token'),
      ).resolves.toBeUndefined();
    });
  });

  // ---------------------------------------------------------------------------
  // refreshSession
  // ---------------------------------------------------------------------------

  /**
   * Shared fixture that matches the RefreshRow type returned by $queryRaw.
   * All fields use snake_case as Postgres returns them.
   * User columns are prefixed with u_ to avoid collision with session columns.
   */
  const mockRefreshRow = {
    // session fields
    id: 'session-id-abc',
    token: 'raw-opaque-session-token',
    expires_at: new Date(Date.now() + 7 * 86400 * 1000),
    created_at: new Date('2026-01-01'),
    updated_at: new Date('2026-01-01'),
    ip_address: null,
    user_agent: null,
    user_id: 'user-uuid-123',
    // user fields (u_ prefix)
    u_user_id: 'user-uuid-123',
    u_email: 'test@example.com',
    u_name: 'Test User',
    u_email_verified: false,
    u_user_image: null,
    u_created_at: new Date('2026-01-01'),
    u_modified_at: new Date('2026-01-01'),
  };

  describe('refreshSession', () => {
    /**
     * `$queryRaw` serves two statements now: the read-only device lookup
     * (mentions linked_devices) and the sliding UPDATE of the session. Tests
     * answer each by its SQL text.
     */
    const mockRefresh = (rows: unknown[], deviceRows: unknown[] = []) => {
      mockQueryRaw.mockImplementation((strings: TemplateStringsArray) =>
        Promise.resolve(
          strings.join('?').includes('linked_devices') ? deviceRows : rows,
        ),
      );
    };
    const refreshCalls = () =>
      mockQueryRaw.mock.calls.filter(
        ([strings]: [TemplateStringsArray]) =>
          !strings.join('?').includes('linked_devices'),
      );
    const deviceLookupCalls = () =>
      mockQueryRaw.mock.calls.filter(([strings]: [TemplateStringsArray]) =>
        strings.join('?').includes('linked_devices'),
      );
    // Answers each $queryRaw by its SQL: device lookup, rotating UPDATE, or the
    // follow-up lookup of the error / grace path.
    const mockRefreshSeq = (rows: {
      update?: unknown[];
      lookup?: unknown[];
      device?: unknown[];
    }) => {
      mockQueryRaw.mockImplementation((strings: TemplateStringsArray) => {
        const sql = strings.join('?');
        if (sql.includes('linked_devices'))
          return Promise.resolve(rows.device ?? []);
        if (sql.includes('UPDATE sessions'))
          return Promise.resolve(rows.update ?? []);
        return Promise.resolve(rows.lookup ?? []);
      });
    };
    const lookupRow = (over: Record<string, unknown> = {}) => ({
      ...mockRefreshRow,
      matched_previous: false,
      in_grace: false,
      live: true,
      ...over,
    });

    it('should return a new BaAuthResult with a fresh SACDIA JWT on success', async () => {
      const { svc } = buildService();

      mockRefresh([mockRefreshRow]);

      const result = await svc.refreshSession('raw-opaque-session-token');

      expect(result).toMatchObject({
        user: expect.objectContaining({ email: 'test@example.com' }),
        session: expect.objectContaining({ userId: 'user-uuid-123' }),
        accessToken: 'mocked-sacdia-jwt',
      });
      expect(refreshCalls()).toHaveLength(1);
    });

    it('should issue aal2 when TOTP is enrolled and session assurance is valid', async () => {
      const { svc, mockJwtService } = buildService();

      mockRefresh([mockRefreshRow]);
      mockVerificationFindFirst
        .mockResolvedValueOnce({ id: 'totp-record-id' })
        .mockResolvedValueOnce({ id: 'mfa-session-assurance-id' });

      await svc.refreshSession('raw-opaque-session-token');

      expect(mockJwtService.sign).toHaveBeenCalledWith(
        expect.objectContaining({
          sub: 'user-uuid-123',
          email: 'test@example.com',
          sid: 'session-id-abc',
        }),
      );
      expect(mockJwtService.sign).toHaveBeenCalledWith(
        expect.not.objectContaining({ mfa_pending: true }),
      );
    });

    it('should issue aal1 mfa_pending when TOTP is enrolled but session assurance is missing', async () => {
      const { svc, mockJwtService } = buildService();

      mockRefresh([mockRefreshRow]);
      mockVerificationFindFirst
        .mockResolvedValueOnce({ id: 'totp-record-id' })
        .mockResolvedValueOnce(null);

      await svc.refreshSession('raw-opaque-session-token');

      expect(mockJwtService.sign).toHaveBeenCalledWith(
        expect.objectContaining({
          sub: 'user-uuid-123',
          email: 'test@example.com',
          sid: 'session-id-abc',
          mfa_pending: true,
        }),
      );
    });

    it('should map all RefreshRow fields correctly onto BaSession and BaUser', async () => {
      const { svc } = buildService();

      mockRefresh([mockRefreshRow]);

      const result = await svc.refreshSession('raw-opaque-session-token');

      expect(result.session).toMatchObject({
        id: 'session-id-abc',
        userId: 'user-uuid-123',
        token: 'raw-opaque-session-token',
        ipAddress: null,
        userAgent: null,
      });
      expect(result.user).toMatchObject({
        id: 'user-uuid-123',
        email: 'test@example.com',
        name: 'Test User',
        emailVerified: false,
      });
    });

    it('should throw UnauthorizedException when session token is not found', async () => {
      const { svc } = buildService();

      // UPDATE and the follow-up lookup both return no rows: unknown token
      mockRefresh([]);

      await expect(
        svc.refreshSession('non-existent-token'),
      ).rejects.toMatchObject({
        code: ErrorCode.AUTH_SESSION_EXPIRED,
      });
      // UPDATE + the single lookup that tells not-found / expired / grace / reuse
      expect(refreshCalls()).toHaveLength(2);
      expect(mockSessionDeleteMany).not.toHaveBeenCalled();
    });

    it('should throw UnauthorizedException and fire-and-forget delete when session is expired', async () => {
      const { svc } = buildService();

      mockRefreshSeq({ lookup: [lookupRow({ live: false })] });
      mockSessionDeleteMany.mockResolvedValue({ count: 1 });

      await expect(
        svc.refreshSession('expired-session-token'),
      ).rejects.toMatchObject({
        code: ErrorCode.AUTH_SESSION_EXPIRED,
      });
      expect(mockSessionDeleteMany).toHaveBeenCalledWith({
        where: { id: 'session-id-abc' },
      });
    });

    describe('token rotation', () => {
      const updateCall = () =>
        mockQueryRaw.mock.calls.find(([strings]: [TemplateStringsArray]) =>
          strings.join('?').includes('UPDATE sessions'),
        ) as [TemplateStringsArray, ...unknown[]];

      it('rotates: new token differs from the presented one and the UPDATE stores previous_token and rotated_at', async () => {
        const { svc } = buildService();
        mockRefreshSeq({
          update: [{ ...mockRefreshRow, token: 'rotated-new-token' }],
        });

        const result = await svc.refreshSession('old-token');

        const [strings, ...values] = updateCall();
        const sql = strings.join('?');
        expect(sql).toContain('previous_token = s.token');
        expect(sql).toContain('rotated_at     = NOW()');
        expect(sql).toMatch(/token\s+= \?,/);
        // first bind is the freshly generated token, never the presented one
        expect(typeof values[0]).toBe('string');
        expect(values[0]).not.toBe('old-token');
        expect(values).toContain('old-token');
        expect(result.session.token).toBe('rotated-new-token');
      });

      it('caps a user session at created_at + 30 days inside the same atomic UPDATE', async () => {
        const { svc } = buildService();
        mockRefreshSeq({ update: [mockRefreshRow] });

        await svc.refreshSession('old-token');

        const [strings, ...values] = updateCall();
        const sql = strings.join('?');
        expect(sql).toContain('LEAST(');
        expect(sql).toContain('s.created_at +');
        expect(values).toContain(30 * 86_400);
        // user session: isDevice = false
        expect(values).toContain(false);
      });

      it('device session skips the 30 day created_at cap (its own absolute cap applies)', async () => {
        const { svc } = buildService();
        mockRefreshSeq({
          update: [mockRefreshRow],
          device: [
            {
              session_id: 'session-id-abc',
              linked_device_id: 'device-uuid-1',
              dependent_user_id: 'user-uuid-123',
              revoked_at: null,
              absolute_expires_at: new Date(Date.now() + 100 * 86_400_000),
            },
          ],
        });

        await svc.refreshSession('old-token');

        const [, ...values] = updateCall();
        expect(values).toContain(true);
      });

      it('created 31 days ago: UPDATE misses, lookup says not live, session is deleted and fails as expired', async () => {
        const { svc } = buildService();
        mockRefreshSeq({ lookup: [lookupRow({ live: false })] });
        mockSessionDeleteMany.mockResolvedValue({ count: 1 });

        await expect(svc.refreshSession('old-token')).rejects.toMatchObject({
          code: ErrorCode.AUTH_SESSION_EXPIRED,
        });
        expect(mockSessionDeleteMany).toHaveBeenCalledWith({
          where: { id: 'session-id-abc' },
        });
      });

      it('previous token inside the grace window returns the CURRENT session without rotating again', async () => {
        const { svc } = buildService();
        mockRefreshSeq({
          lookup: [
            lookupRow({
              matched_previous: true,
              in_grace: true,
              token: 'current-token',
            }),
          ],
        });

        const result = await svc.refreshSession('previous-token');

        expect(result.session.token).toBe('current-token');
        expect(result.accessToken).toBe('mocked-sacdia-jwt');
        // exactly one UPDATE attempt (it missed) and one lookup; no second UPDATE
        const updates = mockQueryRaw.mock.calls.filter(
          ([strings]: [TemplateStringsArray]) =>
            strings.join('?').includes('UPDATE sessions'),
        );
        expect(updates).toHaveLength(1);
        expect(mockSessionDeleteMany).not.toHaveBeenCalled();
      });

      it('previous token outside the grace window deletes the session and fails with the invalid-refresh 401', async () => {
        const { svc } = buildService();
        mockRefreshSeq({
          lookup: [lookupRow({ matched_previous: true, in_grace: false })],
        });
        mockSessionDeleteMany.mockResolvedValue({ count: 1 });
        const warn = jest.spyOn(Logger.prototype, 'warn');

        await expect(svc.refreshSession('stolen-token')).rejects.toMatchObject({
          code: ErrorCode.AUTH_REFRESH_TOKEN_INVALID,
          status: 401,
        });
        expect(mockSessionDeleteMany).toHaveBeenCalledWith({
          where: { id: 'session-id-abc' },
        });
        const logged = warn.mock.calls.map((c) => String(c[0])).join('\n');
        expect(logged).toContain('auth_refresh_token_reuse');
        expect(logged).toContain('session-id-abc');
        expect(logged).toContain('user-uuid-123');
        expect(logged).not.toContain('stolen-token');
        warn.mockRestore();
      });
    });

    describe('a device session (3b)', () => {
      const ABSOLUTE = new Date(Date.now() + 100 * 86_400_000);
      const deviceRow = (over: Record<string, unknown> = {}) => ({
        session_id: 'session-id-abc',
        linked_device_id: 'device-uuid-1',
        dependent_user_id: 'user-uuid-123',
        revoked_at: null,
        absolute_expires_at: ABSOLUTE,
        ...over,
      });
      const updateExpiry = (): Date => {
        const call = refreshCalls()[0] as unknown[];
        return call.find((value) => value instanceof Date) as Date;
      };

      it('signs ONLY a device JWT (1 h, sub/sid/dev, aud sacdia:device) and never an access one', async () => {
        const { svc, mockJwtService } = buildService();
        mockRefresh([mockRefreshRow], [deviceRow()]);

        const result = await svc.refreshSession('raw-opaque-session-token');

        expect(mockJwtService.sign).toHaveBeenCalledTimes(1);
        expect(mockJwtService.sign).toHaveBeenCalledWith(
          {
            sub: 'user-uuid-123',
            sid: 'session-id-abc',
            dev: 'device-uuid-1',
            iss: 'https://api.sacdia.app',
            aud: 'sacdia:device',
            jti: expect.any(String),
          },
          { expiresIn: '1h' },
        );
        expect(result.accessToken).toBe('mocked-sacdia-jwt');
        // No MFA lookup for a device.
        expect(mockVerificationFindFirst).not.toHaveBeenCalled();
      });

      it('slides 30 days, capped at the absolute expiry', async () => {
        const { svc } = buildService();
        mockRefresh([mockRefreshRow], [deviceRow()]);

        await svc.refreshSession('raw-opaque-session-token');

        const expected = Date.now() + 30 * 86_400_000;
        expect(Math.abs(updateExpiry().getTime() - expected)).toBeLessThan(
          5_000,
        );
      });

      it('never extends past the absolute cap (daily use for 181 days stops at 180)', async () => {
        const { svc } = buildService();
        const cap = new Date(Date.now() + 2 * 86_400_000);
        mockRefresh(
          [mockRefreshRow],
          [deviceRow({ absolute_expires_at: cap })],
        );

        await svc.refreshSession('raw-opaque-session-token');

        expect(updateExpiry().getTime()).toBe(cap.getTime());
      });

      it('past the cap: AUTH_DEVICE_SESSION_EXPIRED and the session is NOT extended', async () => {
        const { svc } = buildService();
        mockRefresh(
          [mockRefreshRow],
          [deviceRow({ absolute_expires_at: new Date(Date.now() - 1000) })],
        );

        await expect(
          svc.refreshSession('raw-opaque-session-token'),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_DEVICE_SESSION_EXPIRED,
          status: 401,
        });
        expect(refreshCalls()).toHaveLength(0);
      });

      it('a revoked device row: AUTH_DEVICE_REVOKED, and never an access JWT for a child', async () => {
        const { svc, mockJwtService } = buildService();
        mockRefresh([mockRefreshRow], [deviceRow({ revoked_at: new Date() })]);

        await expect(
          svc.refreshSession('raw-opaque-session-token'),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_DEVICE_REVOKED,
          status: 401,
        });
        expect(refreshCalls()).toHaveLength(0);
        expect(mockJwtService.sign).not.toHaveBeenCalled();
      });

      it('a user session keeps the 7 day slide and the access JWT (adult regression)', async () => {
        const { svc, mockJwtService } = buildService();
        mockRefresh([mockRefreshRow]);

        await svc.refreshSession('raw-opaque-session-token');

        const expected = Date.now() + 7 * 86_400_000;
        expect(Math.abs(updateExpiry().getTime() - expected)).toBeLessThan(
          5_000,
        );
        expect(mockJwtService.sign).toHaveBeenCalledWith(
          expect.objectContaining({ aud: 'sacdia:access' }),
        );
      });

      it('a caller that already looked the device up does not make the service look it up again', async () => {
        const { svc } = buildService();
        mockRefresh([mockRefreshRow]);

        await svc.refreshSession('raw-opaque-session-token', { device: null });

        expect(deviceLookupCalls()).toHaveLength(0);
      });

      it('the device lookup joins the session by token and reads nothing else', async () => {
        const { svc } = buildService();
        mockRefresh([mockRefreshRow]);

        await svc.refreshSession('raw-opaque-session-token');

        expect(deviceLookupCalls()).toHaveLength(1);
        expect(deviceLookupCalls()[0][1]).toBe('raw-opaque-session-token');
      });
    });
  });

  describe('findLinkedDeviceOfSession', () => {
    it('maps the joined row, including a revoked device (the row is what makes it a device)', async () => {
      const { svc } = buildService();
      const absolute = new Date('2027-01-01T00:00:00Z');
      mockQueryRaw.mockResolvedValue([
        {
          session_id: 'sid-1',
          linked_device_id: 'dev-1',
          dependent_user_id: 'child-1',
          revoked_at: '2026-10-20T10:00:00Z',
          absolute_expires_at: absolute,
        },
      ]);

      await expect(svc.findLinkedDeviceOfSession('tok')).resolves.toEqual({
        sessionId: 'sid-1',
        linkedDeviceId: 'dev-1',
        dependentUserId: 'child-1',
        revokedAt: new Date('2026-10-20T10:00:00Z'),
        absoluteExpiresAt: absolute,
      });
    });

    it('is null for a user session or an unknown token', async () => {
      const { svc } = buildService();
      mockQueryRaw.mockResolvedValue([]);

      await expect(svc.findLinkedDeviceOfSession('tok')).resolves.toBeNull();
    });
  });

  describe('signDeviceJwt', () => {
    it('signs with the real JwtService: HS256, aud EXACTLY the device string, one hour, no email', () => {
      const realJwtService = new JwtService({
        secret: 'test-secret-min-32-chars-for-hs256-hmac',
        signOptions: { expiresIn: '8h', algorithm: 'HS256' },
      });
      const service = new BetterAuthService(
        realJwtService,
        mockPrisma as any,
        mockEmailService as any,
        mockSupervisedResolver as any,
        mockFamilyFlags as any,
      );

      const token = service.signDeviceJwt({
        dependentUserId: 'child-1',
        sessionId: 'sid-1',
        linkedDeviceId: 'dev-1',
      });
      const payload = JSON.parse(
        Buffer.from(token.split('.')[1], 'base64url').toString(),
      );

      expect(payload).toMatchObject({
        sub: 'child-1',
        sid: 'sid-1',
        dev: 'dev-1',
        iss: 'https://api.sacdia.app',
        aud: 'sacdia:device',
      });
      expect(typeof payload.aud).toBe('string');
      expect(payload.email).toBeUndefined();
      expect(payload.mfa_pending).toBeUndefined();
      // Two tokens signed in the same second are different strings.
      const again = service.signDeviceJwt({
        dependentUserId: 'child-1',
        sessionId: 'sid-1',
        linkedDeviceId: 'dev-1',
      });
      expect(again).not.toBe(token);
      // 1 hour, not the module default of 8.
      expect(payload.exp - payload.iat).toBe(3600);
    });
  });

  describe('createSession duration', () => {
    it('defaults to 7 days and honors durationMs and a transaction client', async () => {
      const { svc } = buildService();
      mockSessionCreate.mockResolvedValue(mockDbSession);

      await svc.createSession('user-uuid-123');
      const sevenDays = mockSessionCreate.mock.calls[0][0].data.expiresAt;
      expect(
        Math.abs(sevenDays.getTime() - (Date.now() + 7 * 86_400_000)),
      ).toBeLessThan(5_000);

      const txCreate = jest.fn().mockResolvedValue(mockDbSession);
      await svc.createSession('user-uuid-123', undefined, {
        durationMs: 30 * 86_400_000,
        tx: { session: { create: txCreate } } as never,
      });
      const thirtyDays = txCreate.mock.calls[0][0].data.expiresAt;
      expect(
        Math.abs(thirtyDays.getTime() - (Date.now() + 30 * 86_400_000)),
      ).toBeLessThan(5_000);
      // The default client is untouched when a transaction is given.
      expect(mockSessionCreate).toHaveBeenCalledTimes(1);
    });
  });

  describe('getSessionOwnerId (read-only: the refresh decides BEFORE it slides)', () => {
    it('returns the owner of a live session and writes nothing', async () => {
      const { svc } = buildService();
      mockSessionFindFirst.mockResolvedValue({ userId: 'user-uuid-123' });

      await expect(
        svc.getSessionOwnerId('raw-opaque-session-token'),
      ).resolves.toBe('user-uuid-123');

      expect(mockSessionFindFirst).toHaveBeenCalledWith({
        where: {
          OR: [
            { token: 'raw-opaque-session-token' },
            { previousToken: 'raw-opaque-session-token' },
          ],
          expiresAt: { gt: expect.any(Date) },
        },
        select: { userId: true },
      });
      expect(mockQueryRaw).not.toHaveBeenCalled();
      expect(mockSessionUpdate).not.toHaveBeenCalled();
      expect(mockSessionDeleteMany).not.toHaveBeenCalled();
    });

    it('returns null for an unknown or expired token', async () => {
      const { svc } = buildService();
      mockSessionFindFirst.mockResolvedValue(null);

      await expect(svc.getSessionOwnerId('nope')).resolves.toBeNull();
      expect(mockSessionDeleteMany).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // resetPasswordForEmail
  // ---------------------------------------------------------------------------

  describe('resetPasswordForEmail', () => {
    beforeEach(() => {
      process.env.EMAIL_ENABLED = 'true';
      process.env.ADMIN_PANEL_URL = 'https://admin.example.com/';
    });

    afterEach(() => {
      delete process.env.EMAIL_ENABLED;
      delete process.env.ADMIN_PANEL_URL;
    });

    it('emails an https link to the admin reset page, not a deep link', async () => {
      const { svc } = buildService();

      mockUsersFindUnique.mockResolvedValue(mockDbUser);
      mockVerificationDeleteMany.mockResolvedValue({ count: 0 });
      mockVerificationCreate.mockResolvedValue({});

      await svc.resetPasswordForEmail('test@example.com');

      const token = (
        mockVerificationCreate.mock.calls[0][0] as { data: { value: string } }
      ).data.value;
      expect(mockEmailService.sendPasswordReset).toHaveBeenCalledWith({
        email: 'test@example.com',
        resetUrl: `https://admin.example.com/reset-password?token=${encodeURIComponent(token)}`,
      });
    });

    it('fails with 503 and creates no token when ADMIN_PANEL_URL is missing', async () => {
      delete process.env.ADMIN_PANEL_URL;
      const { svc } = buildService();

      await expect(
        svc.resetPasswordForEmail('test@example.com'),
      ).rejects.toThrow(ServiceUnavailableException);
      expect(mockVerificationCreate).not.toHaveBeenCalled();
    });

    it('should create a verification token when email exists', async () => {
      const { svc } = buildService();

      mockUsersFindUnique.mockResolvedValue(mockDbUser);
      mockVerificationDeleteMany.mockResolvedValue({ count: 0 });
      mockVerificationCreate.mockResolvedValue({});

      await expect(
        svc.resetPasswordForEmail('test@example.com'),
      ).resolves.toBeUndefined();

      expect(mockVerificationDeleteMany).toHaveBeenCalledWith({
        where: { identifier: 'password-reset:test@example.com' },
      });
      expect(mockVerificationCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            identifier: 'password-reset:test@example.com',
            value: expect.any(String),
            expiresAt: expect.any(Date),
          }),
        }),
      );
    });

    it('looks up and keys the reset token by the lowercased email', async () => {
      const { svc } = buildService();

      mockUsersFindUnique.mockResolvedValue(mockDbUser);
      mockVerificationDeleteMany.mockResolvedValue({ count: 0 });
      mockVerificationCreate.mockResolvedValue({});

      await svc.resetPasswordForEmail('Test@Example.COM');

      expect(mockUsersFindUnique).toHaveBeenCalledWith({
        where: { email: 'test@example.com' },
      });
      expect(mockVerificationDeleteMany).toHaveBeenCalledWith({
        where: { identifier: 'password-reset:test@example.com' },
      });
    });

    it('should complete silently for unknown emails (enumeration-safe)', async () => {
      const { svc } = buildService();

      mockUsersFindUnique.mockResolvedValue(null);

      await expect(
        svc.resetPasswordForEmail('unknown@example.com'),
      ).resolves.toBeUndefined();

      expect(mockVerificationCreate).not.toHaveBeenCalled();
    });

    it('should throw ServiceUnavailableException when EMAIL_ENABLED is not set', async () => {
      delete process.env.EMAIL_ENABLED;
      const { svc } = buildService();

      await expect(
        svc.resetPasswordForEmail('test@example.com'),
      ).rejects.toThrow(ServiceUnavailableException);

      expect(mockVerificationCreate).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // resetPasswordWithToken
  // ---------------------------------------------------------------------------

  describe('resetPasswordWithToken', () => {
    const resetToken = 'reset-token-abc';
    const resetIdentifier = 'password-reset:test@example.com';
    const futureDate = new Date(Date.now() + 60 * 60 * 1000);

    beforeEach(() => {
      mockTransaction.mockImplementation(async (ops: Promise<unknown>[]) =>
        Promise.all(ops),
      );
    });

    it('should update the credential hash and consume all reset tokens', async () => {
      const { svc } = buildService();

      mockVerificationFindFirst.mockResolvedValue({
        id: 'verification-reset-1',
        identifier: resetIdentifier,
        value: resetToken,
        expiresAt: futureDate,
      });
      mockUsersFindUnique.mockResolvedValue(mockDbUser);
      mockAccountFindFirst.mockResolvedValue(mockDbAccount);
      mockAccountUpdate.mockResolvedValue({});
      mockVerificationDeleteMany.mockResolvedValue({ count: 1 });

      await expect(
        svc.resetPasswordWithToken(resetToken, 'NewPassword123!'),
      ).resolves.toEqual({ userId: 'user-uuid-123' });

      expect(mockVerificationFindFirst).toHaveBeenCalledWith({
        where: {
          value: resetToken,
          identifier: { startsWith: 'password-reset:' },
        },
      });
      expect(mockAccountUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: mockDbAccount.id },
          data: expect.objectContaining({
            password: expect.stringMatching(/^\$2[ab]\$12\$/),
          }),
        }),
      );
      expect(mockVerificationDeleteMany).toHaveBeenCalledWith({
        where: { identifier: resetIdentifier },
      });
    });

    it('should reject an unknown token', async () => {
      const { svc } = buildService();

      mockVerificationFindFirst.mockResolvedValue(null);

      await expect(
        svc.resetPasswordWithToken('missing-token', 'NewPassword123!'),
      ).rejects.toMatchObject({
        code: ErrorCode.AUTH_PASSWORD_RESET_TOKEN_INVALID,
      });
      expect(mockAccountUpdate).not.toHaveBeenCalled();
    });

    it('should delete and reject an expired token', async () => {
      const { svc } = buildService();

      mockVerificationFindFirst.mockResolvedValue({
        id: 'verification-reset-expired',
        identifier: resetIdentifier,
        value: resetToken,
        expiresAt: new Date(Date.now() - 1000),
      });
      mockVerificationDelete.mockResolvedValue({});

      await expect(
        svc.resetPasswordWithToken(resetToken, 'NewPassword123!'),
      ).rejects.toMatchObject({
        code: ErrorCode.AUTH_PASSWORD_RESET_TOKEN_EXPIRED,
      });
      expect(mockVerificationDelete).toHaveBeenCalledWith({
        where: { id: 'verification-reset-expired' },
      });
      expect(mockAccountUpdate).not.toHaveBeenCalled();
    });

    it('should fail closed for OAuth-only users without creating a credential', async () => {
      const { svc } = buildService();

      mockVerificationFindFirst.mockResolvedValue({
        id: 'verification-reset-1',
        identifier: resetIdentifier,
        value: resetToken,
        expiresAt: futureDate,
      });
      mockUsersFindUnique.mockResolvedValue(mockDbUser);
      mockAccountFindFirst.mockResolvedValue(null);
      mockVerificationDeleteMany.mockResolvedValue({ count: 1 });

      await expect(
        svc.resetPasswordWithToken(resetToken, 'NewPassword123!'),
      ).rejects.toMatchObject({
        code: ErrorCode.AUTH_PASSWORD_RESET_TOKEN_INVALID,
      });
      expect(mockAccountCreate).not.toHaveBeenCalled();
      expect(mockAccountUpdate).not.toHaveBeenCalled();
      expect(mockVerificationDeleteMany).toHaveBeenCalledWith({
        where: { identifier: resetIdentifier },
      });
    });
  });

  // ---------------------------------------------------------------------------
  // admin invitation (7-day token, accept, activation)
  // ---------------------------------------------------------------------------

  describe('admin invitation', () => {
    const USER_ID = 'user-uuid-123';
    const INVITATION_ID = `admin-invitation:${USER_ID}`;
    const DAY_MS = 24 * 60 * 60 * 1000;

    type Row = {
      id: string;
      identifier: string;
      value: string;
      expiresAt: Date;
      createdAt: Date;
    };
    let store: Row[];

    /** In-memory `verification` table so token lifecycles are real. */
    function installVerificationStore() {
      store = [];
      mockVerificationCreate.mockImplementation(
        async ({ data }: { data: Omit<Row, 'createdAt'> }) => {
          store.push({ ...data, createdAt: new Date() });
          return data;
        },
      );
      mockVerificationDeleteMany.mockImplementation(
        async ({ where }: { where: { identifier: string } }) => {
          const before = store.length;
          store = store.filter((r) => r.identifier !== where.identifier);
          return { count: before - store.length };
        },
      );
      mockVerificationDelete.mockImplementation(
        async ({ where }: { where: { id: string } }) => {
          store = store.filter((r) => r.id !== where.id);
          return {};
        },
      );
      mockVerificationFindFirst.mockImplementation(
        async ({
          where,
        }: {
          where: {
            value?: string;
            identifier?: string | { startsWith: string };
          };
        }) => {
          const found = store.filter((r) => {
            if (where.value !== undefined && r.value !== where.value) {
              return false;
            }
            const id = where.identifier;
            if (typeof id === 'string') return r.identifier === id;
            if (id) return r.identifier.startsWith(id.startsWith);
            return true;
          });
          return found.length ? found[found.length - 1] : null;
        },
      );
    }

    const tokenOfLastEmail = (): string => {
      const call = mockEmailService.sendInvitation.mock.calls.at(-1)![0] as {
        invitationUrl: string;
      };
      return new URL(call.invitationUrl).searchParams.get('token')!;
    };

    beforeEach(() => {
      process.env.EMAIL_ENABLED = 'true';
      process.env.ADMIN_PANEL_URL = 'https://admin.example.com/';
      installVerificationStore();
      mockTransaction.mockImplementation(async (ops: Promise<unknown>[]) =>
        Promise.all(ops),
      );
      mockUsersFindUnique.mockResolvedValue(mockDbUser);
      mockAccountFindFirst.mockResolvedValue(mockDbAccount);
      mockAccountUpdate.mockResolvedValue({});
      mockUsersUpdate.mockResolvedValue({});
      mockEmailService.sendInvitation.mockResolvedValue(undefined);
    });

    afterEach(() => {
      delete process.env.EMAIL_ENABLED;
      delete process.env.ADMIN_PANEL_URL;
      mockVerificationCreate.mockReset();
      mockVerificationDelete.mockReset();
      mockVerificationDeleteMany.mockReset();
      mockTransaction.mockReset();
      mockUsersFindUnique.mockReset();
      mockAccountFindFirst.mockReset();
    });

    describe('sendInvitation', () => {
      it('stores a 7-day token under admin-invitation:{userId} (S3.2/S3.3 window)', async () => {
        const { svc } = buildService();

        const { expiresAt } = await svc.sendInvitation(USER_ID);

        expect(store).toHaveLength(1);
        expect(store[0].identifier).toBe(INVITATION_ID);
        const ttl = expiresAt.getTime() - Date.now();
        expect(ttl).toBeGreaterThan(7 * DAY_MS - 5_000);
        expect(ttl).toBeLessThanOrEqual(7 * DAY_MS);
        expect(store[0].expiresAt).toEqual(expiresAt);
      });

      it('keeps the password-reset token at 1 hour (R3.4)', async () => {
        const { svc } = buildService();

        await svc.resetPasswordForEmail('test@example.com');

        const reset = store.find(
          (r) => r.identifier === 'password-reset:test@example.com',
        )!;
        const ttl = reset.expiresAt.getTime() - Date.now();
        expect(ttl).toBeLessThanOrEqual(60 * 60 * 1000);
        expect(ttl).toBeGreaterThan(60 * 60 * 1000 - 5_000);
      });

      it('emails the invitation link with mode=invitation, never the reset email', async () => {
        const { svc } = buildService();

        await svc.sendInvitation(USER_ID);

        const token = store[0].value;
        expect(mockEmailService.sendInvitation).toHaveBeenCalledWith({
          email: 'test@example.com',
          invitationUrl: `https://admin.example.com/reset-password?token=${encodeURIComponent(token)}&mode=invitation`,
        });
        expect(mockEmailService.sendPasswordReset).not.toHaveBeenCalled();
      });

      it('never logs the token or the link', async () => {
        const { svc } = buildService();
        const spies = [
          jest.spyOn(Logger.prototype, 'log'),
          jest.spyOn(Logger.prototype, 'warn'),
          jest.spyOn(Logger.prototype, 'error'),
        ];

        await svc.sendInvitation(USER_ID);

        const logged = spies
          .flatMap((s) => s.mock.calls)
          .map((c) => String(c[0]))
          .join('\n');
        expect(logged).not.toContain(store[0].value);
        expect(logged).not.toContain('mode=invitation');
        spies.forEach((s) => s.mockRestore());
      });

      it('resend A -> B invalidates A and B works (S3.5)', async () => {
        const { svc } = buildService();

        await svc.sendInvitation(USER_ID);
        const tokenA = tokenOfLastEmail();
        await svc.sendInvitation(USER_ID);
        const tokenB = tokenOfLastEmail();

        expect(tokenA).not.toBe(tokenB);
        expect(
          store.filter((r) => r.identifier === INVITATION_ID),
        ).toHaveLength(1);
        await expect(
          svc.acceptInvitationWithToken(tokenA, 'NewPassword123!'),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_INVITATION_TOKEN_INVALID,
        });
        await expect(
          svc.acceptInvitationWithToken(tokenB, 'NewPassword123!'),
        ).resolves.toEqual({ userId: USER_ID });
      });

      it('throws 503 BEFORE persisting or deleting anything when EMAIL_ENABLED is off (S3.9)', async () => {
        const { svc } = buildService();
        await svc.sendInvitation(USER_ID);
        const previous = tokenOfLastEmail();
        const snapshot = JSON.stringify(store);
        jest.clearAllMocks();
        mockUsersFindUnique.mockResolvedValue(mockDbUser);
        delete process.env.EMAIL_ENABLED;

        await expect(svc.sendInvitation(USER_ID)).rejects.toThrow(
          ServiceUnavailableException,
        );

        expect(mockUsersFindUnique).not.toHaveBeenCalled();
        expect(mockTransaction).not.toHaveBeenCalled();
        expect(mockVerificationCreate).not.toHaveBeenCalled();
        expect(mockVerificationDeleteMany).not.toHaveBeenCalled();
        expect(mockEmailService.sendInvitation).not.toHaveBeenCalled();
        expect(JSON.stringify(store)).toBe(snapshot);
        // The earlier invitation is still usable.
        mockTransaction.mockImplementation(async (ops: Promise<unknown>[]) =>
          Promise.all(ops),
        );
        await expect(
          svc.acceptInvitationWithToken(previous, 'NewPassword123!'),
        ).resolves.toEqual({ userId: USER_ID });
      });

      it('throws 503 and persists nothing when ADMIN_PANEL_URL is missing', async () => {
        delete process.env.ADMIN_PANEL_URL;
        const { svc } = buildService();

        await expect(svc.sendInvitation(USER_ID)).rejects.toThrow(
          ServiceUnavailableException,
        );

        expect(mockTransaction).not.toHaveBeenCalled();
        expect(mockVerificationCreate).not.toHaveBeenCalled();
        expect(mockVerificationDeleteMany).not.toHaveBeenCalled();
        expect(store).toHaveLength(0);
      });

      it('rejects an unknown user without touching the token table', async () => {
        mockUsersFindUnique.mockResolvedValue(null);
        const { svc } = buildService();

        await expect(svc.sendInvitation(USER_ID)).rejects.toMatchObject({
          code: ErrorCode.USER_NOT_FOUND,
        });
        expect(mockTransaction).not.toHaveBeenCalled();
      });

      it('refuses a deactivated user before any write and keeps the previous token', async () => {
        const { svc } = buildService();
        await svc.sendInvitation(USER_ID);
        const snapshot = JSON.stringify(store);
        mockTransaction.mockClear();
        mockVerificationCreate.mockClear();
        mockVerificationDeleteMany.mockClear();
        mockEmailService.sendInvitation.mockClear();
        mockUsersFindUnique.mockResolvedValue({ ...mockDbUser, active: false });

        await expect(svc.sendInvitation(USER_ID)).rejects.toMatchObject({
          code: ErrorCode.USER_NOT_FOUND,
        });

        expect(mockTransaction).not.toHaveBeenCalled();
        expect(mockVerificationCreate).not.toHaveBeenCalled();
        expect(mockVerificationDeleteMany).not.toHaveBeenCalled();
        expect(mockEmailService.sendInvitation).not.toHaveBeenCalled();
        expect(JSON.stringify(store)).toBe(snapshot);
      });

      it('invitation and forgot-password tokens do not invalidate each other (S3.12)', async () => {
        const { svc } = buildService();

        await svc.sendInvitation(USER_ID);
        await svc.resetPasswordForEmail('test@example.com');
        expect(store.map((r) => r.identifier).sort()).toEqual(
          [INVITATION_ID, 'password-reset:test@example.com'].sort(),
        );

        await svc.sendInvitation(USER_ID);
        expect(store.map((r) => r.identifier).sort()).toEqual(
          [INVITATION_ID, 'password-reset:test@example.com'].sort(),
        );
      });
    });

    describe('acceptInvitationWithToken', () => {
      it('sets the password, verifies the email and deletes the token in one transaction (S3.1)', async () => {
        const { svc } = buildService();
        await svc.sendInvitation(USER_ID);
        const token = tokenOfLastEmail();
        mockTransaction.mockClear();

        await expect(
          svc.acceptInvitationWithToken(token, 'NewPassword123!'),
        ).resolves.toEqual({ userId: USER_ID });

        expect(mockTransaction).toHaveBeenCalledTimes(1);
        expect(mockTransaction.mock.calls[0][0]).toHaveLength(3);
        expect(mockAccountUpdate).toHaveBeenCalledWith({
          where: { id: mockDbAccount.id },
          data: { password: expect.stringMatching(/^\$2[ab]\$12\$/) },
        });
        expect(mockUsersUpdate).toHaveBeenCalledWith({
          where: { user_id: USER_ID },
          data: { email_verified: true },
        });
        expect(store).toHaveLength(0);
      });

      it('rejects a consumed token (S3.4)', async () => {
        const { svc } = buildService();
        await svc.sendInvitation(USER_ID);
        const token = tokenOfLastEmail();
        await svc.acceptInvitationWithToken(token, 'NewPassword123!');

        await expect(
          svc.acceptInvitationWithToken(token, 'OtherPassword123!'),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_INVITATION_TOKEN_INVALID,
        });
      });

      it('accepts right before the 7th day ends and rejects from day 8 (S3.2/S3.3)', async () => {
        const { svc } = buildService();
        store.push({
          id: 'day7',
          identifier: INVITATION_ID,
          value: 'day-7-token',
          expiresAt: new Date(Date.now() + 60_000),
          createdAt: new Date(Date.now() - 7 * DAY_MS + 60_000),
        });
        await expect(
          svc.acceptInvitationWithToken('day-7-token', 'NewPassword123!'),
        ).resolves.toEqual({ userId: USER_ID });

        store.push({
          id: 'day8',
          identifier: INVITATION_ID,
          value: 'day-8-token',
          expiresAt: new Date(Date.now() - 1_000),
          createdAt: new Date(Date.now() - 8 * DAY_MS),
        });
        mockAccountUpdate.mockClear();
        await expect(
          svc.acceptInvitationWithToken('day-8-token', 'NewPassword123!'),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_INVITATION_TOKEN_EXPIRED,
        });
        expect(mockAccountUpdate).not.toHaveBeenCalled();
        expect(mockUsersUpdate).toHaveBeenCalledTimes(1); // only day 7
        expect(store).toHaveLength(0);
      });

      it('does not consume a password-reset token', async () => {
        const { svc } = buildService();
        store.push({
          id: 'r1',
          identifier: 'password-reset:test@example.com',
          value: 'reset-token',
          expiresAt: new Date(Date.now() + 60_000),
          createdAt: new Date(),
        });

        await expect(
          svc.acceptInvitationWithToken('reset-token', 'NewPassword123!'),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_INVITATION_TOKEN_INVALID,
        });
        expect(mockUsersUpdate).not.toHaveBeenCalled();
        expect(store).toHaveLength(1);
      });

      it('rejects a deactivated user as an invalid token and changes nothing (no password, no email_verified, token kept)', async () => {
        const { svc } = buildService();
        await svc.sendInvitation(USER_ID);
        const token = tokenOfLastEmail();
        const snapshot = JSON.stringify(store);
        mockTransaction.mockClear();
        mockUsersFindUnique.mockResolvedValue({ ...mockDbUser, active: false });

        await expect(
          svc.acceptInvitationWithToken(token, 'NewPassword123!'),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_INVITATION_TOKEN_INVALID,
        });

        expect(mockTransaction).not.toHaveBeenCalled();
        expect(mockAccountUpdate).not.toHaveBeenCalled();
        expect(mockUsersUpdate).not.toHaveBeenCalled();
        expect(JSON.stringify(store)).toBe(snapshot);
      });

      it('fails closed when the user has no credential account', async () => {
        const { svc } = buildService();
        await svc.sendInvitation(USER_ID);
        const token = tokenOfLastEmail();
        mockAccountFindFirst.mockResolvedValue(null);

        await expect(
          svc.acceptInvitationWithToken(token, 'NewPassword123!'),
        ).rejects.toMatchObject({
          code: ErrorCode.AUTH_INVITATION_TOKEN_INVALID,
        });
        expect(mockAccountCreate).not.toHaveBeenCalled();
        expect(mockUsersUpdate).not.toHaveBeenCalled();
      });
    });

    describe('isAccountActivated', () => {
      it('is true when the email is verified', async () => {
        mockUsersFindUnique.mockResolvedValue({
          ...mockDbUser,
          email_verified: true,
        });
        const { svc } = buildService();

        await expect(svc.isAccountActivated(USER_ID)).resolves.toBe(true);
      });

      it('is true for an unverified user with a social (non-credential) account', async () => {
        mockAccountFindFirst.mockResolvedValue({
          id: 'acc-google',
          providerId: 'google',
        });
        const { svc } = buildService();

        await expect(svc.isAccountActivated(USER_ID)).resolves.toBe(true);
        expect(mockAccountFindFirst).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { userId: USER_ID, providerId: { not: 'credential' } },
          }),
        );
      });

      it('is false for credential-only and unverified, also after an admin set the password', async () => {
        mockAccountFindFirst.mockResolvedValue(null); // no social row
        const { svc } = buildService();

        await expect(svc.isAccountActivated(USER_ID)).resolves.toBe(false);

        // POST /admin/users/:id/password only updates the credential hash.
        mockAccountFindFirst.mockResolvedValueOnce(mockDbAccount);
        await svc.updatePasswordById(USER_ID, 'AdminChosen123!');
        expect(mockAccountUpdate).toHaveBeenCalled();
        mockAccountFindFirst.mockResolvedValue(null);
        await expect(svc.isAccountActivated(USER_ID)).resolves.toBe(false);
      });

      it('is false for an unknown user', async () => {
        mockUsersFindUnique.mockResolvedValue(null);
        const { svc } = buildService();

        await expect(svc.isAccountActivated(USER_ID)).resolves.toBe(false);
      });
    });

    describe('getInvitationIssuedAt', () => {
      it('returns the token creation time, or null when none exists', async () => {
        const { svc } = buildService();
        await expect(svc.getInvitationIssuedAt(USER_ID)).resolves.toBeNull();

        await svc.sendInvitation(USER_ID);
        const issued = await svc.getInvitationIssuedAt(USER_ID);
        expect(issued).toBeInstanceOf(Date);
        expect(Date.now() - issued!.getTime()).toBeLessThan(5_000);
      });
    });
  });

  // ---------------------------------------------------------------------------
  // updatePasswordById
  // ---------------------------------------------------------------------------

  describe('updatePasswordById', () => {
    it('should update the hashed password on the credential account', async () => {
      const { svc } = buildService();

      mockAccountFindFirst.mockResolvedValue(mockDbAccount);
      mockAccountUpdate.mockResolvedValue({});

      await expect(
        svc.updatePasswordById('user-uuid-123', 'NewPassword123!'),
      ).resolves.toBeUndefined();

      expect(mockAccountUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: mockDbAccount.id },
          data: expect.objectContaining({
            password: expect.stringMatching(/^\$2[ab]\$12\$/),
          }),
        }),
      );
    });

    it('should throw NotFoundException when no credential account exists', async () => {
      const { svc } = buildService();

      mockAccountFindFirst.mockResolvedValue(null);

      await expect(
        svc.updatePasswordById('user-uuid-123', 'NewPassword123!'),
      ).rejects.toMatchObject({ code: ErrorCode.USER_NOT_FOUND });
    });
  });

  describe('updateOwnPassword', () => {
    it('should reject when current password is wrong', async () => {
      const { svc } = buildService();
      const bcrypt = require('@node-rs/bcrypt');
      const realHash = await bcrypt.hash('CorrectPassword123!', { cost: 12 });

      mockAccountFindFirst.mockResolvedValue({
        ...mockDbAccount,
        password: realHash,
      });

      await expect(
        svc.updateOwnPassword(
          'user-uuid-123',
          'WrongPassword123!',
          'NewPassword123!',
        ),
      ).rejects.toMatchObject({ code: ErrorCode.AUTH_INVALID_PASSWORD });
      expect(mockAccountUpdate).not.toHaveBeenCalled();
    });

    it('should update hash when current password is correct', async () => {
      const { svc } = buildService();
      const bcrypt = require('@node-rs/bcrypt');
      const realHash = await bcrypt.hash('CurrentPassword123!', { cost: 12 });

      mockAccountFindFirst.mockResolvedValue({
        ...mockDbAccount,
        password: realHash,
      });
      mockAccountUpdate.mockResolvedValue({});

      await expect(
        svc.updateOwnPassword(
          'user-uuid-123',
          'CurrentPassword123!',
          'NewPassword123!',
        ),
      ).resolves.toBeUndefined();

      expect(mockAccountUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: mockDbAccount.id },
          data: expect.objectContaining({
            password: expect.stringMatching(/^\$2[ab]\$12\$/),
          }),
        }),
      );
    });
  });
});
