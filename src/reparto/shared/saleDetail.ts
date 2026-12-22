import type { StreetOrderItem } from '../types';

/**
 * De qué fue una venta, para mostrar al lado de sus cuotas: la descripción que le pusieron o,
 * si no tiene, sus productos ("2 × Pala + Caja porta herramientas").
 * Con `withoutCodes` saca los "(cód. 123)" para que entre en una línea.
 */
export function saleDetail(
  sale: { description?: string | null; items?: StreetOrderItem[] | null },
  opts: { withoutCodes?: boolean } = {}
): string {
  const text = sale.description?.trim()
    || (sale.items ?? []).map((it) => `${it.quantity > 1 ? `${it.quantity} × ` : ''}${it.description}`).join(' + ');
  return opts.withoutCodes ? stripCodes(text) : text;
}

export function stripCodes(text: string): string {
  return text.replace(/\s*\(c[oó]d\.?[^)]*\)/gi, '').replace(/\s{2,}/g, ' ').trim();
}
