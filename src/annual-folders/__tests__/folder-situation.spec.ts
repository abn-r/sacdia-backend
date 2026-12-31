import { annual_folder_section_status_enum as S } from '@prisma/client';
import {
  computeFolderSituation,
  isFolderClosable,
  isFolderSituation,
  type SituationSection,
} from '../folder-situation';

const sec = (status: S, required = true): SituationSection => ({
  status,
  required,
});

describe('computeFolderSituation (exclusive, D3)', () => {
  it('cerrada beats everything', () => {
    expect(
      computeFolderSituation('closed', [
        sec(S.SUBMITTED),
        sec(S.PREAPPROVED_LF),
      ]),
    ).toBe('cerrada');
  });

  it('por_evaluar beats en_union and con_el_club', () => {
    expect(
      computeFolderSituation('submitted', [
        sec(S.SUBMITTED),
        sec(S.PREAPPROVED_LF),
        sec(S.REJECTED),
        sec(S.PENDING),
      ]),
    ).toBe('por_evaluar');
  });

  it('en_union beats con_el_club', () => {
    expect(
      computeFolderSituation('submitted', [
        sec(S.PREAPPROVED_LF),
        sec(S.REJECTED),
        sec(S.PENDING),
      ]),
    ).toBe('en_union');
  });

  it('con_el_club when a required section is PENDING (nothing sent yet)', () => {
    expect(
      computeFolderSituation('open', [sec(S.PENDING), sec(S.PENDING, false)]),
    ).toBe('con_el_club');
  });

  it('con_el_club when any section is REJECTED, required or not', () => {
    expect(
      computeFolderSituation('under_evaluation', [
        sec(S.VALIDATED),
        sec(S.REJECTED, false),
      ]),
    ).toBe('con_el_club');
  });

  it('optional sections may stay PENDING in lista_para_cerrar', () => {
    expect(
      computeFolderSituation('under_evaluation', [
        sec(S.VALIDATED),
        sec(S.PENDING, false),
      ]),
    ).toBe('lista_para_cerrar');
  });

  it('isFolderSituation only accepts the five keys', () => {
    expect(isFolderSituation('en_union')).toBe(true);
    expect(isFolderSituation('needs_review')).toBe(false);
    expect(isFolderSituation(undefined)).toBe(false);
  });
});

describe('isFolderClosable (D8)', () => {
  const now = new Date('2026-12-15T12:00:00Z');
  const past = new Date('2026-12-01T00:00:00Z');
  const future = new Date('2027-01-01T00:00:00Z');

  it('is closable when lista_para_cerrar, before the closing date', () => {
    expect(
      isFolderClosable({
        folderStatus: 'under_evaluation',
        sections: [sec(S.VALIDATED), sec(S.PENDING, false)],
        closingDate: future,
        now,
      }),
    ).toBe(true);
  });

  it('is closable past the closing date even with the club still owing sections', () => {
    expect(
      isFolderClosable({
        folderStatus: 'open',
        sections: [sec(S.PENDING), sec(S.REJECTED)],
        closingDate: past,
        now,
      }),
    ).toBe(true);
  });

  it('is not closable before the closing date while the club still owes sections', () => {
    expect(
      isFolderClosable({
        folderStatus: 'open',
        sections: [sec(S.PENDING)],
        closingDate: future,
        now,
      }),
    ).toBe(false);
    expect(
      isFolderClosable({
        folderStatus: 'open',
        sections: [sec(S.PENDING)],
        closingDate: null,
        now,
      }),
    ).toBe(false);
  });

  it('never closes with something SUBMITTED or PREAPPROVED_LF, even past the date', () => {
    for (const status of [S.SUBMITTED, S.PREAPPROVED_LF]) {
      expect(
        isFolderClosable({
          folderStatus: 'submitted',
          sections: [sec(S.VALIDATED), sec(status)],
          closingDate: past,
          now,
        }),
      ).toBe(false);
    }
  });

  it('a closed folder is not closable again', () => {
    expect(
      isFolderClosable({
        folderStatus: 'closed',
        sections: [sec(S.VALIDATED)],
        closingDate: past,
        now,
      }),
    ).toBe(false);
  });

  it('the closing day itself still counts as open (now > closing_date)', () => {
    expect(
      isFolderClosable({
        folderStatus: 'open',
        sections: [sec(S.PENDING)],
        closingDate: now,
        now,
      }),
    ).toBe(false);
  });
});
