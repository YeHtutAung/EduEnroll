import { NextRequest, NextResponse } from "next/server";
import { requireAuth, notFound } from "@/lib/api";
import { createAdminClient } from "@/lib/supabase/admin";

// ─── /api/admin/enrollments/[id]/collected ─────────────────────────────────
// The buyer has taken their PHYSICAL ticket(s) for the whole order.
//
// POST   — any staff member marks a confirmed order collected.
// DELETE — only the tenant owner undoes it (a mistaken press).
//
// Neither touches the order status, the payment, or tickets.status. While an
// order is collected its e-ticket QRs do not admit at the gate (/api/scans).

interface CollectedState {
  collected_at: string | null;
  collected_by_name: string | null;
}

const SELECT = "collected_at, collected_by_name";

function forbidAgent() {
  // The mark records the person who handed the ticket over. The bot is not a person.
  return NextResponse.json(
    { error: "Forbidden", message: "Only a signed-in staff member can do this." },
    { status: 403 },
  );
}

function failed(step: string) {
  console.error(`[collected] ${step} failed`);
  return NextResponse.json({ error: "Could not update the order." }, { status: 500 });
}

export async function POST(
  _request: NextRequest,
  { params }: { params: { id: string } },
) {
  const auth = await requireAuth();
  if (auth instanceof NextResponse) return auth;
  const { tenantId, user, isAgent } = auth;
  if (isAgent) return forbidAgent();

  const admin = createAdminClient();

  // One conditional update: only a confirmed order that is not yet collected
  // changes, so two staff pressing at once can't overwrite each other.
  const { data: updated, error: updateError } = (await admin
    .from("enrollments")
    .update({
      collected_at: new Date().toISOString(),
      collected_by: user.id,
      collected_by_name: user.full_name?.trim() || user.email,
    } as never)
    .eq("id", params.id)
    .eq("tenant_id", tenantId)
    .eq("status", "confirmed")
    .is("collected_at", null)
    .select(SELECT)) as unknown as { data: CollectedState[] | null; error: unknown };

  if (updateError) return failed("collect");
  if (updated && updated.length > 0) return NextResponse.json(updated[0]);

  // Nothing changed: say why.
  const { data: current, error: lookupError } = (await admin
    .from("enrollments")
    .select(`status, ${SELECT}`)
    .eq("id", params.id)
    .eq("tenant_id", tenantId)
    .maybeSingle()) as unknown as {
    data: (CollectedState & { status: string }) | null;
    error: unknown;
  };
  if (lookupError) return failed("lookup");
  if (!current) return notFound("Enrollment");
  if (current.collected_at) {
    return NextResponse.json(
      {
        error: "Conflict",
        message: "This order is already collected.",
        collected_at: current.collected_at,
        collected_by_name: current.collected_by_name,
      },
      { status: 409 },
    );
  }
  return NextResponse.json(
    { error: "Conflict", message: "Only confirmed orders can be collected." },
    { status: 409 },
  );
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: { id: string } },
) {
  const auth = await requireAuth();
  if (auth instanceof NextResponse) return auth;
  const { tenantId, user, isAgent } = auth;
  if (isAgent) return forbidAgent();

  // Undo puts a QR back into service at the gate, so only the owner may.
  if (user.role !== "owner") {
    return NextResponse.json(
      { error: "Forbidden", message: "Only the owner can undo a collected ticket." },
      { status: 403 },
    );
  }

  const admin = createAdminClient();
  const { data: updated, error: updateError } = (await admin
    .from("enrollments")
    .update({ collected_at: null, collected_by: null, collected_by_name: null } as never)
    .eq("id", params.id)
    .eq("tenant_id", tenantId)
    .select("id")) as unknown as { data: { id: string }[] | null; error: unknown };

  if (updateError) return failed("undo");
  if (!updated || updated.length === 0) return notFound("Enrollment");
  return NextResponse.json({ collected_at: null, collected_by_name: null });
}
