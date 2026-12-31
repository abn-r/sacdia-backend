import { ClubsController } from './clubs.controller';
import { ErrorCode } from '../common/errors/error-codes';

jest.mock('../investiture-requests/investiture-pastor-eligibility', () => ({
  pastorCanAuthorize: jest.fn().mockResolvedValue(true),
}));

const ACTOR = '22222222-2222-4222-8222-222222222222';

describe('ClubsController.findAll include=signals', () => {
  const build = () => {
    const findAll = jest.fn().mockResolvedValue({ data: [], meta: {} });
    const findAllWithSignals = jest
      .fn()
      .mockResolvedValue({ data: [], meta: {} });
    const controller = new ClubsController(
      { findAll, findAllWithSignals } as never,
      {} as never,
      {} as never,
    );
    return { controller, findAll, findAllWithSignals };
  };
  const call = (
    controller: ClubsController,
    query: { scope?: string; include?: string; signal?: string },
  ) =>
    controller.findAll(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      query.scope,
      { sub: ACTOR },
      query.include,
      query.signal,
    );

  it('rejects include=signals without scope=managed with 400', async () => {
    const { controller, findAll, findAllWithSignals } = build();

    await expect(
      call(controller, { include: 'signals' }),
    ).rejects.toMatchObject({
      status: 400,
      code: ErrorCode.VALIDATION_FAILED,
    });
    expect(findAll).not.toHaveBeenCalled();
    expect(findAllWithSignals).not.toHaveBeenCalled();
  });

  it('rejects an unknown signal with 400', async () => {
    const { controller, findAllWithSignals } = build();

    await expect(
      call(controller, {
        scope: 'managed',
        include: 'signals',
        signal: 'nope',
      }),
    ).rejects.toMatchObject({ status: 400, code: ErrorCode.VALIDATION_FAILED });
    expect(findAllWithSignals).not.toHaveBeenCalled();
  });

  it('rejects an unknown include with 400', async () => {
    const { controller } = build();

    await expect(
      call(controller, { scope: 'managed', include: 'everything' }),
    ).rejects.toMatchObject({ status: 400, code: ErrorCode.VALIDATION_FAILED });
  });

  it('sends managed + signals to the signals list, defaulting to all', async () => {
    const { controller, findAll, findAllWithSignals } = build();

    await call(controller, { scope: 'managed', include: 'signals' });
    await call(controller, {
      scope: 'managed',
      include: 'signals',
      signal: 'late_report',
    });

    expect(findAll).not.toHaveBeenCalled();
    expect(findAllWithSignals.mock.calls[0][3]).toBe('all');
    expect(findAllWithSignals.mock.calls[0][2]).toBe(ACTOR);
    expect(findAllWithSignals.mock.calls[1][3]).toBe('late_report');
  });

  it('without include the list is the same call as before', async () => {
    const { controller, findAll, findAllWithSignals } = build();

    await call(controller, { scope: 'managed' });

    expect(findAllWithSignals).not.toHaveBeenCalled();
    expect(findAll).toHaveBeenCalledTimes(1);
    expect(findAll.mock.calls[0]).toHaveLength(4);
    expect(findAll.mock.calls[0][3]).toBe('managed');
    expect(findAll.mock.calls[0][0]).toEqual({
      localFieldId: undefined,
      districtId: undefined,
      churchId: undefined,
      active: undefined,
      search: undefined,
    });
  });
});
