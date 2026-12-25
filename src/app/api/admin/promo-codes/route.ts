import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { badRequest, requireAuth, requireOwner } from "@/lib/api";
import { createAdminClient } from "@/lib/supabase/admin";
import { promoCodeDbError } from "@/lib/promo/promoCodeErrors";
import {
  PROMO_CODE_COLUMNS,
  parsePromoCode,
  toColumns,
  toView,
  type PromoCodeResults,
  type PromoCodeRow,
} from "@/lib/promo/promoCode";

// Reads and writes use the signed-in user's client, so row-level security backs
// every check here. The signed bot is refused: it runs on the service-role client.

const ALLOWED_ROLES = new Set(["owner", "staff", "superadmin"]);
const forbidden = (message: string) => NextResponse.json({ error: "Forbidden", message }, { status: 403 });

type Reply<T> = { data: T | null; error: { code?: string; message?: string } | null };

// GET /api/admin/promo-codes: every code with its status and results, and the
// events the form offers. Owner and staff.
export async function GET() {
  const auth = await requireAuth();
  if (auth instanceof NextResponse) return auth;
  if (auth.isAgent || !ALLOWED_ROLES.has(auth.user.role)) return forbidden("Admin access required.");
  const { tenantId } = auth;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = auth.supabase as SupabaseClient<any>;

  const [codes, results, events, settings] = (await Promise.all([
    db.from("promo_codes").select(PROMO_CODE_COLUMNS).eq("tenant_id", tenantId).order("created_at", { ascending: false }),
    db.rpc("promo_code_results", { p_tenant_id: tenantId }),
    db.from("intakes").select("id, name").eq("tenant_id", tenantId).order("created_at", { ascending: false }),
    // Only service_role can read the switch. It is one row for the whole platform.
    createAdminClient().from("promo_settings" as never).select("enabled_at").single(),
  ])) as unknown as [
    Reply<PromoCodeRow[]>,
    Reply<Record<string, PromoCodeResults>>,
    Reply<{ id: string; name: string }[]>,
    Reply<{ enabled_at: string | null }>,
  ];

  // Never show zeros for figures that could not be read.
  const failed = [codes, results, events, settings].find((r) => r.error || !r.data);
  if (failed) {
    console.error("[promo-codes] list failed:", failed.error?.code ?? "no data");
    return NextResponse.json({ error: "Internal Server Error", message: "Could not load promo codes." }, { status: 500 });
  }

  const now = Date.now();
  return NextResponse.json(
    {
      enabled: settings.data!.enabled_at !== null,
      codes: codes.data!.map((row) => toView(row, results.data![row.id], now)),
      events: events.data,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

// POST /api/admin/promo-codes: create a code. Owner only.
export async function POST(request: NextRequest) {
  const auth = await requireOwner();
  if (auth instanceof NextResponse) return auth;
  if (auth.isAgent) return forbidden("Owner access required.");

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return badRequest("Invalid JSON.");
  const parsed = parsePromoCode(body as Record<string, unknown>);
  if ("error" in parsed) return badRequest(parsed.error);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = auth.supabase as SupabaseClient<any>;
  const { data, error } = (await db
    .from("promo_codes")
    .insert({ ...toColumns(parsed.input), tenant_id: auth.tenantId, created_by: auth.user.id })
    .select(PROMO_CODE_COLUMNS)
    .single()) as unknown as Reply<PromoCodeRow>;
  if (error || !data) return promoCodeDbError(error ?? {}, "create");

  return NextResponse.json(toView(data, undefined, Date.now()), { status: 201 });
}
