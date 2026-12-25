import type { createAdminClient } from "@/lib/supabase/admin";

type Admin = ReturnType<typeof createAdminClient>;

export type PromoOrder = {
  tenantId: string;
  status: string;
  /** enrollments.enrolled_at: the same time apply_promo_code compares. */
  enrolledAt: string | null | undefined;
  /** Its price is saved, or it has a payment row. */
  paymentStarted: boolean;
  /** The events its tickets belong to. */
  intakeIds: (string | null | undefined)[];
};

/**
 * Whether to offer the code box: promo codes are on for this order, and the
 * organiser has a code that could work on it. apply_promo_code still decides.
 *
 * Never throws and never blocks: a failed read hides the box, and the order can
 * be paid as usual.
 */
export async function promoAvailable(supabase: Admin, order: PromoOrder): Promise<boolean> {
  if (order.status !== "pending_payment" || order.paymentStarted || !order.enrolledAt) return false;
  const intakeIds = [...new Set(order.intakeIds.filter((id): id is string => Boolean(id)))];
  if (intakeIds.length === 0) return false;

  try {
    const settings = (await supabase
      .from("promo_settings" as never)
      .select("enabled_at")
      .maybeSingle()) as unknown as { data: { enabled_at: string | null } | null; error: { message: string } | null };
    if (settings.error) throw new Error(settings.error.message);
    const enabledAt = settings.data?.enabled_at;
    if (!enabledAt || Date.parse(order.enrolledAt) < Date.parse(enabledAt)) return false;

    const now = new Date().toISOString();
    const codes = (await supabase
      .from("promo_codes" as never)
      .select("id")
      .eq("tenant_id", order.tenantId)
      .eq("is_active", true)
      .or(`intake_id.is.null,intake_id.in.(${intakeIds.join(",")})`)
      .or(`starts_at.is.null,starts_at.lte.${now}`)
      .or(`ends_at.is.null,ends_at.gt.${now}`)
      .limit(1)) as unknown as { data: { id: string }[] | null; error: { message: string } | null };
    if (codes.error) throw new Error(codes.error.message);
    return (codes.data ?? []).length > 0;
  } catch (err) {
    console.error("[promo] could not tell whether to offer the code box:", err instanceof Error ? err.message : err);
    return false;
  }
}
