import { HttpStatus } from '@nestjs/common';
import { AppException } from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import {
  parseActivityInclude,
  parseActivityListQuery,
  parseIsoDateParam,
} from './activity-list-query';

function codeOf(fn: () => unknown): { code: unknown; status: number } {
  try {
    fn();
  } catch (error) {
    const exception = error as AppException;
    return {
      code: (exception.getResponse() as { code?: unknown }).code,
      status: exception.getStatus(),
    };
  }
  throw new Error('expected a 400');
}

describe('activity list query', () => {
  it('accepts real YYYY-MM-DD dates', () => {
    expect(parseIsoDateParam('2026-02-28')).toBe('2026-02-28');
    expect(parseIsoDateParam('2028-02-29')).toBe('2028-02-29');
  });

  it.each(['2026-02-30', '2026-13-01', '2026-4-1', '01/04/2026', '', 'x'])(
    'rejects the malformed date %p with 400',
    (value) => {
      expect(codeOf(() => parseIsoDateParam(value))).toEqual({
        code: ErrorCode.ACTIVITY_DATE_RANGE_INVALID,
        status: HttpStatus.BAD_REQUEST,
      });
    },
  );

  it('rejects from after to', () => {
    expect(
      codeOf(() =>
        parseActivityListQuery({ from: '2026-05-02', to: '2026-05-01' }),
      ).code,
    ).toBe(ErrorCode.ACTIVITY_DATE_RANGE_INVALID);
  });

  it('accepts a single-day range and one-sided ranges', () => {
    expect(
      parseActivityListQuery({ from: '2026-05-01', to: '2026-05-01' }),
    ).toEqual({
      from: '2026-05-01',
      to: '2026-05-01',
      sectionAttendance: false,
    });
    expect(parseActivityListQuery({ from: '2026-05-01' })).toEqual({
      from: '2026-05-01',
      to: undefined,
      sectionAttendance: false,
    });
    expect(parseActivityListQuery({})).toEqual({
      from: undefined,
      to: undefined,
      sectionAttendance: false,
    });
  });

  it('include=section_attendance needs both from and to', () => {
    for (const raw of [
      { include: 'section_attendance' },
      { include: 'section_attendance', from: '2026-04-01' },
      { include: 'section_attendance', to: '2026-06-30' },
    ]) {
      expect(codeOf(() => parseActivityListQuery(raw)).code).toBe(
        ErrorCode.ACTIVITY_SECTION_ATTENDANCE_RANGE_REQUIRED,
      );
    }
    expect(
      parseActivityListQuery({
        include: 'section_attendance',
        from: '2026-04-01',
        to: '2026-06-30',
      }).sectionAttendance,
    ).toBe(true);
  });

  it('rejects unknown include values and ignores empty ones', () => {
    expect(codeOf(() => parseActivityInclude('attendees')).code).toBe(
      ErrorCode.ACTIVITY_INCLUDE_INVALID,
    );
    expect(
      codeOf(() => parseActivityInclude('section_attendance,foo')).code,
    ).toBe(ErrorCode.ACTIVITY_INCLUDE_INVALID);
    expect(parseActivityInclude(undefined)).toEqual({
      sectionAttendance: false,
    });
    expect(parseActivityInclude(' section_attendance ,')).toEqual({
      sectionAttendance: true,
    });
  });
});
