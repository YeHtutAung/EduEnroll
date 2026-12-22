import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

// ─── Header account control: does this tenant use account-bound tickets? ────
//
// The header shows Log in / My tickets only on tenants with at least one
// intake that has (or had) ticket protection on (design 2026-11-29, §2).
// Protection can't be switched off once an event has orders, so "ever" and
// "now" are the same question. Never throws: on any failure the header simply
// stays as it was, and /account still works by URL.
export async function tenantUsesTicketProtection(
  admin: SupabaseClient<Database>,
  tenantId: string,
): Promise<boolean> {
  try {
    const { data, error } = (await admin
      .from("intakes")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("ticket_protection", true)
      .limit(1)) as unknown as { data: unknown; error: unknown };
    if (error || !Array.isArray(data)) {
      console.error("[usesTicketProtection] intakes lookup failed");
      return false;
    }
    return data.length > 0;
  } catch {
    console.error("[usesTicketProtection] intakes lookup threw");
    return false;
  }
}
