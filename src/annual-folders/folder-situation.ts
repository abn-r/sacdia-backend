import { annual_folder_section_status_enum } from '@prisma/client';

/**
 * Exclusive situation of an annual evidence folder, computed on the server
 * (Carpetas de evidencias V1, D3). Precedence, highest first:
 *   cerrada > por_evaluar > en_union > con_el_club > lista_para_cerrar
 */
export const FOLDER_SITUATIONS = [
  'por_evaluar',
  'en_union',
  'con_el_club',
  'lista_para_cerrar',
  'cerrada',
] as const;

export type FolderSituation = (typeof FOLDER_SITUATIONS)[number];

export function isFolderSituation(value: unknown): value is FolderSituation {
  return (
    typeof value === 'string' &&
    (FOLDER_SITUATIONS as readonly string[]).includes(value)
  );
}

export type SituationSection = {
  status: annual_folder_section_status_enum;
  required: boolean;
};

const S = annual_folder_section_status_enum;

export function computeFolderSituation(
  folderStatus: string,
  sections: readonly SituationSection[],
): FolderSituation {
  if (folderStatus === 'closed') return 'cerrada';
  if (sections.some((s) => s.status === S.SUBMITTED)) return 'por_evaluar';
  if (sections.some((s) => s.status === S.PREAPPROVED_LF)) return 'en_union';
  if (
    sections.some(
      (s) => s.status === S.REJECTED || (s.required && s.status === S.PENDING),
    )
  ) {
    return 'con_el_club';
  }
  return 'lista_para_cerrar';
}

/**
 * D8: a folder can be closed when it is not closed, has nothing SUBMITTED or
 * PREAPPROVED_LF, and either its situation is `lista_para_cerrar` or the
 * template closing date has already passed (now > closing_date).
 */
export function isFolderClosable(input: {
  folderStatus: string;
  sections: readonly SituationSection[];
  closingDate: Date | null | undefined;
  now?: Date;
}): boolean {
  if (input.folderStatus === 'closed') return false;
  if (
    input.sections.some(
      (s) => s.status === S.SUBMITTED || s.status === S.PREAPPROVED_LF,
    )
  ) {
    return false;
  }
  if (
    computeFolderSituation(input.folderStatus, input.sections) ===
    'lista_para_cerrar'
  ) {
    return true;
  }
  const now = input.now ?? new Date();
  return !!input.closingDate && now > input.closingDate;
}
