/**
 * Stock thresholds shared with the app card (`product_card.dart`): 0 is
 * sold out, 1..MATERIALS_LOW_STOCK_MAX is low, anything above is available.
 */
export const MATERIALS_LOW_STOCK_MAX = 5;

export type StockState = 'agotado' | 'pocas' | 'disponible';

export function stockStateOf(stock: number): StockState {
  if (stock <= 0) return 'agotado';
  if (stock <= MATERIALS_LOW_STOCK_MAX) return 'pocas';
  return 'disponible';
}
