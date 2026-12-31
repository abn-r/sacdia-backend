import { CallHandler, ExecutionContext, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { lastValueFrom, of, throwError } from 'rxjs';
import { AppException } from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { AuditOptions } from '../common/decorators/audit.decorator';
import { AuditLogsService } from './audit-logs.service';
import {
  getAuditContext,
  markExplicitAuditRecorded,
  setAuditClubId,
  runWithAuditContext,
} from './audit-request-context';
import { HttpAuditInterceptor } from './http-audit.interceptor';

describe('HttpAuditInterceptor', () => {
  let interceptor: HttpAuditInterceptor;
  let recordEvent: jest.Mock;
  let auditOptions: AuditOptions | undefined;

  const makeContext = (request: Record<string, unknown>) =>
    ({
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => ({ statusCode: 201 }),
      }),
      getHandler: () => ({}),
      getClass: () => ({}),
    }) as unknown as ExecutionContext;

  const makeRequest = (overrides: Record<string, unknown> = {}) => ({
    method: 'POST',
    url: '/api/v1/clubs/42/members',
    headers: { 'user-agent': 'jest' },
    params: { clubId: '42' },
    user: { user_id: 'user-uuid' },
    ip: '10.0.0.1',
    ...overrides,
  });

  const next: CallHandler = { handle: () => of({ ok: true }) };
  const failingNext = (error: Error): CallHandler => ({
    handle: () => throwError(() => error),
  });

  const runInterceptor = async (
    request: Record<string, unknown>,
    handler: CallHandler = next,
  ) => {
    await lastValueFrom(interceptor.intercept(makeContext(request), handler), {
      defaultValue: undefined,
    }).catch(() => undefined);
    // recordEvent is fire-and-forget; flush the microtask queue.
    await new Promise(process.nextTick);
  };

  beforeEach(() => {
    recordEvent = jest.fn().mockResolvedValue(undefined);
    auditOptions = undefined;
    const reflector = {
      getAllAndOverride: jest.fn(() => auditOptions),
    } as unknown as Reflector;
    interceptor = new HttpAuditInterceptor(reflector, {
      recordEvent,
    } as unknown as AuditLogsService);
  });

  it('does not store a section id as the club', async () => {
    auditOptions = { clubParamIsSection: true };

    await runInterceptor(makeRequest());

    expect(recordEvent.mock.calls[0][0].club_id).toBeUndefined();
  });

  it('stores the club reported by the service', async () => {
    auditOptions = { clubParamIsSection: true };
    const resolving: CallHandler = {
      handle: () => {
        setAuditClubId(9);
        return of({ ok: true });
      },
    };

    await runWithAuditContext(() => runInterceptor(makeRequest(), resolving));

    expect(recordEvent.mock.calls[0][0].club_id).toBe(9);
  });

  it('persists a POST with fields derived from the route', async () => {
    await runInterceptor(makeRequest());

    expect(recordEvent).toHaveBeenCalledTimes(1);
    expect(recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        entity_type: 'clubs',
        entity_id: '42',
        action: 'CREATED',
        club_id: 42,
        actor_user_id: 'user-uuid',
        actor_kind: 'user',
        result: 'succeeded',
        source: 'http',
        summary: 'POST /api/v1/clubs/42/members',
        request_context: expect.objectContaining({
          method: 'POST',
          path: '/api/v1/clubs/42/members',
          status_code: 201,
          ip: '10.0.0.1',
        }),
      }),
    );
  });

  it('maps PUT/PATCH/DELETE to UPDATED/UPDATED/DELETED', async () => {
    for (const [method, action] of [
      ['PUT', 'UPDATED'],
      ['PATCH', 'UPDATED'],
      ['DELETE', 'DELETED'],
    ] as const) {
      recordEvent.mockClear();
      await runInterceptor(makeRequest({ method }));
      expect(recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({ action }),
      );
    }
  });

  it('never persists GET requests', async () => {
    await runInterceptor(makeRequest({ method: 'GET' }));
    expect(recordEvent).not.toHaveBeenCalled();
  });

  it('skips endpoints marked @Audit({ skip: true })', async () => {
    auditOptions = { skip: true };
    await runInterceptor(makeRequest());
    expect(recordEvent).not.toHaveBeenCalled();
  });

  it('applies entityType/action overrides from @Audit', async () => {
    auditOptions = { entityType: 'club_members', action: 'APPROVED' };
    await runInterceptor(makeRequest());
    expect(recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        entity_type: 'club_members',
        action: 'APPROVED',
      }),
    );
  });

  it('skips excluded routes (health, auth/refresh)', async () => {
    await runInterceptor(
      makeRequest({ url: '/api/v1/auth/refresh', params: {} }),
    );
    await runInterceptor(makeRequest({ url: '/api/v1/health', params: {} }));
    expect(recordEvent).not.toHaveBeenCalled();
  });

  describe('request log line (AuditLog context)', () => {
    let logSpy: jest.SpyInstance;
    let warnSpy: jest.SpyInstance;

    beforeEach(() => {
      const logger = (interceptor as unknown as { logger: Logger }).logger;
      logSpy = jest.spyOn(logger, 'log').mockImplementation(() => undefined);
      warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    });

    it.each(['/api/v1/health', '/health'])(
      'does not log successful health probes (%s)',
      async (url) => {
        await runInterceptor(makeRequest({ method: 'GET', url, params: {} }));
        expect(logSpy).not.toHaveBeenCalled();
        expect(warnSpy).not.toHaveBeenCalled();
      },
    );

    it('still logs failed health probes', async () => {
      await runInterceptor(
        makeRequest({ method: 'GET', url: '/api/v1/health', params: {} }),
        failingNext(new Error('boom')),
      );
      expect(warnSpy).toHaveBeenCalledTimes(1);
    });

    it('keeps logging /api/v1/health/details', async () => {
      await runInterceptor(
        makeRequest({
          method: 'GET',
          url: '/api/v1/health/details',
          params: {},
        }),
      );
      expect(logSpy).toHaveBeenCalledTimes(1);
    });

    it('keeps logging other routes', async () => {
      await runInterceptor(
        makeRequest({ method: 'GET', url: '/api/v1/users/me', params: {} }),
      );
      expect(logSpy).toHaveBeenCalledTimes(1);
    });
  });

  it('records failures with result=failed and the HTTP status', async () => {
    const error = new AppException(ErrorCode.AUDIT_WRITE_FAILED, 503);
    await runInterceptor(makeRequest(), failingNext(error));

    expect(recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        result: 'failed',
        request_context: expect.objectContaining({ status_code: 503 }),
      }),
    );
  });

  it('records anonymous mutations without an actor', async () => {
    await runInterceptor(makeRequest({ user: undefined }));
    expect(recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_user_id: undefined,
        actor_kind: 'anonymous',
      }),
    );
  });

  it('uses the deepest id-like route param as entity_id', async () => {
    await runInterceptor(
      makeRequest({
        url: '/api/v1/clubs/42/members/77',
        params: { clubId: '42', memberId: '77' },
      }),
    );
    expect(recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({ entity_id: '77', club_id: 42 }),
    );
  });

  it('skips the generic row when an explicit audit was recorded (dedup)', async () => {
    await runWithAuditContext(async () => {
      markExplicitAuditRecorded();
      await runInterceptor(makeRequest());
    });
    expect(recordEvent).not.toHaveBeenCalled();
  });

  it('records Express req.ip and ignores spoofed forwarded headers', async () => {
    await runInterceptor(
      makeRequest({
        ip: '203.0.113.45',
        headers: {
          'user-agent': 'jest',
          'x-forwarded-for': '198.51.100.1, 203.0.113.45',
          'x-real-ip': '198.51.100.9',
        },
      }),
    );

    expect(recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        request_context: expect.objectContaining({ ip: '203.0.113.45' }),
      }),
    );
  });

  it('falls back to the socket address when req.ip is missing', async () => {
    await runInterceptor(
      makeRequest({
        ip: undefined,
        socket: { remoteAddress: '198.51.100.21' },
      }),
    );

    expect(recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        request_context: expect.objectContaining({ ip: '198.51.100.21' }),
      }),
    );
  });

  it('keeps long route names readable and hides long tokens', async () => {
    await runInterceptor(
      makeRequest({
        method: 'DELETE',
        url: '/api/v1/camporee-event-judge-assignments/7',
        params: { id: '7' },
      }),
    );
    await runInterceptor(
      makeRequest({
        method: 'DELETE',
        url: '/api/v1/fcm-tokens/dGhpc19pc19hX3NlY3JldF90b2tlbl8xMjM',
        params: {},
      }),
    );

    expect(recordEvent.mock.calls[0][0].summary).toBe(
      'DELETE /api/v1/camporee-event-judge-assignments/7',
    );
    expect(recordEvent.mock.calls[1][0].summary).toBe(
      'DELETE /api/v1/fcm-tokens/[REDACTED]',
    );
  });

  it('propagates the request correlation id', async () => {
    const id = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    await runWithAuditContext(async () => {
      await runInterceptor(makeRequest());
    }, id);
    expect(recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({ correlation_id: id }),
    );
  });

  describe('acting for a dependent', () => {
    const actingFor = {
      actorUserId: 'guardian-1',
      subjectUserId: 'dependent-1',
      guardianshipId: 'gs-1',
      kind: 'guardian_acting' as const,
    };
    const actingRequest = () =>
      makeRequest({
        method: 'PATCH',
        url: '/api/v1/users/dependent-1',
        params: { userId: 'dependent-1' },
        user: {
          user_id: 'dependent-1',
          sub: 'dependent-1',
          actor_sub: 'guardian-1',
          acting_for: true,
        },
      });

    it('logs the request as guardian>dependent', async () => {
      const logSpy = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined);

      await runInterceptor(actingRequest());

      expect(logSpy).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'guardian-1>dependent-1' }),
      );
      logSpy.mockRestore();
    });

    it('end to end: the persisted HTTP row is attributed to the guardian and targets the dependent', async () => {
      const create = jest.fn().mockResolvedValue({ audit_log_id: 1n });
      const realService = new AuditLogsService({
        audit_logs: { create },
      } as never);
      const reflector = {
        getAllAndOverride: jest.fn(() => undefined),
      } as unknown as Reflector;
      const realInterceptor = new HttpAuditInterceptor(reflector, realService);

      await runWithAuditContext(async () => {
        const context = getAuditContext();
        if (context) context.actingFor = actingFor;
        await lastValueFrom(
          realInterceptor.intercept(makeContext(actingRequest()), next),
          { defaultValue: undefined },
        );
        await new Promise(process.nextTick);
      });

      expect(create).toHaveBeenCalledTimes(1);
      expect(create.mock.calls[0][0].data).toMatchObject({
        source: 'http',
        actor_user_id: 'guardian-1',
        actor_kind: 'guardian_acting',
        target_user_id: 'dependent-1',
        request_context: {
          method: 'PATCH',
          acting_for: {
            guardian_user_id: 'guardian-1',
            dependent_user_id: 'dependent-1',
            guardianship_id: 'gs-1',
          },
        },
      });
    });
  });

  describe('a linked device (3b)', () => {
    const deviceRequest = () =>
      makeRequest({
        method: 'POST',
        url: '/api/v1/users/child-1/classes/3/sections/7/files',
        params: { userId: 'child-1' },
        user: {
          user_id: 'child-1',
          sub: 'child-1',
          actor_sub: 'child-1',
          acting_for: false,
          kind: 'linked_device',
          linked_device_id: 'dev-1',
        },
      });

    it('logs the request as device:<id> and never as the child id', async () => {
      const logSpy = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined);

      await runInterceptor(deviceRequest());

      expect(logSpy).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'device:dev-1' }),
      );
      expect(JSON.stringify(logSpy.mock.calls)).not.toContain('child-1"');
      logSpy.mockRestore();
    });

    it('end to end: the persisted HTTP row has actor_kind linked_device, the child as actor and the device in the request context', async () => {
      const create = jest.fn().mockResolvedValue({ audit_log_id: 1n });
      const realService = new AuditLogsService({
        audit_logs: { create },
      } as never);
      const reflector = {
        getAllAndOverride: jest.fn(() => undefined),
      } as unknown as Reflector;
      const realInterceptor = new HttpAuditInterceptor(reflector, realService);

      await runWithAuditContext(async () => {
        const context = getAuditContext();
        if (context) {
          context.actingFor = {
            actorUserId: 'child-1',
            subjectUserId: 'child-1',
            guardianshipId: 'gs-1',
            linkedDeviceId: 'dev-1',
            kind: 'linked_device',
          };
        }
        await lastValueFrom(
          realInterceptor.intercept(makeContext(deviceRequest()), next),
          { defaultValue: undefined },
        );
        await new Promise(process.nextTick);
      });

      expect(create).toHaveBeenCalledTimes(1);
      expect(create.mock.calls[0][0].data).toMatchObject({
        source: 'http',
        actor_user_id: 'child-1',
        actor_kind: 'linked_device',
        request_context: expect.objectContaining({
          method: 'POST',
          linked_device_id: 'dev-1',
        }),
      });
    });
  });
});
