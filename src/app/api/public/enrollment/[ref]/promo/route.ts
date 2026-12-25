import { NextRequest, NextResponse } from "next/server";
import { resolveTenantId } from "@/lib/api";
import { PROMO_REFUSALS, refusalFor, type PromoRefusal } from "@/lib/promo/promoOutcome";
import { clientIpFrom, publicEnrollmentLookupLimiter } from "@/lib/rateLimit";
import { createAdminClient } from "@/lib/supabase/admin";
import { limitPromoTry } from "@/server/promo/promoLimits";

// ─── /api/public/enrollment/[ref]/promo ─────────────────────────────────────
// POST {code} applies a promo code, replacing any the order holds. DELETE
// removes it. The database functions decide; this route looks the order up,
// counts tries and words the answer.
//
// The reference is the only credential, so failed lookups spend the same
// per-address budget as GET /api/public/enrollment/[ref]. Do not remove that
// without replacing it.

type Admin = ReturnType<typeof createAdminClient>;
type Params = { params: { ref: string } };

const NO_STORE = { "Cache-Control": "no-store" };

function refuse(reason: PromoRefusal, headers: Record<string, string> = {}) {
  const { status, message, message_mm } = PROMO_REFUSALS[reason];
  return NextResponse.json(
    { error: "Promo code refused", code: reason, message, message_mm },
    { status, headers: { ...NO_STORE, ...headers } },
  );
}

/** The order on the tenant this request arrived at, or the answer to send. */
async function findOrder(
  request: NextRequest,
  ref: string,
): Promise<{ supabase: Admin; tenantId: string; orderId: string } | NextResponse> {
  const clientIp = clientIpFrom(request.headers);
  if (publicEnrollmentLookupLimiter.isBlocked(clientIp)) {
    return refuse("too_many_tries", { "Retry-After": String(publicEnrollmentLookupLimiter.retryAfter(clientIp)) });
  }

  const tenantId = await resolveTenantId();
  if (tenantId instanceof NextResponse) return tenantId;

  const supabase = createAdminClient();
  const { data, error } = (await supabase
    .from("enrollments")
    .select("id")
    .eq("enrollment_ref", ref.trim())
    .eq("tenant_id", tenantId)
    .maybeSingle()) as { data: { id: string } | null; error: { code?: string } | null };

  if (error) {
    // A fault is not a miss: an outage must not spend the buyers' budget.
    console.error("[promo] order lookup failed:", error.code ?? "unknown");
    return refuse("unavailable");
  }
  if (!data) {
    publicEnrollmentLookupLimiter.recordMiss(clientIp);
    return refuse("not_found");
  }
  return { supabase, tenantId, orderId: data.id };
}

export async function POST(request: NextRequest, { params }: Params) {
  const order = await findOrder(request, params.ref);
  if (order instanceof NextResponse) return order;

  const body = (await request.json().catch(() => null)) as { code?: unknown } | null;
  const code = typeof body?.code === "string" ? body.code.trim() : "";
  if (!code) return refuse("empty");

  const allowed = await limitPromoTry(order.supabase, order.orderId, request.headers);
  if (allowed === "limited") return refuse("too_many_tries");
  if (allowed !== "ok") {
    console.error("[promo] rate limiter unavailable; code not applied");
    return refuse("unavailable");
  }

  const { data, error } = (await order.supabase.rpc("apply_promo_code" as never, {
    p_enrollment_id: order.orderId,
    p_tenant_id: order.tenantId,
    p_code: code,
  } as never)) as unknown as {
    data: { outcome: string; code: string | null; discount_amount: number | null }[] | null;
    error: { message: string } | null;
  };
  const row = data?.[0];
  if (!error && row?.outcome === "applied") {
    return NextResponse.json({ promo_code: row.code, discount_amount: row.discount_amount }, { headers: NO_STORE });
  }
  const reason = refusalFor(error ? null : row?.outcome);
  if (reason === "unavailable") console.error("[promo] apply failed:", error?.message ?? row?.outcome ?? "no row");
  return refuse(reason);
}

// Not counted as a try: it reveals nothing about codes, and a buyer whose code
// stopped working must always be able to remove it and pay.
export async function DELETE(request: NextRequest, { params }: Params) {
  const order = await findOrder(request, params.ref);
  if (order instanceof NextResponse) return order;

  const { data, error } = (await order.supabase.rpc("remove_promo_code" as never, {
    p_enrollment_id: order.orderId,
    p_tenant_id: order.tenantId,
  } as never)) as unknown as { data: string | null; error: { message: string } | null };
  if (!error && data === "removed") {
    return NextResponse.json({ promo_code: null, discount_amount: 0 }, { headers: NO_STORE });
  }
  const reason = refusalFor(error ? null : data);
  if (reason === "unavailable") console.error("[promo] remove failed:", error?.message ?? data ?? "no answer");
  return refuse(reason);
}
