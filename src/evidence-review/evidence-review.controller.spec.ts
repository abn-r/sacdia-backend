import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { EvidenceReviewController } from './evidence-review.controller';
import {
  PendingEvidenceQueryDto,
  ResolvedEvidenceQueryDto,
} from './dto/evidence-review-query.dto';

const req = { user: { sub: 'actor-1' } };

describe('EvidenceReviewController (B1-B3)', () => {
  const service = {
    getPending: jest.fn(),
    getSummary: jest.fn(),
    getResolved: jest.fn(),
  };
  const controller = new EvidenceReviewController(service as never);

  beforeEach(() => jest.resetAllMocks());

  it('GET /pending passes type, paging and filters and wraps the page', async () => {
    const page = { data: [], total: 0, page: 2, limit: 10, late_total: 0 };
    service.getPending.mockResolvedValue(page);
    const query = plainToInstance(PendingEvidenceQueryDto, {
      type: 'honor',
      page: '2',
      limit: '10',
      q: 'nudos',
      local_field_id: '4',
      club_id: '9',
      club_type_id: '2',
    });

    const result = await controller.getPending(req, query);

    expect(service.getPending).toHaveBeenCalledWith('actor-1', 'honor', 2, 10, {
      q: 'nudos',
      local_field_id: 4,
      club_id: 9,
      club_type_id: 2,
    });
    expect(result).toEqual({ status: 'success', data: page });
  });

  it('GET /pending keeps working for the app: no type, no filters', async () => {
    service.getPending.mockResolvedValue({ data: [] });

    await controller.getPending(
      req,
      plainToInstance(PendingEvidenceQueryDto, { page: '1', limit: '20' }),
    );

    expect(service.getPending).toHaveBeenCalledWith(
      'actor-1',
      undefined,
      1,
      20,
      {
        q: undefined,
        local_field_id: undefined,
        club_id: undefined,
        club_type_id: undefined,
      },
    );
  });

  it('GET /summary delegates with the actor', async () => {
    const summary = { honor: {}, class: {}, instructor_proposals: null };
    service.getSummary.mockResolvedValue(summary);

    await expect(controller.getSummary(req)).resolves.toEqual({
      status: 'success',
      data: summary,
    });
    expect(service.getSummary).toHaveBeenCalledWith('actor-1');
  });

  it('GET /resolved passes type, paging and filters', async () => {
    service.getResolved.mockResolvedValue({
      data: [],
      total: 0,
      page: 1,
      limit: 20,
    });
    const query = plainToInstance(ResolvedEvidenceQueryDto, {
      type: 'proposal',
      club_id: '3',
    });

    const result = await controller.getResolved(req, query);

    expect(service.getResolved).toHaveBeenCalledWith('actor-1', {
      type: 'proposal',
      page: undefined,
      limit: undefined,
      filters: {
        q: undefined,
        local_field_id: undefined,
        club_id: 3,
        club_type_id: undefined,
      },
    });
    expect(result.status).toBe('success');
  });
});

describe('evidence-review query DTOs', () => {
  const errorsOf = async (cls: new () => object, plain: object) =>
    (await validate(plainToInstance(cls, plain))).map((e) => e.property);

  it('accepts the documented filters', async () => {
    await expect(
      errorsOf(PendingEvidenceQueryDto, {
        type: 'class',
        q: 'x',
        page: '1',
        limit: '100',
        local_field_id: '1',
        club_id: '2',
        club_type_id: '3',
      }),
    ).resolves.toEqual([]);
  });

  it('rejects non numeric ids, paging out of range and a too long q', async () => {
    const errors = await errorsOf(PendingEvidenceQueryDto, {
      local_field_id: 'abc',
      club_id: '0',
      limit: '101',
      page: '0',
      q: 'x'.repeat(101),
    });
    expect(errors.sort()).toEqual(
      ['club_id', 'limit', 'local_field_id', 'page', 'q'].sort(),
    );
  });

  it('resolved only accepts honor, class or proposal as type', async () => {
    await expect(
      errorsOf(ResolvedEvidenceQueryDto, { type: 'honor' }),
    ).resolves.toEqual([]);
    await expect(
      errorsOf(ResolvedEvidenceQueryDto, { type: 'folder' }),
    ).resolves.toEqual(['type']);
  });
});
