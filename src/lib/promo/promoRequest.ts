import { PROMO_REFUSALS, type PromoMessage } from "@/lib/promo/promoOutcome";

/**
 * Applies a code to an order, or removes the one it holds when `code` is null.
 * Null on success, otherwise what to tell the buyer. Never works out a price:
 * the page reads the new total from the server afterwards.
 */
export async function changePromoCode(orderRef: string, code: string | null): Promise<PromoMessage | null> {
  try {
    const res = await fetch(`/api/public/enrollment/${encodeURIComponent(orderRef)}/promo`, {
      method: code === null ? "DELETE" : "POST",
      ...(code === null
        ? {}
        : { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) }),
    });
    if (res.ok) return null;
    const body = (await res.json().catch(() => null)) as Partial<PromoMessage> | null;
    return body?.message
      ? { message: body.message, message_mm: body.message_mm ?? "" }
      : PROMO_REFUSALS.unavailable;
  } catch {
    return PROMO_REFUSALS.unavailable;
  }
}
