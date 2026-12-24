/**
 * What a payment route says when the total is not the one the buyer was shown
 * (409, design section 5). The page shows `amount_due` and the buyer presses
 * Pay again; nothing is charged until they do.
 */
export type ChangedAmounts = {
  ticket_subtotal: number;
  discount_amount: number;
  platform_fee: number;
  total_amount: number;
  /** What the next payment asks for: the total, or a part-paid order's balance. */
  amount_due: number;
};

export function changedAmounts(body: unknown): ChangedAmounts | null {
  const b = body as (ChangedAmounts & { code?: string }) | null;
  if (b?.code !== "total_changed" && b?.code !== "price_changed") return null;
  return typeof b.amount_due === "number" ? b : null;
}
