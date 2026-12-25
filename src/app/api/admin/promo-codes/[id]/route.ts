import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { badRequest, notFound, requireOwner } from "@/lib/api";
import { promoCodeDbError } from "@/lib/promo/promoCodeErrors";
import {
  LOCKED_FIELDS,
  LOCKED_MESSAGE,
  PROMO_CODE_COLUMNS,
  changedFields,
  isPromoId,
  parsePromoCode,
  rowToInput,
  toColumns,
  type PromoCodeRow,
} from "@/lib/promo/promoCode";

type Context = { params: { id: string } };
type Reply<T> = { data: T | null; error: { code?: string; message?: string } | null };

async function ownerOf(params: Context["params"]) {
  const auth = await requireOwner();
  if (auth instanceof NextResponse) return auth;
  if (auth.isAgent) {
    return NextResponse.json({ error: "Forbidden", message: "Owner access required." }, { status: 403 });
  }
  if (!isPromoId(params.id)) return notFound("Promo code");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { db: auth.supabase as SupabaseClient<any>, tenantId: auth.tenantId };
}

// PATCH /api/admin/promo-codes/[id]: change any of the form's fields, or just
// { is_active } to pause and resume. Owner only.
export async function PATCH(request: NextRequest, { params }: Context) {
  const ctx = await ownerOf(params);
  if (ctx instanceof NextResponse) return ctx;
  const { db, tenantId } = ctx;

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return badRequest("Invalid JSON.");

  const found = (await db
    .from("promo_codes").select(PROMO_CODE_COLUMNS)
    .eq("id", params.id).eq("tenant_id", tenantId)
    .maybeSingle()) as unknown as Reply<PromoCodeRow>;
  if (found.error) return promoCodeDbError(found.error, "read");
  if (!found.data) return notFound("Promo code");

  // Check the code as it would be after the change: "50" is fine as an amount
  // and "150" is not as a percentage, whichever of the two fields was sent.
  const before = rowToInput(found.data);
  const parsed = parsePromoCode({ ...before, ...(body as Record<string, unknown>) });
  if ("error" in parsed) return badRequest(parsed.error);

  // Write only what changed, so pausing in one tab can't undo an edit in another.
  const changes = changedFields(before, parsed.input);
  if (Object.keys(changes).length === 0) return NextResponse.json({ ok: true });
  if (found.data.first_applied_at !== null && LOCKED_FIELDS.some((f) => f in changes)) {
    return NextResponse.json({ error: "Conflict", message: LOCKED_MESSAGE }, { status: 409 });
  }

  const saved = (await db
    .from("promo_codes").update(toColumns(changes))
    .eq("id", params.id).eq("tenant_id", tenantId)
    .select("id").maybeSingle()) as unknown as Reply<{ id: string }>;
  if (saved.error) return promoCodeDbError(saved.error, "update");
  if (!saved.data) return notFound("Promo code");
  return NextResponse.json({ ok: true });
}

// DELETE /api/admin/promo-codes/[id]: only a code no buyer ever applied; the
// database refuses any other. Owner only.
export async function DELETE(_request: NextRequest, { params }: Context) {
  const ctx = await ownerOf(params);
  if (ctx instanceof NextResponse) return ctx;

  const gone = (await ctx.db
    .from("promo_codes").delete()
    .eq("id", params.id).eq("tenant_id", ctx.tenantId)
    .select("id").maybeSingle()) as unknown as Reply<{ id: string }>;
  if (gone.error) return promoCodeDbError(gone.error, "delete");
  if (!gone.data) return notFound("Promo code");
  return new NextResponse(null, { status: 204 });
}
