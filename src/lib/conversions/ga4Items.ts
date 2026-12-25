/** One ticket type in an order. `total` is the whole line, before any discount. */
export interface Ga4Line {
  id: string;
  name: string;
  quantity: number;
  total: number;
}

export type Ga4Item = { id: string; name: string; price: number; quantity: number };

/**
 * The items GA4 is sent, after each ticket type's promo discount. They always add
 * up to what the tickets cost. The discount is saved once per type, so lines of
 * one type are joined first. A line that can't be divided evenly by its quantity
 * goes as one item, with the quantity in its name, so no unit price is rounded.
 */
export function ga4Items(lines: Ga4Line[], discounts: Map<string, number>): Ga4Item[] {
  const byType = new Map<string, Ga4Line>();
  for (const line of lines) {
    const seen = byType.get(line.id);
    byType.set(line.id, seen
      ? { ...seen, quantity: seen.quantity + line.quantity, total: seen.total + line.total }
      : line);
  }
  return Array.from(byType.values()).map(({ id, name, quantity, total }) => {
    const net = total - (discounts.get(id) ?? 0);
    return net % quantity === 0
      ? { id, name, price: net / quantity, quantity }
      : { id, name: `${name} × ${quantity}`, price: net, quantity: 1 };
  });
}
