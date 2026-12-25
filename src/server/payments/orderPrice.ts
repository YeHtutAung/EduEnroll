import { NextResponse } from "next/server";
import type { createAdminClient } from "@/lib/supabase/admin";
import {
  loadPartialPayment,
  noBalanceRemaining,
  partialHistoryUnavailable,
} from "@/server/payments/partialPayment";
import { resolveOrderTotal, type EnrollmentLike, type PlatformFeeConfig } from "@/server/payments/platformFee";
import { ORDER_PRICE_COLUMNS, orderAmounts, type OrderAmounts, type OrderPriceRow } from "@/server/payments/orderAmounts";

// ─── The price a payment route charges ──────────────────────────────────────
//
// Every payment route calls priceForPayment BEFORE it calls a provider or saves
// a payment row. It works out the price, saves it on the order through
// lock_order_price, and returns what to charge. Design section 5.

type Admin = ReturnType<typeof createAdminClient>;

export type PaymentPrice = {
  ticketSubtotal: number;
  discount: number;
  /** The whole order's fee. */
  platformFee: number;
  /** The whole order: ticketSubtotal - discount + platformFee. */
  total: number;
  promoCode: string | null;
  /** What this payment asks for: the total, or the remaining balance. */
  charge: number;
  /** The fee this payment's row records. A remaining balance records none. */
  recordedFee: number;
  isRemainder: boolean;
};

type LockRow = {
  outcome: string;
  ticket_subtotal: number | null;
  discount: number | null;
  platform_fee: number | null;
};

type Options = {
  expectedTotal?: number;
  /** Tenant fee settings the route already read; saves a second query. */
  tenant?: PlatformFeeConfig;
  /**
   * "receipt" is a bank transfer the buyer may already have made, so a missing
   * balance or history never refuses it.
   */
  mode?: "gateway" | "receipt";
  /** Refuses an amount the provider can't take. Runs before the price is saved. */
  refuse?: (charge: number) => NextResponse | null;
};

const MAX_INT = 2_147_483_647;

/** The total the buyer was shown. Undefined when the page did not send one. */
export function readExpectedTotal(value: unknown): number | undefined | NextResponse {
  if (value === undefined || value === null) return undefined;
  const n = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= MAX_INT) return n;
  return NextResponse.json(
    { error: "Bad Request", message: "expected_total must be a whole number." },
    { status: 400 },
  );
}

const retryable = () =>
  NextResponse.json(
    { error: "Service Unavailable", message: "We could not confirm the price just now. Please try again." },
    { status: 503 },
  );

const CHANGED = {
  total_changed: {
    message: "The total has changed. Please check the new amount and try again.",
    message_mm: "စုစုပေါင်း ပမာဏ ပြောင်းလဲသွားပါသည်။ ပမာဏအသစ်ကို စစ်ဆေးပြီး ထပ်မံကြိုးစားပါ။",
  },
  price_changed: {
    message: "The ticket price has changed. Please apply your promo code again.",
    message_mm: "လက်မှတ်ဈေးနှုန်း ပြောင်းလဲသွားပါသည်။ ပရိုမိုကုဒ်ကို ထပ်မံထည့်သွင်းပါ။",
  },
} as const;

function changed(code: keyof typeof CHANGED, p: { ticketSubtotal: number; discount: number; platformFee: number }, due?: number) {
  const total = p.ticketSubtotal - p.discount + p.platformFee;
  return NextResponse.json(
    {
      error: "Conflict",
      code,
      ...CHANGED[code],
      ticket_subtotal: p.ticketSubtotal,
      discount_amount: p.discount,
      platform_fee: p.platformFee,
      total_amount: total,
      amount_due: due ?? total,
    },
    { status: 409 },
  );
}

async function loadHeldCode(supabase: Admin, enrollmentId: string) {
  try {
    const { data, error } = (await supabase
      .from("promo_redemptions" as never)
      .select("code, discount_amount")
      .eq("enrollment_id", enrollmentId)
      .maybeSingle()) as unknown as {
      data: { code: string; discount_amount: number } | null;
      error: { message: string } | null;
    };
    if (error) throw new Error(error.message);
    return { readable: true, code: data?.code ?? null, discount: data?.discount_amount ?? 0 };
  } catch (err) {
    console.error(`[order-price] discount lookup failed for ${enrollmentId}:`, err instanceof Error ? err.message : err);
    return { readable: false, code: null, discount: 0 };
  }
}

/** Null when it could not be read. */
async function hasSavedPrice(supabase: Admin, enrollmentId: string, tenantId: string): Promise<boolean | null> {
  try {
    const { data, error } = (await supabase
      .from("enrollments")
      .select("price_locked_at")
      .eq("id", enrollmentId)
      .eq("tenant_id", tenantId)
      .single()) as unknown as {
      data: { price_locked_at: string | null } | null;
      error: { message: string } | null;
    };
    if (error) throw new Error(error.message);
    return Boolean(data?.price_locked_at);
  } catch (err) {
    console.error(`[order-price] saved price lookup failed for ${enrollmentId}:`, err instanceof Error ? err.message : err);
    return null;
  }
}

export async function priceForPayment(
  supabase: Admin,
  enrollment: EnrollmentLike & { id: string; status: string },
  opts: Options = {},
): Promise<PaymentPrice | NextResponse> {
  const receipt = opts.mode === "receipt";

  if (!enrollment.classes && !enrollment.enrollment_items?.length) {
    return NextResponse.json(
      { error: "Internal Server Error", message: "Class data not found." },
      { status: 500 },
    );
  }

  // A part-paid order owes the saved balance, never a figure worked out again.
  let remaining: number | null = null;
  if (enrollment.status === "partial_payment") {
    const partial = await loadPartialPayment(supabase, enrollment.id);
    if (!partial && !receipt) return partialHistoryUnavailable();
    remaining = partial?.remaining ?? null;
    if (remaining !== null && remaining <= 0) {
      if (!receipt) return noBalanceRemaining();
      remaining = null;
    }
  }

  const held = await loadHeldCode(supabase, enrollment.id);
  const quote = await resolveOrderTotal(supabase, enrollment, { discount: held.discount, tenant: opts.tenant });

  const early = opts.refuse?.(remaining ?? quote.total);
  if (early) {
    // Today's quote is too low, but an order with a saved price is charged that
    // instead. The check below then runs on the amount really charged.
    if (remaining !== null) return early;
    const saved = await hasSavedPrice(supabase, enrollment.id, enrollment.tenant_id);
    if (saved === null) return retryable();
    if (!saved) return early;
  }

  const { data, error } = (await supabase.rpc("lock_order_price", {
    p_enrollment_id: enrollment.id,
    p_tenant_id: enrollment.tenant_id,
    p_subtotal: quote.ticketSubtotal,
    p_discount: held.readable ? held.discount : null,
    p_fee: quote.feeReadable ? quote.platformFee : null,
    p_expected_total: opts.expectedTotal ?? null,
    // `as never`: absent from the generated types, like the other payment RPCs.
  } as never)) as unknown as { data: LockRow[] | null; error: { message: string } | null };

  const row = data?.[0];
  if (error || !row) {
    console.error(`[order-price] lock failed for ${enrollment.id}: ${error?.message ?? "no row"}`);
    return retryable();
  }

  const figures = {
    ticketSubtotal: row.ticket_subtotal ?? quote.ticketSubtotal,
    discount: row.discount ?? 0,
    platformFee: row.platform_fee ?? 0,
  };
  let covered = true;

  switch (row.outcome) {
    case "locked":
    case "already_locked":
      break;
    case "not_covered":
      // Priced exactly as before promo codes existed. Such an order holds no code.
      covered = false;
      figures.platformFee = quote.platformFee;
      break;
    case "quote_changed":
      return changed("total_changed", figures);
    case "price_changed":
      return changed("price_changed", figures);
    case "not_payable":
      return NextResponse.json(
        { error: "Conflict", message: "This enrollment is not awaiting payment." },
        { status: 409 },
      );
    case "not_found":
      return NextResponse.json({ error: "Not Found", message: "Enrollment not found." }, { status: 404 });
    default:
      // quote_unavailable, missing_snapshot, or an outcome this code doesn't know.
      console.error(`[order-price] ${row.outcome} for ${enrollment.id}; no payment started`);
      return retryable();
  }

  const total = figures.ticketSubtotal - figures.discount + figures.platformFee;
  const charge = remaining ?? total;

  if (covered && opts.expectedTotal !== undefined && opts.expectedTotal !== charge) {
    return changed("total_changed", figures, charge);
  }
  const late = opts.refuse?.(charge);
  if (late) return late;

  return {
    ...figures,
    total,
    promoCode: held.code,
    charge,
    recordedFee: remaining === null ? figures.platformFee : 0,
    isRemainder: remaining !== null,
  };
}

/**
 * An order's ticket amounts for a message. A failed read falls back to the
 * figures the caller has: a message must not stop a payment being confirmed.
 */
export async function loadTicketAmounts(
  supabase: Admin,
  enrollmentId: string,
  liveSubtotal: number,
): Promise<OrderAmounts> {
  const live = { ticketSubtotal: liveSubtotal, feeIfUnpaid: 0 };
  try {
    const { data, error } = (await supabase
      .from("enrollments")
      .select(ORDER_PRICE_COLUMNS)
      .eq("id", enrollmentId)
      .maybeSingle()) as unknown as { data: OrderPriceRow | null; error: { message: string } | null };
    if (error) throw new Error(error.message);
    return orderAmounts(data ?? {}, live);
  } catch (err) {
    console.error(`[order-price] amounts lookup failed for ${enrollmentId}:`, err instanceof Error ? err.message : err);
    return orderAmounts({}, live);
  }
}
