import { Test } from '@nestjs/testing';
import {
  getAuditContext,
  runWithAuditContext,
} from '../audit-logs/audit-request-context';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuthAuditService } from './auth-audit.service';

describe('AuthAuditService', () => {
  let service: AuthAuditService;
  const auditLogs = { recordEvent: jest.fn() };
  const prisma = {
    users: { findUnique: jest.fn() },
    supervised_logins: { findFirst: jest.fn() },
  };
  const context = { ipAddress: '203.0.113.7', userAgent: 'SACDIA/1.2 (iOS)' };

  beforeEach(async () => {
    auditLogs.recordEvent.mockReset().mockResolvedValue(undefined);
    prisma.users.findUnique.mockReset();
    prisma.supervised_logins.findFirst.mockReset();
    const module = await Test.createTestingModule({
      providers: [
        AuthAuditService,
        { provide: AuditLogsService, useValue: auditLogs },
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    service = module.get(AuthAuditService);
  });

  describe('recordLoginSucceeded', () => {
    it('writes an explicit LOGIN attributed to the person, with the request context', async () => {
      await service.recordLoginSucceeded({
        userId: 'u1',
        roleName: 'super-admin',
        context,
        path: '/api/v1/auth/login',
        statusCode: 200,
      });

      expect(auditLogs.recordEvent).toHaveBeenCalledWith({
        entity_type: 'auth',
        entity_id: 'u1',
        action: 'LOGIN',
        actor_user_id: 'u1',
        actor_kind: 'user',
        actor_role_name: 'super-admin',
        target_user_id: 'u1',
        summary: 'POST /api/v1/auth/login',
        result: 'succeeded',
        source: 'http',
        request_context: {
          method: 'POST',
          path: '/api/v1/auth/login',
          status_code: 200,
          ip: '203.0.113.7',
          user_agent: 'SACDIA/1.2 (iOS)',
        },
      });
    });

    it('omits the role when unknown and falls back to unknown ip / agent', async () => {
      await service.recordLoginSucceeded({
        userId: 'u1',
        path: '/api/v1/auth/oauth/google/token',
        statusCode: 201,
      });

      const event = auditLogs.recordEvent.mock.calls[0][0];
      expect(event).not.toHaveProperty('actor_role_name');
      expect(event.request_context).toMatchObject({
        ip: 'unknown',
        user_agent: 'unknown',
        status_code: 201,
      });
    });

    it('flags the request as explicitly audited so the interceptor writes no second row', async () => {
      await runWithAuditContext(async () => {
        await service.recordLoginSucceeded({
          userId: 'u1',
          context,
          path: '/p',
          statusCode: 200,
        });
        expect(getAuditContext()?.explicitAuditRecorded).toBe(true);
      });
    });

    it('swallows an audit write failure and still flags the request', async () => {
      const warn = jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation();
      auditLogs.recordEvent.mockRejectedValue(new Error('db down'));

      await runWithAuditContext(async () => {
        await expect(
          service.recordLoginSucceeded({
            userId: 'u1',
            context,
            path: '/p',
            statusCode: 200,
          }),
        ).resolves.toBeUndefined();
        expect(getAuditContext()?.explicitAuditRecorded).toBe(true);
      });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('db down'));
    });
  });

  describe('recordLoginFailed', () => {
    const failed = (identifier: string) =>
      service.recordLoginFailed({
        identifier,
        context,
        path: '/api/v1/auth/login',
        statusCode: 401,
      });

    it('stores the MASKED identifier and the account as the affected person when it exists', async () => {
      prisma.users.findUnique.mockResolvedValue({ user_id: 'u-tag' });

      await failed('tomas.aguilar@correo.org');

      expect(prisma.users.findUnique).toHaveBeenCalledWith({
        where: { email: 'tomas.aguilar@correo.org' },
        select: { user_id: true },
      });
      const event = auditLogs.recordEvent.mock.calls[0][0];
      expect(event).toMatchObject({
        entity_type: 'auth',
        entity_id: '-',
        action: 'LOGIN_FAILED',
        actor_kind: 'anonymous',
        target_user_id: 'u-tag',
        result: 'failed',
        source: 'http',
      });
      expect(event).not.toHaveProperty('actor_user_id');
      expect(event.request_context).toMatchObject({
        status_code: 401,
        login_identifier: 'toma•••@correo.org',
      });
    });

    it('never stores the identifier or the password in clear', async () => {
      prisma.users.findUnique.mockResolvedValue({ user_id: 'u-tag' });

      await failed('tomas.aguilar@correo.org');

      const serialized = JSON.stringify(auditLogs.recordEvent.mock.calls[0][0]);
      expect(serialized).not.toContain('tomas.aguilar');
      expect(serialized).not.toMatch(/password/i);
    });

    it('without an account there is no affected person', async () => {
      prisma.users.findUnique.mockResolvedValue(null);

      await failed('ghost@correo.org');

      const event = auditLogs.recordEvent.mock.calls[0][0];
      expect(event).not.toHaveProperty('target_user_id');
      expect(event.request_context.login_identifier).toBe('ghos•••@correo.org');
    });

    it('resolves a login handle through supervised_logins', async () => {
      prisma.supervised_logins.findFirst.mockResolvedValue({
        user_id: 'teen-1',
      });

      await failed('Ana-7kq4m9tx');

      expect(prisma.supervised_logins.findFirst).toHaveBeenCalledWith({
        where: { login_handle: 'ana-7kq4m9tx' },
        select: { user_id: true },
      });
      expect(auditLogs.recordEvent.mock.calls[0][0]).toMatchObject({
        target_user_id: 'teen-1',
      });
    });

    it('flags the request synchronously, before any lookup completes', async () => {
      let resolveLookup: (value: unknown) => void = () => undefined;
      prisma.users.findUnique.mockReturnValue(
        new Promise((resolve) => (resolveLookup = resolve)),
      );

      await runWithAuditContext(async () => {
        const pending = failed('a@b.org');
        expect(getAuditContext()?.explicitAuditRecorded).toBe(true);
        resolveLookup(null);
        await pending;
      });
    });

    it('a failing account lookup or audit write is swallowed (login answer is unaffected)', async () => {
      const warn = jest
        .spyOn((service as any).logger, 'warn')
        .mockImplementation();
      prisma.users.findUnique.mockRejectedValue(new Error('lookup down'));
      await expect(failed('a@b.org')).resolves.toBeUndefined();
      expect(auditLogs.recordEvent).not.toHaveBeenCalled();

      prisma.users.findUnique.mockResolvedValue(null);
      auditLogs.recordEvent.mockRejectedValue(new Error('write down'));
      await expect(failed('a@b.org')).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(2);
    });
  });

  describe('recordLogout', () => {
    it('writes LOGOUT with the actor as the person', async () => {
      await service.recordLogout({
        userId: 'u1',
        context,
        path: '/api/v1/auth/logout',
        statusCode: 200,
      });

      expect(auditLogs.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          entity_type: 'auth',
          entity_id: 'u1',
          action: 'LOGOUT',
          actor_user_id: 'u1',
          actor_kind: 'user',
          result: 'succeeded',
          source: 'http',
        }),
      );
    });

    it('swallows an audit write failure', async () => {
      jest.spyOn((service as any).logger, 'warn').mockImplementation();
      auditLogs.recordEvent.mockRejectedValue(new Error('db down'));

      await expect(
        service.recordLogout({
          userId: 'u1',
          path: '/api/v1/auth/logout',
          statusCode: 200,
        }),
      ).resolves.toBeUndefined();
    });
  });
});
