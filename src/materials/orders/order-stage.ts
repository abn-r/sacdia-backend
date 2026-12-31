/**
 * Stage of an order in the panel queues (Materiales V2, contract §3.2).
 *
 *  review       = en_revision
 *  receipt      = aprobada with at least one pending receipt
 *  waiting_club = aprobada with none (the club has to pay and upload)
 *  deliver      = pagada
 *  closed       = entregada | cancelada
 */
export type Stage =
  'review' | 'receipt' | 'waiting_club' | 'deliver' | 'closed';

/** Days after which a step the Local Field owns counts as late. */
export const MATERIALS_LATE_DAYS = 7;

export function computeStage(estado: string, pendingReceipts: number): Stage {
  switch (estado) {
    case 'en_revision':
      return 'review';
    case 'aprobada':
      return pendingReceipts > 0 ? 'receipt' : 'waiting_club';
    case 'pagada':
      return 'deliver';
    default:
      return 'closed';
  }
}

/** Pieces of a line: pendiente / disponible → qty, parcial → qty_disponible, agotado → 0. */
export function linePieces(line: {
  qty: number;
  disponibilidad: string;
  qty_disponible: number | null;
}): number {
  if (line.disponibilidad === 'agotado') return 0;
  if (line.disponibilidad === 'parcial') return line.qty_disponible ?? 0;
  return line.qty;
}
