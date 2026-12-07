import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { RejectCertificateImportDto } from '../../certificate-bulk-imports/dto/reject-certificate-import.dto';
import { RejectInstitutionalCertificateRequestDto } from '../../certificate-bulk-imports/dto/review-institutional-certificate-request.dto';
import { RequestCertificationCloseoutChangesDto } from '../../certifications/dto/review-certification-closeout.dto';
import { RequestCertificationRequirementChangesDto } from '../../certifications/dto/review-certification-requirement.dto';
import { BulkRejectEvidenceDto } from '../../evidence-review/dto/bulk-reject-evidence.dto';
import { RejectEvidenceDto } from '../../evidence-review/dto/reject-evidence.dto';
import { RejectHonorInstructorProposalDto } from '../../honors/dto/honor-instructor-proposals.dto';
import { ResolveInvestitureRequestDto } from '../../investiture-requests/dto/resolve-investiture-request.dto';
import { RejectRequestDto } from '../../membership-requests/dto/reject-request.dto';
import { ReviewValidationDto } from '../../validation/dto/review-validation.dto';
import { ConfirmUnionDto } from '../../annual-folders/dto/confirm-union.dto';
import {
  REVIEW_REASON_MAX,
  REVIEW_REASON_MIN,
} from './review-reason.decorator';

type Ctor = new () => object;

const invalidProps = async (cls: Ctor, plain: object): Promise<string[]> =>
  (await validate(plainToInstance(cls, plain))).map((e) => e.property);

/** Queues where the reason is the whole rejection (no approve branch). */
const ALWAYS_REJECT: Array<[string, Ctor, object]> = [
  ['membership requests', RejectRequestDto, {}],
  ['evidence review', RejectEvidenceDto, {}],
  ['evidence bulk review', BulkRejectEvidenceDto, { ids: [1], type: 'class' }],
  ['honor instructor proposals', RejectHonorInstructorProposalDto, {}],
  ['certificate import rows', RejectCertificateImportDto, {}],
  [
    'institutional certificates',
    RejectInstitutionalCertificateRequestDto,
    { expected_revision: 0 },
  ],
  [
    'certification requirement changes',
    RequestCertificationRequirementChangesDto,
    { lock_version: 0 },
  ],
  [
    'certification closeout changes',
    RequestCertificationCloseoutChangesDto,
    {},
  ],
];

describe('review reason rule', () => {
  it('is 5 to 500 characters', () => {
    expect([REVIEW_REASON_MIN, REVIEW_REASON_MAX]).toEqual([5, 500]);
  });

  describe.each(ALWAYS_REJECT)('%s', (_name, cls, base) => {
    it.each([
      ['missing', undefined],
      ['empty', ''],
      ['whitespace only', '        '],
      ['4 characters', 'abcd'],
      ['501 characters', 'a'.repeat(501)],
      ['not a string', 12345],
    ])('refuses a %s reason', async (_label, reason) => {
      expect(await invalidProps(cls, { ...base, reason })).toContain(
        _name === 'certification requirement changes' ||
          _name === 'certification closeout changes'
          ? 'comment'
          : 'reason',
      );
    });

    it.each(['abcde', 'a'.repeat(500), '  abcde  '])(
      'accepts %p',
      async (reason) => {
        const field = _name.startsWith('certification') ? 'comment' : 'reason';
        expect(
          await invalidProps(cls, { ...base, [field]: reason }),
        ).not.toContain(field);
      },
    );
  });

  it('trims the reason before it reaches the service', () => {
    const dto = plainToInstance(RejectEvidenceDto, { reason: '  motivo  ' });
    expect(dto.reason).toBe('motivo');
  });

  describe('investiture reject decisions', () => {
    const build = (reason: unknown) => ({
      reject: [{ person_id: '11111111-1111-4111-8111-111111111111', reason }],
    });

    it('requires 5-500 characters on each rejected person', async () => {
      for (const reason of [undefined, '', '   ', 'abcd', 'a'.repeat(501)]) {
        const errors = await validate(
          plainToInstance(ResolveInvestitureRequestDto, build(reason)),
        );
        expect(errors).not.toHaveLength(0);
      }
      const ok = await validate(
        plainToInstance(ResolveInvestitureRequestDto, build('No cumple')),
      );
      expect(ok).toHaveLength(0);
    });

    it('does not require a comment to invest', async () => {
      const errors = await validate(
        plainToInstance(ResolveInvestitureRequestDto, {
          invest: [{ person_id: '11111111-1111-4111-8111-111111111111' }],
        }),
      );
      expect(errors).toHaveLength(0);
    });
  });

  describe('honors pending validation', () => {
    it('requires the comment only when rejecting', async () => {
      expect(
        await invalidProps(ReviewValidationDto, { action: 'approved' }),
      ).toEqual([]);
      for (const comment of [undefined, '   ', 'abcd', 'a'.repeat(501)]) {
        expect(
          await invalidProps(ReviewValidationDto, {
            action: 'rejected',
            comment,
          }),
        ).toContain('comment');
      }
      expect(
        await invalidProps(ReviewValidationDto, {
          action: 'rejected',
          comment: 'Falta evidencia',
        }),
      ).toEqual([]);
    });
  });

  describe('annual folder union confirmation', () => {
    it('requires notes only for REJECTED_OVERRIDE', async () => {
      expect(
        await invalidProps(ConfirmUnionDto, { decision: 'APPROVED' }),
      ).toEqual([]);
      expect(
        await invalidProps(ConfirmUnionDto, { decision: 'REJECTED_OVERRIDE' }),
      ).toContain('notes');
      expect(
        await invalidProps(ConfirmUnionDto, {
          decision: 'REJECTED_OVERRIDE',
          notes: 'No cumple el mínimo',
        }),
      ).toEqual([]);
    });
  });
});
