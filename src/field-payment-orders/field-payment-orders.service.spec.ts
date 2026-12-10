import { FieldPaymentOrdersService } from './field-payment-orders.service';
import { ErrorCode } from '../common/errors/error-codes';
import type { OrderActor } from './order-actor';
import type { PreparedOrder } from './fulfillment/ports';

const FUTURE = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
const PAST = new Date(Date.now() - 24 * 60 * 60 * 1000);

function directorActor(overrides: Partial<OrderActor> = {}): OrderActor {
  return {
    userId: 'director-1',
    localFieldId: 7,
    sectionIds: [11],
    globalAccess: false,
    canReview: false,
    territory: { level: 'open' },
    activeSection: {
      club_section_id: 11,
      club_id: 5,
      club_name: 'Club Orión',
      club_type_id: 1,
      role_name: 'director',
      local_field_id: 7,
    },
    ...overrides,
  };
}

function reviewerActor(overrides: Partial<OrderActor> = {}): OrderActor {
  return {
    userId: 'lf-reviewer-1',
    localFieldId: 7,
    sectionIds: [],
    globalAccess: false,
    canReview: true,
    territory: { level: 'open' },
    ...overrides,
  };
}

function preparedOrder(overrides: Partial<PreparedOrder> = {}): PreparedOrder {
  return {
    local_field_id: 7,
    club_id: 5,
    club_section_id: 11,
    // INSURANCE: ecclesiastical year id (line guard key); cycle id is separate.
    purpose_ref_id: 5,
    insurance_cycle_config_id: 33,
    unit_cost_centavos: 15000,
    currency: 'MXN',
    concept: 'Seguro anual 2026',
    beneficiary_user_ids: ['ben-1', 'ben-2'],
    ...overrides,
  };
}

describe('FieldPaymentOrdersService', () => {
  let tx: any;
  let prisma: any;
  let folio: any;
  let flag: any;
  let proofs: any;
  let pdf: any;
  let coverage: any;
  let insurancePort: any;
  let camporeePort: any;
  let service: FieldPaymentOrdersService;

  beforeEach(() => {
    tx = {
      field_payment_orders: {
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      field_payment_order_lines: {
        updateMany: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
      },
      field_payment_order_proofs: { update: jest.fn() },
    };
    prisma = {
      field_payment_orders: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
      },
      field_payment_order_proofs: { findFirst: jest.fn() },
      field_payment_order_configs: { findUnique: jest.fn() },
      $transaction: jest.fn((cb: any) => cb(tx)),
    };
    folio = {
      allocate: jest.fn().mockResolvedValue({
        folio: 1,
        folio_reference: 'ORD20260001',
        year: 2026,
      }),
    };
    flag = {
      isEnabledForLocalField: jest.fn().mockResolvedValue(true),
      getExpiryDays: jest.fn().mockResolvedValue(15),
    };
    proofs = { upload: jest.fn(), getSignedDownload: jest.fn() };
    pdf = { render: jest.fn().mockResolvedValue(Buffer.from('%PDF')) };
    coverage = { findStaffKeys: jest.fn().mockResolvedValue(new Set()) };
    insurancePort = {
      prepareOrder: jest.fn().mockResolvedValue(preparedOrder()),
      fulfill: jest.fn().mockResolvedValue(undefined),
    };
    camporeePort = { prepareOrder: jest.fn(), fulfill: jest.fn() };
    service = new FieldPaymentOrdersService(
      prisma,
      folio,
      flag,
      proofs,
      pdf,
      coverage,
      insurancePort,
      camporeePort,
    );
  });

  describe('create', () => {
    it('creates an insurance order with folio, expiry and lines', async () => {
      tx.field_payment_orders.create.mockResolvedValue({ id: 'o1' });

      await service.createInsuranceOrder(
        {
          insurance_cycle_config_id: 33,
          beneficiary_user_ids: ['ben-1', 'ben-2'],
        },
        directorActor(),
      );

      expect(folio.allocate).toHaveBeenCalledWith(tx, 7);
      const data = tx.field_payment_orders.create.mock.calls[0][0].data;
      expect(data.purpose).toBe('INSURANCE');
      // the order keeps the cycle id; only the line guard uses the year id
      expect(data.insurance_cycle_config_id).toBe(33);
      expect(data.local_camporee_id).toBeNull();
      expect(data.total_centavos).toBe(30000);
      expect(data.lines.create).toHaveLength(2);
      expect(data.lines.create[0]).toMatchObject({
        sequence: 1,
        beneficiary_user_id: 'ben-1',
        purpose: 'INSURANCE',
        // one live-or-paid order per person per year: guard keyed by the year
        purpose_ref_id: 5,
      });
      // expiry ≈ now + 15 days
      const deltaDays =
        (data.expires_at.getTime() - Date.now()) / (24 * 60 * 60 * 1000);
      expect(deltaDays).toBeGreaterThan(14.9);
      expect(deltaDays).toBeLessThanOrEqual(15);
    });

    it('maps local camporee orders to local_camporee_id', async () => {
      camporeePort.prepareOrder.mockResolvedValue(
        preparedOrder({ purpose_ref_id: 40, camporee_scope: 'local' }),
      );
      tx.field_payment_orders.create.mockResolvedValue({ id: 'o1' });

      await service.createCamporeeOrder(
        40,
        { beneficiary_user_ids: ['ben-1'] },
        directorActor(),
      );

      expect(camporeePort.prepareOrder).toHaveBeenCalledWith(
        expect.objectContaining({ camporee_id: 40, camporee_type: 'local' }),
        expect.anything(),
      );
      const data = tx.field_payment_orders.create.mock.calls[0][0].data;
      expect(data.local_camporee_id).toBe(40);
      expect(data.union_camporee_id).toBeNull();
      expect(data.insurance_cycle_config_id).toBeNull();
    });

    it('releases lapsed orders holding the beneficiaries before inserting lines (camporee)', async () => {
      camporeePort.prepareOrder.mockResolvedValue(
        preparedOrder({ purpose_ref_id: 40, camporee_scope: 'local' }),
      );
      tx.field_payment_order_lines.findMany.mockResolvedValue([
        { field_payment_order_id: 'old-1' },
      ]);
      tx.field_payment_orders.create.mockResolvedValue({ id: 'o1' });

      await service.createCamporeeOrder(
        40,
        { beneficiary_user_ids: ['ben-1', 'ben-2'] },
        directorActor(),
      );

      expect(tx.field_payment_order_lines.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            purpose: 'CAMPOREE',
            purpose_ref_id: 40,
            beneficiary_user_id: { in: ['ben-1', 'ben-2'] },
            active_guard: true,
            order: {
              status: { in: ['ISSUED', 'PROOF_REJECTED'] },
              expires_at: { lt: expect.any(Date) },
            },
          }),
        }),
      );
      expect(tx.field_payment_orders.updateMany).toHaveBeenCalledWith({
        where: {
          field_payment_order_id: { in: ['old-1'] },
          status: { in: ['ISSUED', 'PROOF_REJECTED'] },
          expires_at: { lt: expect.any(Date) },
        },
        data: { status: 'EXPIRED', expired_at: expect.any(Date) },
      });
      expect(tx.field_payment_order_lines.updateMany).toHaveBeenCalledWith({
        where: { field_payment_order_id: { in: ['old-1'] } },
        data: { active_guard: false },
      });
      const release =
        tx.field_payment_order_lines.updateMany.mock.invocationCallOrder[0];
      const insert = tx.field_payment_orders.create.mock.invocationCallOrder[0];
      expect(release).toBeLessThan(insert);
    });

    it('maps union camporee orders to union_camporee_id (v1.1)', async () => {
      camporeePort.prepareOrder.mockResolvedValue(
        preparedOrder({ purpose_ref_id: 90, camporee_scope: 'union' }),
      );
      tx.field_payment_orders.create.mockResolvedValue({ id: 'o1' });

      await service.createUnionCamporeeOrder(
        90,
        { beneficiary_user_ids: ['ben-1'] },
        directorActor(),
      );

      expect(camporeePort.prepareOrder).toHaveBeenCalledWith(
        expect.objectContaining({ camporee_id: 90, camporee_type: 'union' }),
        expect.anything(),
      );
      const data = tx.field_payment_orders.create.mock.calls[0][0].data;
      expect(data.local_camporee_id).toBeNull();
      expect(data.union_camporee_id).toBe(90);
      expect(data.insurance_cycle_config_id).toBeNull();
    });

    it('rejects camporee creation when the LF flag is off', async () => {
      flag.isEnabledForLocalField.mockResolvedValue(false);
      camporeePort.prepareOrder.mockResolvedValue(
        preparedOrder({ purpose_ref_id: 40, camporee_scope: 'local' }),
      );
      await expect(
        service.createCamporeeOrder(
          40,
          { beneficiary_user_ids: ['ben-1'] },
          directorActor(),
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FIELD_PAYMENT_ORDER_FLAG_DISABLED,
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('issues insurance orders even when the LF flag is off (legacy retired)', async () => {
      flag.isEnabledForLocalField.mockResolvedValue(false);
      tx.field_payment_orders.create.mockResolvedValue({ id: 'o1' });
      await service.createInsuranceOrder(
        { insurance_cycle_config_id: 33, beneficiary_user_ids: ['ben-1'] },
        directorActor(),
      );
      expect(flag.isEnabledForLocalField).not.toHaveBeenCalled();
      expect(tx.field_payment_orders.create).toHaveBeenCalled();
    });

    it('maps P2002 to duplicate beneficiary conflict', async () => {
      const p2002 = Object.create(
        require('@prisma/client').Prisma.PrismaClientKnownRequestError
          .prototype,
      );
      p2002.code = 'P2002';
      prisma.$transaction.mockRejectedValue(p2002);

      await expect(
        service.createInsuranceOrder(
          { insurance_cycle_config_id: 33, beneficiary_user_ids: ['ben-1'] },
          directorActor(),
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FIELD_PAYMENT_ORDER_DUPLICATE_BENEFICIARY,
      });
    });

    it('returns the existing order when the idempotency key was used', async () => {
      prisma.field_payment_orders.findFirst.mockResolvedValue({ id: 'prev' });
      const result = await service.createInsuranceOrder(
        { insurance_cycle_config_id: 33, beneficiary_user_ids: ['ben-1'] },
        directorActor(),
        'b7f43c60-0000-4000-8000-000000000001',
      );
      expect(result).toEqual({ id: 'prev' });
      expect(insurancePort.prepareOrder).not.toHaveBeenCalled();
    });
  });

  describe('cancel', () => {
    it('cancels an ISSUED order and releases the beneficiary guard', async () => {
      prisma.field_payment_orders.findUnique.mockResolvedValue({
        field_payment_order_id: 'o1',
        club_section_id: 11,
        local_field_id: 7,
        status: 'ISSUED',
        expires_at: FUTURE,
      });
      tx.field_payment_orders.update.mockResolvedValue({ status: 'CANCELLED' });

      await service.cancel('o1', directorActor());

      expect(tx.field_payment_order_lines.updateMany).toHaveBeenCalledWith({
        where: { field_payment_order_id: 'o1' },
        data: { active_guard: false },
      });
    });

    it('rejects cancel on PROOF_SUBMITTED', async () => {
      prisma.field_payment_orders.findUnique.mockResolvedValue({
        field_payment_order_id: 'o1',
        club_section_id: 11,
        local_field_id: 7,
        status: 'PROOF_SUBMITTED',
        expires_at: FUTURE,
      });
      await expect(service.cancel('o1', directorActor())).rejects.toMatchObject(
        { code: ErrorCode.FIELD_PAYMENT_ORDER_INVALID_TRANSITION },
      );
    });

    it('rejects actors outside the order section', async () => {
      prisma.field_payment_orders.findUnique.mockResolvedValue({
        field_payment_order_id: 'o1',
        club_section_id: 99,
        local_field_id: 7,
        status: 'ISSUED',
        expires_at: FUTURE,
      });
      await expect(service.cancel('o1', directorActor())).rejects.toMatchObject(
        { code: ErrorCode.FIELD_PAYMENT_ORDER_FORBIDDEN },
      );
    });
  });

  describe('lazy expiry', () => {
    it('expires an ISSUED order past its deadline on read', async () => {
      prisma.field_payment_orders.findUnique.mockResolvedValue({
        field_payment_order_id: 'o1',
        club_section_id: 11,
        local_field_id: 7,
        status: 'ISSUED',
        expires_at: PAST,
      });

      const result = await service.get('o1', directorActor());

      expect(result.status).toBe('EXPIRED');
      expect(tx.field_payment_orders.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            field_payment_order_id: 'o1',
            status: { in: ['ISSUED', 'PROOF_REJECTED'] },
            expires_at: { lt: expect.any(Date) },
          },
        }),
      );
      expect(tx.field_payment_order_lines.updateMany).toHaveBeenCalledWith({
        where: { field_payment_order_id: 'o1' },
        data: { active_guard: false },
      });
    });

    it('expires a PROOF_REJECTED order past its deadline on list and frees active_guard', async () => {
      prisma.field_payment_orders.findMany
        .mockResolvedValueOnce([{ field_payment_order_id: 'o9' }])
        .mockResolvedValue([]);

      await service.list({}, directorActor());

      expect(
        prisma.field_payment_orders.findMany.mock.calls[0][0].where,
      ).toEqual(
        expect.objectContaining({
          status: { in: ['ISSUED', 'PROOF_REJECTED'] },
          expires_at: { lt: expect.any(Date) },
        }),
      );
      expect(tx.field_payment_orders.updateMany).toHaveBeenCalledWith({
        where: {
          field_payment_order_id: { in: ['o9'] },
          status: { in: ['ISSUED', 'PROOF_REJECTED'] },
          expires_at: { lt: expect.any(Date) },
        },
        data: { status: 'EXPIRED', expired_at: expect.any(Date) },
      });
      expect(tx.field_payment_order_lines.updateMany).toHaveBeenCalledWith({
        where: { field_payment_order_id: { in: ['o9'] } },
        data: { active_guard: false },
      });
    });

    it('never expires a PROOF_SUBMITTED order, even past expires_at', async () => {
      prisma.field_payment_orders.findUnique.mockResolvedValue({
        field_payment_order_id: 'o1',
        club_section_id: 11,
        local_field_id: 7,
        status: 'PROOF_SUBMITTED',
        expires_at: PAST,
      });

      const result = await service.get('o1', directorActor());

      expect(result.status).toBe('PROOF_SUBMITTED');
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(tx.field_payment_orders.updateMany).not.toHaveBeenCalled();
    });

    it('expires a PROOF_REJECTED order on read and does not write twice', async () => {
      const order = {
        field_payment_order_id: 'o1',
        club_section_id: 11,
        local_field_id: 7,
        status: 'PROOF_REJECTED',
        expires_at: PAST,
      };
      prisma.field_payment_orders.findUnique.mockResolvedValueOnce(order);
      const first = await service.get('o1', directorActor());
      expect(first.status).toBe('EXPIRED');
      expect(tx.field_payment_orders.updateMany).toHaveBeenCalledTimes(1);

      // Second pass sees the persisted state: EXPIRED is not due.
      prisma.field_payment_orders.findUnique.mockResolvedValueOnce({
        ...order,
        status: 'EXPIRED',
      });
      await service.get('o1', directorActor());
      expect(tx.field_payment_orders.updateMany).toHaveBeenCalledTimes(1);
      // Real idempotence lives in the write itself: it only touches rows that
      // are still due (expirable status AND expires_at < now).
      expect(tx.field_payment_orders.updateMany).toHaveBeenCalledWith({
        where: {
          field_payment_order_id: 'o1',
          status: { in: ['ISSUED', 'PROOF_REJECTED'] },
          expires_at: { lt: expect.any(Date) },
        },
        data: { status: 'EXPIRED', expired_at: expect.any(Date) },
      });
    });

    it('getDetail adds club, section, camporee and local field names', async () => {
      prisma.field_payment_orders.findUnique.mockResolvedValue({
        field_payment_order_id: 'o1',
        club_section_id: 11,
        club_id: 5,
        local_field_id: 7,
        purpose: 'CAMPOREE',
        local_camporee_id: 3,
        union_camporee_id: null,
        insurance_cycle_config_id: null,
        status: 'ISSUED',
        expires_at: FUTURE,
      });
      prisma.local_fields = {
        findUnique: jest.fn().mockResolvedValue({ name: 'Campo Norte' }),
      };
      prisma.clubs = {
        findUnique: jest.fn().mockResolvedValue({ name: 'Club Aguilas' }),
      };
      prisma.club_sections = {
        findUnique: jest
          .fn()
          .mockResolvedValue({ club_types: { name: 'Conquistadores' } }),
      };
      prisma.local_camporees = {
        findUnique: jest.fn().mockResolvedValue({ name: 'Camporee 2026' }),
      };

      const result = await service.getDetail('o1', directorActor());

      expect(result).toMatchObject({
        field_payment_order_id: 'o1',
        club_name: 'Club Aguilas',
        section_name: 'Conquistadores',
        camporee_name: 'Camporee 2026',
        local_field_name: 'Campo Norte',
      });
    });

    it('getDetail and list add beneficiary_name and is_staff to every line', async () => {
      const order = {
        field_payment_order_id: 'o1',
        club_section_id: 11,
        club_id: 5,
        local_field_id: 7,
        purpose: 'INSURANCE',
        local_camporee_id: null,
        union_camporee_id: null,
        insurance_cycle_config_id: null,
        status: 'ISSUED',
        expires_at: FUTURE,
        lines: [
          { sequence: 1, beneficiary_user_id: 'ben-1' },
          { sequence: 2, beneficiary_user_id: 'ben-2' },
        ],
      };
      prisma.field_payment_orders.findUnique.mockResolvedValue(order);
      prisma.field_payment_orders.findMany.mockResolvedValue([order]);
      prisma.local_fields = { findUnique: jest.fn().mockResolvedValue(null) };
      prisma.clubs = { findUnique: jest.fn().mockResolvedValue(null) };
      prisma.club_sections = { findUnique: jest.fn().mockResolvedValue(null) };
      prisma.users = {
        findMany: jest.fn().mockResolvedValue([
          {
            user_id: 'ben-1',
            name: 'Ana',
            paternal_last_name: 'Pérez',
            maternal_last_name: 'Ruiz',
          },
          {
            user_id: 'ben-2',
            name: 'Luis',
            paternal_last_name: 'Gómez',
            maternal_last_name: null,
          },
        ]),
      };
      coverage.findStaffKeys.mockResolvedValue(new Set(['11:ben-2']));

      const detail = await service.getDetail('o1', directorActor());
      expect(detail.lines).toEqual([
        {
          sequence: 1,
          beneficiary_user_id: 'ben-1',
          beneficiary_name: 'Ana Pérez Ruiz',
          is_staff: false,
        },
        {
          sequence: 2,
          beneficiary_user_id: 'ben-2',
          beneficiary_name: 'Luis Gómez',
          is_staff: true,
        },
      ]);

      const [listed] = await service.list({}, directorActor());
      expect(listed.lines[1]).toMatchObject({
        beneficiary_name: 'Luis Gómez',
        is_staff: true,
      });
    });

    it('getDetail uses fallbacks and null camporee_name for insurance', async () => {
      prisma.field_payment_orders.findUnique.mockResolvedValue({
        field_payment_order_id: 'o1',
        club_section_id: 11,
        club_id: 5,
        local_field_id: 7,
        purpose: 'INSURANCE',
        local_camporee_id: null,
        union_camporee_id: null,
        insurance_cycle_config_id: null,
        status: 'ISSUED',
        expires_at: FUTURE,
      });
      prisma.local_fields = { findUnique: jest.fn().mockResolvedValue(null) };
      prisma.clubs = { findUnique: jest.fn().mockResolvedValue(null) };
      prisma.club_sections = {
        findUnique: jest.fn().mockResolvedValue(null),
      };

      const result = await service.getDetail('o1', directorActor());

      expect(result.camporee_name).toBeNull();
      expect(result.club_name).toBe('Club 5');
      expect(result.section_name).toBe('Sección 11');
      expect(result.local_field_name).toBe('Campo Local 7');
    });

    it('blocks proof upload on an expired order', async () => {
      prisma.field_payment_orders.findUnique.mockResolvedValue({
        field_payment_order_id: 'o1',
        club_section_id: 11,
        local_field_id: 7,
        status: 'ISSUED',
        expires_at: PAST,
      });
      await expect(
        service.uploadProof('o1', {} as any, directorActor()),
      ).rejects.toMatchObject({ code: ErrorCode.FIELD_PAYMENT_ORDER_EXPIRED });
      expect(proofs.upload).not.toHaveBeenCalled();
    });
  });

  describe('approve', () => {
    const submittedOrder = {
      field_payment_order_id: 'o1',
      purpose: 'INSURANCE',
      club_section_id: 11,
      local_field_id: 7,
      status: 'PROOF_SUBMITTED',
      expires_at: FUTURE,
      lines: [],
    };

    beforeEach(() => {
      prisma.field_payment_orders.findUnique.mockResolvedValue(submittedOrder);
      prisma.field_payment_order_proofs.findFirst.mockResolvedValue({
        field_payment_order_proof_id: 'p1',
        uploaded_by_id: 'director-1',
        status: 'SUBMITTED',
        created_at: new Date('2026-08-12T00:00:00Z'),
      });
      tx.field_payment_orders.update.mockResolvedValue({
        ...submittedOrder,
        status: 'APPROVED',
      });
    });

    it('approves, fulfills atomically and marks the proof', async () => {
      await service.approve('o1', reviewerActor());

      expect(prisma.$transaction).toHaveBeenCalledWith(
        expect.any(Function),
        expect.objectContaining({ timeout: 15_000 }),
      );
      expect(insurancePort.fulfill).toHaveBeenCalled();
      expect(tx.field_payment_orders.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { field_payment_order_id: 'o1', status: 'PROOF_SUBMITTED' },
          data: expect.objectContaining({
            status: 'APPROVED',
            approved_by_id: 'lf-reviewer-1',
          }),
        }),
      );
      expect(tx.field_payment_order_proofs.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'APPROVED' }),
        }),
      );
    });

    it('enforces maker-checker: uploader cannot approve', async () => {
      await expect(
        service.approve('o1', reviewerActor({ userId: 'director-1' })),
      ).rejects.toMatchObject({
        code: ErrorCode.FIELD_PAYMENT_ORDER_MAKER_CHECKER,
      });
      expect(insurancePort.fulfill).not.toHaveBeenCalled();
    });

    it('rejects reviewers from another local field', async () => {
      await expect(
        service.approve('o1', reviewerActor({ localFieldId: 99 })),
      ).rejects.toMatchObject({
        code: ErrorCode.FIELD_PAYMENT_ORDER_FORBIDDEN,
      });
    });

    it('rejects non-reviewers', async () => {
      await expect(
        service.approve('o1', directorActor()),
      ).rejects.toMatchObject({
        code: ErrorCode.FIELD_PAYMENT_ORDER_FORBIDDEN,
      });
    });

    it('rolls back approval if fulfillment throws', async () => {
      insurancePort.fulfill.mockRejectedValue(new Error('slots exhausted'));
      await expect(service.approve('o1', reviewerActor())).rejects.toThrow(
        'slots exhausted',
      );
      // proof update happens after fulfill: never reached on failure
      expect(tx.field_payment_order_proofs.update).not.toHaveBeenCalled();
    });
  });

  describe('reject', () => {
    beforeEach(() => {
      prisma.field_payment_orders.findUnique.mockResolvedValue({
        field_payment_order_id: 'o1',
        club_section_id: 11,
        local_field_id: 7,
        status: 'PROOF_SUBMITTED',
        expires_at: FUTURE,
      });
      prisma.field_payment_order_proofs.findFirst.mockResolvedValue({
        field_payment_order_proof_id: 'p1',
        uploaded_by_id: 'director-1',
        status: 'SUBMITTED',
      });
      tx.field_payment_orders.update.mockResolvedValue({
        status: 'PROOF_REJECTED',
      });
    });

    it('requires a reason', async () => {
      await expect(
        service.reject('o1', '   ', reviewerActor()),
      ).rejects.toMatchObject({
        code: ErrorCode.FIELD_PAYMENT_ORDER_REJECT_REASON_REQUIRED,
      });
    });

    it('marks proof REJECTED and order PROOF_REJECTED', async () => {
      await service.reject('o1', 'monto no coincide', reviewerActor());

      expect(tx.field_payment_order_proofs.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'REJECTED',
            reject_reason: 'monto no coincide',
          }),
        }),
      );
      expect(tx.field_payment_orders.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'PROOF_REJECTED' }),
        }),
      );
    });

    it('sets rejected_at and expires_at = now + expiry_days in the same update', async () => {
      flag.getExpiryDays.mockResolvedValue(10);
      const before = Date.now();
      await service.reject('o1', 'monto no coincide', reviewerActor());
      const after = Date.now();

      const data = tx.field_payment_orders.update.mock.calls[0][0].data;
      const rejectedAt: Date = data.rejected_at;
      expect(rejectedAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(rejectedAt.getTime()).toBeLessThanOrEqual(after);
      expect(data.expires_at.getTime() - rejectedAt.getTime()).toBe(
        10 * 24 * 60 * 60 * 1000,
      );
    });
  });

  describe('list scope', () => {
    it('scopes club actors to their sections', async () => {
      await service.list({}, directorActor());
      const where =
        prisma.field_payment_orders.findMany.mock.calls.at(-1)[0].where;
      expect(where.club_section_id).toEqual({ in: [11] });
    });

    it('scopes LF reviewers to their local field', async () => {
      await service.list({}, reviewerActor());
      const where =
        prisma.field_payment_orders.findMany.mock.calls.at(-1)[0].where;
      expect(where.local_field_id).toBe(7);
    });
  });

  describe('getIssuerContext', () => {
    beforeEach(() => {
      prisma.club_sections = {
        findUnique: jest.fn().mockResolvedValue({
          club_type_id: 1,
          clubs: { local_field_id: 7 },
        }),
      };
      prisma.insurance_cycle_configs = {
        findMany: jest
          .fn()
          .mockResolvedValue([{ insurance_cycle_config_id: 33 }]),
      };
    });

    it('returns enabled flag and applicable cycles for the active section', async () => {
      const context = await service.getIssuerContext(directorActor());

      expect(context).toEqual({
        enabled: true,
        local_field_id: 7,
        club_section_id: 11,
        insurance_cycles: [{ insurance_cycle_config_id: 33 }],
      });
      const where =
        prisma.insurance_cycle_configs.findMany.mock.calls.at(-1)[0].where;
      expect(where).toMatchObject({
        local_field_id: 7,
        club_type_id: 1,
        active: true,
      });
    });

    it('still lists insurance cycles when the camporee flag is disabled', async () => {
      flag.isEnabledForLocalField.mockResolvedValue(false);

      const context = await service.getIssuerContext(directorActor());

      expect(context.enabled).toBe(false);
      expect(context.insurance_cycles).toEqual([
        { insurance_cycle_config_id: 33 },
      ]);
    });

    it('rejects actors without an active section', async () => {
      await expect(
        service.getIssuerContext(directorActor({ activeSection: undefined })),
      ).rejects.toMatchObject({
        code: ErrorCode.FIELD_PAYMENT_ORDER_FORBIDDEN,
      });
    });
  });

  describe('territorial read (queue + detail)', () => {
    const unionReader = (overrides: Partial<OrderActor> = {}) =>
      directorActor({
        userId: 'union-1',
        localFieldId: undefined,
        sectionIds: [],
        territory: { level: 'union', unionId: 4 },
        ...overrides,
      });
    const divisionReader = (overrides: Partial<OrderActor> = {}) =>
      unionReader({
        territory: { level: 'division', divisionId: 2 },
        ...overrides,
      });

    function queueOrder(id: number, overrides: Record<string, unknown> = {}) {
      return {
        field_payment_order_id: `o${id}`,
        folio_reference: `OP-${id}`,
        purpose: 'CAMPOREE',
        status: 'PROOF_SUBMITTED',
        club_id: 5,
        club_section_id: 11,
        local_field_id: 7,
        insurance_cycle_config_id: null,
        local_camporee_id: 3,
        union_camporee_id: null,
        total_centavos: 30000,
        currency: 'MXN',
        created_at: new Date('2026-12-01T00:00:00Z'),
        expires_at: FUTURE,
        proof_submitted_at: new Date(Date.now() - 3 * 86_400_000 - 1000),
        rejected_at: null,
        _count: { lines: 2 },
        ...overrides,
      };
    }

    function mockQueue(
      pageOrders: any[],
      grouped: Array<{ status: string; n: number }> = [],
    ) {
      prisma.field_payment_orders.findMany.mockImplementation((args: any) =>
        Promise.resolve(args.orderBy ? pageOrders : []),
      );
      prisma.field_payment_orders.groupBy = jest
        .fn()
        .mockResolvedValue(
          grouped.map((g) => ({ status: g.status, _count: { _all: g.n } })),
        );
      prisma.local_fields = {
        findMany: jest
          .fn()
          .mockImplementation((args: any) =>
            Promise.resolve(
              args.select?.name
                ? [{ local_field_id: 7, name: 'Campo Norte' }]
                : [{ local_field_id: 7 }, { local_field_id: 8 }],
            ),
          ),
        findFirst: jest.fn().mockResolvedValue(null),
      };
      prisma.clubs = {
        findMany: jest
          .fn()
          .mockResolvedValue([{ club_id: 5, name: 'Club Orión' }]),
      };
      prisma.club_sections = {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { club_section_id: 11, club_types: { name: 'Conquistadores' } },
          ]),
      };
      prisma.local_camporees = {
        findMany: jest
          .fn()
          .mockResolvedValue([{ local_camporee_id: 3, name: 'Camporee 2026' }]),
      };
      prisma.union_camporees = { findMany: jest.fn().mockResolvedValue([]) };
      prisma.insurance_cycle_configs = {
        findMany: jest.fn().mockResolvedValue([]),
      };
      prisma.field_payment_order_proofs.findMany = jest
        .fn()
        .mockResolvedValue([]);
    }

    const pageWhere = () =>
      prisma.field_payment_orders.findMany.mock.calls.find(
        ([args]: any[]) => args.orderBy,
      )[0];
    const baseAnd = () => pageWhere().where.AND[0].AND;
    const scopeOf = () => baseAnd()[0];

    describe('read scope by actor (table 5.5)', () => {
      it('global access reads everything', async () => {
        mockQueue([]);
        const result = await service.queue(
          {},
          reviewerActor({ globalAccess: true, localFieldId: undefined }),
        );
        expect(scopeOf()).toEqual({});
        expect(result.viewer).toEqual({
          access: 'review',
          can_review: true,
          scope: { level: 'all', id: null },
        });
      });

      it('a reviewer with a local field reads its field', async () => {
        mockQueue([]);
        const result = await service.queue({}, reviewerActor());
        expect(scopeOf()).toEqual({ local_field_id: 7 });
        expect(result.viewer.scope).toEqual({ level: 'local_field', id: 7 });
      });

      it('a reviewer that also has a union keeps reading its own field', async () => {
        mockQueue([]);
        await service.queue(
          {},
          reviewerActor({ territory: { level: 'union', unionId: 4 } }),
        );
        expect(scopeOf()).toEqual({ local_field_id: 7 });
      });

      it('a union reader reads the local fields of its union, read only', async () => {
        mockQueue([]);
        const result = await service.queue({}, unionReader());
        expect(prisma.local_fields.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: { union_id: 4 } }),
        );
        expect(scopeOf()).toEqual({ local_field_id: { in: [7, 8] } });
        expect(result.viewer).toEqual({
          access: 'read',
          can_review: false,
          scope: { level: 'union', id: 4 },
        });
      });

      it('a division reader reads the local fields of its division', async () => {
        mockQueue([]);
        const result = await service.queue({}, divisionReader());
        expect(prisma.local_fields.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { unions: { division_id: 2 } },
          }),
        );
        expect(result.viewer.scope).toEqual({ level: 'division', id: 2 });
      });

      it('territory wins over the reader own sections', async () => {
        mockQueue([]);
        await service.queue({}, unionReader({ sectionIds: [11] }));
        expect(scopeOf()).toEqual({ local_field_id: { in: [7, 8] } });
      });

      it('an assistant-admin with a local field reads that field without review', async () => {
        mockQueue([]);
        const result = await service.queue(
          {},
          unionReader({
            localFieldId: 7,
            territory: { level: 'local_field', localFieldId: 7 },
          }),
        );
        expect(scopeOf()).toEqual({ local_field_id: 7 });
        expect(prisma.local_fields.findMany).not.toHaveBeenCalled();
        expect(result.viewer.access).toBe('read');
      });

      it('club roles read their sections', async () => {
        mockQueue([]);
        const result = await service.queue({}, directorActor());
        expect(scopeOf()).toEqual({ club_section_id: { in: [11] } });
        expect(result.viewer.scope).toEqual({ level: 'sections', id: null });
      });

      it('unconfigured territory is 403 ADMIN_USER_SCOPE_MISSING', async () => {
        mockQueue([]);
        await expect(
          service.queue(
            {},
            unionReader({ territory: { level: 'unconfigured' } }),
          ),
        ).rejects.toMatchObject({ code: ErrorCode.ADMIN_USER_SCOPE_MISSING });
        expect(prisma.field_payment_orders.groupBy).not.toHaveBeenCalled();
      });
    });

    it('expires due orders before counting', async () => {
      mockQueue([]);
      const calls: string[] = [];
      prisma.field_payment_orders.findMany.mockImplementation((args: any) => {
        calls.push(args.orderBy ? 'page' : args.distinct ? 'scope' : 'expire');
        return Promise.resolve([]);
      });
      prisma.field_payment_orders.groupBy.mockImplementation(() => {
        calls.push('count');
        return Promise.resolve([]);
      });
      await service.queue({}, reviewerActor());
      expect(calls).toEqual(['expire', 'scope', 'count', 'page']);
    });

    describe('counts, tabs and order', () => {
      const grouped = [
        { status: 'PROOF_SUBMITTED', n: 3 },
        { status: 'ISSUED', n: 5 },
        { status: 'PROOF_REJECTED', n: 2 },
        { status: 'APPROVED', n: 7 },
      ];

      it('counts ignore tab and status but keep the filters', async () => {
        mockQueue([], grouped);
        const result = await service.queue(
          { tab: 'rejected' as any, status: 'APPROVED' as any, club_id: 5 },
          reviewerActor(),
        );
        expect(result.counts).toEqual({
          to_review: 3,
          awaiting_payment: 5,
          rejected: 2,
          all: 17,
        });
        const countWhere =
          prisma.field_payment_orders.groupBy.mock.calls[0][0].where;
        expect(JSON.stringify(countWhere)).toContain('"club_id":5');
        expect(JSON.stringify(countWhere)).not.toContain('PROOF_REJECTED');
        expect(JSON.stringify(countWhere)).not.toContain('APPROVED');
        // `status` is ignored outside tab=all
        expect(pageWhere().where.AND[1]).toEqual({ status: 'PROOF_REJECTED' });
        expect(result.meta).toEqual({
          page: 1,
          limit: 20,
          total: 2,
          totalPages: 1,
        });
      });

      it.each([
        [
          'to_review',
          { status: 'PROOF_SUBMITTED' },
          [
            { proof_submitted_at: { sort: 'asc', nulls: 'last' } },
            { created_at: 'asc' },
          ],
          3,
        ],
        ['awaiting_payment', { status: 'ISSUED' }, [{ created_at: 'asc' }], 5],
        [
          'rejected',
          { status: 'PROOF_REJECTED' },
          [
            { rejected_at: { sort: 'desc', nulls: 'last' } },
            { created_at: 'desc' },
          ],
          2,
        ],
        ['all', {}, [{ created_at: 'desc' }], 17],
      ])(
        'tab %s filters, orders and totals',
        async (tab, where, order, total) => {
          mockQueue([], grouped);
          const result = await service.queue(
            { tab: tab as any },
            reviewerActor(),
          );
          expect(pageWhere().where.AND[1]).toEqual(where);
          expect(pageWhere().orderBy).toEqual(order);
          expect(result.meta.total).toBe(total);
        },
      );

      it('defaults to to_review and honours status with tab=all', async () => {
        mockQueue([], grouped);
        const dflt = await service.queue({}, reviewerActor());
        expect(dflt.meta.total).toBe(3);
        const all = await service.queue(
          { tab: 'all' as any, status: 'APPROVED' as any },
          reviewerActor(),
        );
        expect(all.meta.total).toBe(7);
      });
    });

    describe('filters stay inside the scope', () => {
      it('ANDs club_id / local_field_id with the scope and never replaces it', async () => {
        mockQueue([]);
        await service.queue(
          { club_id: 5, local_field_id: 99, purpose: 'INSURANCE' as any },
          reviewerActor(),
        );
        expect(scopeOf()).toEqual({ local_field_id: 7 });
        expect(baseAnd().slice(1, 4)).toEqual(
          expect.arrayContaining([
            { club_id: 5 },
            { local_field_id: 99 },
            { purpose: 'INSURANCE' },
          ]),
        );
      });

      it('search resolves club names only among clubs with orders in scope, still ANDed with the scope', async () => {
        mockQueue([]);
        const due = (args: any) => args.where?.status?.in !== undefined;
        prisma.field_payment_orders.findMany.mockImplementation((args: any) =>
          Promise.resolve(
            args.distinct
              ? [{ club_id: 5 }, { club_id: 6 }]
              : due(args)
                ? []
                : [],
          ),
        );
        await service.queue({ search: ' orión ' }, unionReader());
        const distinctCall =
          prisma.field_payment_orders.findMany.mock.calls.find(
            ([args]: any[]) => args.distinct,
          )[0];
        expect(distinctCall.distinct).toEqual(['club_id']);
        expect(distinctCall.where).toEqual({
          local_field_id: { in: [7, 8] },
        });
        const clubCall = prisma.clubs.findMany.mock.calls[0][0];
        expect(clubCall.where).toEqual({
          club_id: { in: [5, 6] },
          name: { contains: 'orión', mode: 'insensitive' },
        });
        expect(clubCall.take).toBeUndefined();
        const andParts = baseAnd();
        expect(andParts[0]).toEqual({ local_field_id: { in: [7, 8] } });
        expect(andParts[1]).toEqual({
          OR: [
            { folio_reference: { contains: 'orión', mode: 'insensitive' } },
            { club_id: { in: [5] } },
          ],
        });
      });
    });

    describe('items', () => {
      it('builds the full item with names, rejection, waiting and origin', async () => {
        const rejectedAt = new Date(Date.now() - 2 * 86_400_000 - 5000);
        mockQueue(
          [
            queueOrder(1, {
              status: 'PROOF_REJECTED',
              proof_submitted_at: null,
              rejected_at: rejectedAt,
            }),
          ],
          [{ status: 'PROOF_REJECTED', n: 1 }],
        );
        prisma.field_payment_order_proofs.findMany = jest
          .fn()
          .mockResolvedValue([
            {
              field_payment_order_id: 'o1',
              reject_reason: 'Borroso',
              reviewed_at: rejectedAt,
            },
          ]);
        const result = await service.queue(
          { tab: 'rejected' as any },
          reviewerActor(),
        );
        expect(result.data[0]).toEqual({
          field_payment_order_id: 'o1',
          folio_reference: 'OP-1',
          purpose: 'CAMPOREE',
          status: 'PROOF_REJECTED',
          club: { club_id: 5, name: 'Club Orión' },
          section: { club_section_id: 11, club_type_name: 'Conquistadores' },
          local_field: { local_field_id: 7, name: 'Campo Norte' },
          origin: { kind: 'local_camporee', id: 3, name: 'Camporee 2026' },
          beneficiary_count: 2,
          total_centavos: 30000,
          currency: 'MXN',
          created_at: '2026-12-01T00:00:00.000Z',
          expires_at: FUTURE.toISOString(),
          proof_submitted_at: null,
          last_rejection: {
            rejected_at: rejectedAt.toISOString(),
            reason: 'Borroso',
          },
          rejected_expires_at: FUTURE.toISOString(),
          waiting_since: rejectedAt.toISOString(),
          waiting_days: 2,
          viewer_can_approve: false,
        });
      });

      it('rejected_expires_at is null outside PROOF_REJECTED; waiting follows the status', async () => {
        const issued = queueOrder(1, {
          status: 'ISSUED',
          proof_submitted_at: null,
        });
        mockQueue([issued]);
        const result = await service.queue(
          { tab: 'awaiting_payment' as any },
          reviewerActor(),
        );
        expect(result.data[0].rejected_expires_at).toBeNull();
        expect(result.data[0].last_rejection).toBeNull();
        expect(result.data[0].waiting_since).toBe(
          issued.created_at.toISOString(),
        );
      });

      it('insurance orders get the cycle product as origin', async () => {
        mockQueue([
          queueOrder(1, {
            purpose: 'INSURANCE',
            local_camporee_id: null,
            insurance_cycle_config_id: 33,
          }),
        ]);
        prisma.insurance_cycle_configs.findMany.mockResolvedValue([
          {
            insurance_cycle_config_id: 33,
            product: { name: 'Seguro anual' },
          },
        ]);
        const result = await service.queue({}, reviewerActor());
        expect(result.data[0].origin).toEqual({
          kind: 'insurance_cycle',
          id: 33,
          name: 'Seguro anual',
        });
      });

      describe('viewer_can_approve', () => {
        const submitted = () => queueOrder(1);

        it('is true for a reviewer when the current proof is someone else', async () => {
          mockQueue([submitted()]);
          prisma.field_payment_order_proofs.findMany = jest
            .fn()
            .mockImplementation((args: any) =>
              Promise.resolve(
                args.where.status === 'SUBMITTED'
                  ? [
                      {
                        field_payment_order_id: 'o1',
                        uploaded_by_id: 'director-1',
                      },
                    ]
                  : [],
              ),
            );
          const result = await service.queue({}, reviewerActor());
          expect(result.data[0].viewer_can_approve).toBe(true);
        });

        it('is false when the current proof was uploaded by the caller (maker-checker)', async () => {
          mockQueue([submitted()]);
          prisma.field_payment_order_proofs.findMany = jest
            .fn()
            .mockImplementation((args: any) =>
              Promise.resolve(
                args.where.status === 'SUBMITTED'
                  ? [
                      {
                        field_payment_order_id: 'o1',
                        uploaded_by_id: 'lf-reviewer-1',
                      },
                    ]
                  : [],
              ),
            );
          const result = await service.queue({}, reviewerActor());
          expect(result.data[0].viewer_can_approve).toBe(false);
        });

        it('is false for a territorial reader and never looks the proofs up', async () => {
          mockQueue([submitted()]);
          const result = await service.queue({}, unionReader());
          expect(result.data[0].viewer_can_approve).toBe(false);
          const statuses =
            prisma.field_payment_order_proofs.findMany.mock.calls.map(
              ([args]: any[]) => args.where.status,
            );
          expect(statuses).toEqual(['REJECTED']);
        });

        it('is false for a reviewer when the order is outside its review scope', async () => {
          mockQueue([queueOrder(1, { local_field_id: 99 })]);
          prisma.field_payment_order_proofs.findMany = jest
            .fn()
            .mockImplementation((args: any) =>
              Promise.resolve(
                args.where.status === 'SUBMITTED'
                  ? [
                      {
                        field_payment_order_id: 'o1',
                        uploaded_by_id: 'director-1',
                      },
                    ]
                  : [],
              ),
            );
          const result = await service.queue({}, reviewerActor());
          expect(result.data[0].viewer_can_approve).toBe(false);
        });
      });

      it('resolves names in a fixed number of queries, whatever the page size', async () => {
        const totalCalls = () =>
          [
            prisma.field_payment_orders.findMany,
            prisma.field_payment_orders.groupBy,
            prisma.local_fields.findMany,
            prisma.clubs.findMany,
            prisma.club_sections.findMany,
            prisma.local_camporees.findMany,
            prisma.union_camporees.findMany,
            prisma.insurance_cycle_configs.findMany,
            prisma.field_payment_order_proofs.findMany,
          ].reduce((sum, fn) => sum + fn.mock.calls.length, 0);

        mockQueue([queueOrder(1)]);
        prisma.field_payment_orders.findMany.mockClear();
        await service.queue({}, reviewerActor());
        const one = totalCalls();

        mockQueue(
          Array.from({ length: 25 }, (_, i) =>
            queueOrder(i + 1, {
              club_id: i + 1,
              club_section_id: i + 100,
              local_camporee_id: i + 1,
            }),
          ),
        );
        prisma.field_payment_orders.findMany.mockClear();
        await service.queue({ limit: 100 }, reviewerActor());
        expect(totalCalls()).toBe(one);
      });
    });

    describe('clubs selector', () => {
      // Scoped distinct query (no orderBy, has `distinct`) vs. the page query.
      const scopedCall = () =>
        prisma.field_payment_orders.findMany.mock.calls.find(
          ([args]: any[]) => args.distinct,
        )[0];

      function mockScopedClubs(ids: number[]) {
        mockQueue([]);
        prisma.field_payment_orders.findMany.mockImplementation((args: any) =>
          Promise.resolve(
            args.distinct ? ids.map((club_id) => ({ club_id })) : [],
          ),
        );
        prisma.clubs.findMany = jest.fn().mockImplementation((args: any) =>
          Promise.resolve(
            [
              { club_id: 5, name: 'Club Orión' },
              { club_id: 6, name: 'Club Altair' },
            ]
              .filter((club) => args.where.club_id.in.includes(club.club_id))
              .sort((a, b) => a.name.localeCompare(b.name)),
          ),
        );
      }

      it('lists the clubs with orders in scope, ordered by name', async () => {
        mockScopedClubs([5, 6]);
        const result = await service.queue({}, reviewerActor());
        expect(result.clubs).toEqual([
          { club_id: 6, name: 'Club Altair' },
          { club_id: 5, name: 'Club Orión' },
        ]);
        expect(prisma.clubs.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ orderBy: { name: 'asc' } }),
        );
      });

      it('uses the read scope of the actor: union reader and field reviewer', async () => {
        mockScopedClubs([5]);
        await service.queue({}, unionReader());
        expect(scopedCall().where).toEqual({ local_field_id: { in: [7, 8] } });

        mockScopedClubs([5]);
        prisma.field_payment_orders.findMany.mockClear();
        await service.queue({}, reviewerActor());
        expect(scopedCall().where).toEqual({ local_field_id: 7 });
      });

      it('ignores tab, purpose, club, field and search filters', async () => {
        mockScopedClubs([5, 6]);
        const result = await service.queue(
          {
            tab: 'rejected' as any,
            purpose: 'INSURANCE' as any,
            club_id: 5,
            local_field_id: 7,
            search: 'zzz',
          },
          reviewerActor(),
        );
        expect(scopedCall().where).toEqual({ local_field_id: 7 });
        expect(result.clubs.map((club) => club.club_id)).toEqual([6, 5]);
      });

      it('is empty, with no club lookup, when nothing is in scope', async () => {
        mockScopedClubs([]);
        const result = await service.queue({}, reviewerActor());
        expect(result.clubs).toEqual([]);
        expect(prisma.clubs.findMany).not.toHaveBeenCalled();
      });

      it('shares the scoped query with the search: one distinct query per request', async () => {
        mockScopedClubs([5, 6]);
        await service.queue({ search: 'orión' }, unionReader());
        const distinctCalls =
          prisma.field_payment_orders.findMany.mock.calls.filter(
            ([args]: any[]) => args.distinct,
          );
        expect(distinctCalls.length).toBe(1);
      });
    });

    describe('proof uploader name', () => {
      const orderWithProofs = {
        field_payment_order_id: 'o1',
        club_section_id: 11,
        club_id: 5,
        local_field_id: 7,
        purpose: 'CAMPOREE',
        local_camporee_id: null,
        union_camporee_id: null,
        insurance_cycle_config_id: null,
        status: 'PROOF_SUBMITTED',
        expires_at: FUTURE,
        proofs: [
          { status: 'SUBMITTED', uploaded_by_id: 'u-1' },
          { status: 'REJECTED', uploaded_by_id: 'ghost' },
        ],
      };

      it('adds uploaded_by_name per proof, null when the user does not exist', async () => {
        prisma.field_payment_orders.findUnique.mockResolvedValue(
          orderWithProofs,
        );
        prisma.local_fields = {
          findUnique: jest.fn().mockResolvedValue(null),
          findFirst: jest.fn().mockResolvedValue({ local_field_id: 7 }),
        };
        prisma.clubs = { findUnique: jest.fn().mockResolvedValue(null) };
        prisma.club_sections = {
          findUnique: jest.fn().mockResolvedValue(null),
        };
        prisma.users = {
          findMany: jest.fn().mockResolvedValue([
            {
              user_id: 'u-1',
              name: 'Ana',
              paternal_last_name: 'Pérez',
              maternal_last_name: 'Ruiz',
            },
          ]),
        };

        const detail = await service.getDetail('o1', unionReader());

        expect(detail.proofs).toEqual([
          {
            status: 'SUBMITTED',
            uploaded_by_id: 'u-1',
            uploaded_by_name: 'Ana Pérez Ruiz',
          },
          {
            status: 'REJECTED',
            uploaded_by_id: 'ghost',
            uploaded_by_name: null,
          },
        ]);
        const uploaderCalls = prisma.users.findMany.mock.calls.filter(
          ([args]: any[]) => args.where.user_id.in.includes('u-1'),
        );
        expect(uploaderCalls.length).toBe(1);
        expect(uploaderCalls[0][0].where.user_id.in).toEqual(['u-1', 'ghost']);
      });
    });

    describe('detail access', () => {
      const orderInField = (localFieldId: number) => ({
        field_payment_order_id: 'o1',
        club_section_id: 11,
        club_id: 5,
        local_field_id: localFieldId,
        purpose: 'CAMPOREE',
        local_camporee_id: null,
        union_camporee_id: null,
        insurance_cycle_config_id: null,
        status: 'PROOF_SUBMITTED',
        expires_at: FUTURE,
        proofs: [
          { status: 'SUBMITTED', uploaded_by_id: 'director-1' },
          { status: 'REJECTED', uploaded_by_id: 'director-1' },
        ],
      });

      beforeEach(() => {
        prisma.local_fields = {
          findUnique: jest.fn().mockResolvedValue({ name: 'Campo Norte' }),
          findFirst: jest.fn(),
        };
        prisma.clubs = {
          findUnique: jest.fn().mockResolvedValue({ name: 'Club' }),
        };
        prisma.club_sections = {
          findUnique: jest.fn().mockResolvedValue(null),
        };
        prisma.users = { findMany: jest.fn().mockResolvedValue([]) };
      });

      it('lets a union reader see an order inside its union (viewer read-only)', async () => {
        prisma.field_payment_orders.findUnique.mockResolvedValue(
          orderInField(7),
        );
        prisma.local_fields.findFirst.mockResolvedValue({ local_field_id: 7 });

        const detail = await service.getDetail('o1', unionReader());

        expect(prisma.local_fields.findFirst).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              AND: [{ local_field_id: 7 }, { union_id: 4 }],
            },
          }),
        );
        expect(detail.viewer).toEqual({
          can_review: false,
          can_approve: false,
        });
      });

      it('answers 403 for a union reader outside its union', async () => {
        prisma.field_payment_orders.findUnique.mockResolvedValue(
          orderInField(99),
        );
        prisma.local_fields.findFirst.mockResolvedValue(null);
        await expect(
          service.getDetail('o1', unionReader()),
        ).rejects.toMatchObject({
          code: ErrorCode.FIELD_PAYMENT_ORDER_FORBIDDEN,
        });
      });

      it('same-field assistant-admin reads its field without a lookup and 403 elsewhere', async () => {
        const assistant = unionReader({
          localFieldId: 7,
          territory: { level: 'local_field', localFieldId: 7 },
        });
        prisma.field_payment_orders.findUnique.mockResolvedValue(
          orderInField(7),
        );
        await expect(service.getDetail('o1', assistant)).resolves.toBeDefined();
        expect(prisma.local_fields.findFirst).not.toHaveBeenCalled();

        prisma.field_payment_orders.findUnique.mockResolvedValue(
          orderInField(8),
        );
        await expect(service.getDetail('o1', assistant)).rejects.toMatchObject({
          code: ErrorCode.FIELD_PAYMENT_ORDER_FORBIDDEN,
        });
      });

      it('proof download and document use the same access rule', async () => {
        prisma.field_payment_orders.findUnique.mockResolvedValue(
          orderInField(99),
        );
        prisma.local_fields.findFirst.mockResolvedValue(null);
        await expect(
          service.getProofDownload('o1', unionReader()),
        ).rejects.toMatchObject({
          code: ErrorCode.FIELD_PAYMENT_ORDER_FORBIDDEN,
        });
        prisma.local_fields.findFirst.mockResolvedValue({ local_field_id: 7 });
        prisma.field_payment_orders.findUnique.mockResolvedValue(
          orderInField(7),
        );
        proofs.getSignedDownload.mockResolvedValue({ url: 'u' });
        await expect(
          service.getProofDownload('o1', unionReader()),
        ).resolves.toEqual({ url: 'u' });
      });

      it('viewer.can_approve follows maker-checker for reviewers', async () => {
        prisma.field_payment_orders.findUnique.mockResolvedValue(
          orderInField(7),
        );
        const other = await service.getDetail('o1', reviewerActor());
        expect(other.viewer).toEqual({ can_review: true, can_approve: true });

        const own = await service.getDetail(
          'o1',
          reviewerActor({ userId: 'director-1' }),
        );
        expect(own.viewer).toEqual({ can_review: true, can_approve: false });
      });

      it('keeps denying club actors outside their sections', async () => {
        prisma.field_payment_orders.findUnique.mockResolvedValue({
          ...orderInField(7),
          club_section_id: 99,
        });
        await expect(
          service.getDetail('o1', directorActor()),
        ).rejects.toMatchObject({
          code: ErrorCode.FIELD_PAYMENT_ORDER_FORBIDDEN,
        });
        expect(prisma.local_fields.findFirst).not.toHaveBeenCalled();
      });
    });

    describe('unchanged routes for a territorial reader', () => {
      it('GET /payment-orders still lists only the reader own sections', async () => {
        await service.list({}, unionReader({ sectionIds: [11] }));
        const where =
          prisma.field_payment_orders.findMany.mock.calls.at(-1)[0].where;
        expect(where.club_section_id).toEqual({ in: [11] });
        expect(where.local_field_id).toBeUndefined();
      });

      it('review-queue and approve stay reviewer-only', async () => {
        await expect(
          service.reviewQueue({}, unionReader()),
        ).rejects.toMatchObject({
          code: ErrorCode.FIELD_PAYMENT_ORDER_FORBIDDEN,
        });
        await expect(
          service.approve('o1', unionReader()),
        ).rejects.toMatchObject({
          code: ErrorCode.FIELD_PAYMENT_ORDER_FORBIDDEN,
        });
        await expect(
          service.reject('o1', 'x', unionReader()),
        ).rejects.toMatchObject({
          code: ErrorCode.FIELD_PAYMENT_ORDER_FORBIDDEN,
        });
      });
    });
  });
});
