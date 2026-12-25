import { NextRequest, NextResponse } from "next/server";
import { runnerRows } from "@/lib/enrollment/attendees";
import { requireAuth, notFound } from "@/lib/api";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Enrollment, Class, Intake, Payment } from "@/types/database";
import { orderAmounts, type OrderPriceRow } from "@/server/payments/orderAmounts";

const SIGNED_URL_EXPIRES_IN = 3600; // 1 hour
const PROOF_BUCKET = "payment-proofs";

type EnrollmentJoined = Enrollment & OrderPriceRow & {
  classes:
    | (Pick<Class, "level" | "fee_amount"> & {
        intakes: Pick<Intake, "name"> | null;
      })
    | null;
};

// ─── GET /api/admin/students/[id] ────────────────────────────────────────────
// Returns full enrollment detail for a single enrollment by ID.
// Includes nrc_number, email, and most recent payment with a signed proof URL.
//
// [id] = enrollment UUID (enrollment_id in the StudentRow type)

export async function GET(
  _req: NextRequest,
  { params }: { params: { id: string } },
) {
  const auth = await requireAuth();
  if (auth instanceof NextResponse) return auth;
  const { supabase, tenantId } = auth;

  const { data: row, error } = await supabase
    .from("enrollments")
    .select(
      `
      *,
      classes (
        level,
        fee_amount,
        intakes ( name )
      ),
      promo_redemptions ( code, discount_amount )
    `,
    )
    .eq("id", params.id)
    .eq("tenant_id", tenantId)
    .single() as { data: EnrollmentJoined | null; error: unknown };

  if (error || !row) return notFound("Enrollment");

  // Fetch most recent payment (if any)
  const { data: payment } = await supabase
    .from("payments")
    .select("*")
    .eq("enrollment_id", row.id)
    .order("created_at", { ascending: false })
    .limit(1)
    .single() as { data: Payment | null; error: unknown };

  // Generate signed URL for proof image
  let proof_signed_url: string | null = null;
  if (payment?.proof_image_url) {
    const adminClient = createAdminClient();
    const { data: signed } = await adminClient.storage
      .from(PROOF_BUCKET)
      .createSignedUrl(payment.proof_image_url, SIGNED_URL_EXPIRES_IN);
    proof_signed_url = signed?.signedUrl ?? null;
  }

  // ── Cart enrollment: fetch items + intake from enrollment_items ──
  let cartItems: { class_level: string; quantity: number; fee_amount: number; subtotal: number }[] | null = null;
  // class_id → tier name, for the runners list.
  const tierByClass = new Map<string, string>();
  if (row.class_id && row.classes?.level) tierByClass.set(row.class_id, row.classes.level);
  let cartIntakeName: string | null = null;
  let cartIntakeId: string | null = null;
  let cartTotalFee: number | null = null;

  if (row.class_id === null) {
    const { data: items } = await supabase
      .from("enrollment_items")
      .select("class_id, quantity, fee_amount, classes(level, intake_id, intakes(name))")
      .eq("enrollment_id", row.id) as {
      data: { class_id: string; quantity: number; fee_amount: number; classes: { level: string; intake_id: string; intakes: { name: string } | null } | null }[] | null;
      error: unknown;
    };

    if (items && items.length > 0) {
      for (const i of items) if (i.classes?.level) tierByClass.set(i.class_id, i.classes.level);
      cartItems = items.map((i) => ({
        class_level: i.classes?.level ?? "Unknown",
        quantity: i.quantity,
        fee_amount: i.fee_amount,
        subtotal: i.fee_amount * i.quantity,
      }));
      cartTotalFee = cartItems.reduce((sum, i) => sum + i.subtotal, 0);
      cartIntakeName = items[0]?.classes?.intakes?.name ?? null;
      cartIntakeId = items[0]?.classes?.intake_id ?? null;
    }
  }

  // Fetch form field definitions for this enrollment's intake
  const classId = row.class_id;
  const intakeId = classId
    ? await (async () => {
        const { data: cls } = await supabase
          .from("classes")
          .select("intake_id")
          .eq("id", classId)
          .single() as { data: { intake_id: string } | null; error: unknown };
        return cls?.intake_id ?? null;
      })()
    : cartIntakeId;

  let formFieldDefs: { field_key: string; field_label: string; field_type: string; per_attendee: boolean }[] = [];
  if (intakeId) {
    const { data: fields } = await supabase
      .from("intake_form_fields")
      .select("field_key, field_label, field_type, per_attendee")
      .eq("intake_id", intakeId)
      .order("sort_order", { ascending: true }) as {
      data: typeof formFieldDefs | null;
      error: unknown;
    };
    formFieldDefs = fields ?? [];
  }

  // For cart: join class levels; for single: use class join
  const classLevel = cartItems
    ? cartItems.map((i) => i.class_level).join(", ")
    : (row.classes?.level ?? null);

  const intakeName = row.classes?.intakes?.name ?? cartIntakeName;

  const feeAmount = cartTotalFee ?? (row.classes?.fee_amount != null
    ? row.classes.fee_amount * (row.quantity ?? 1)
    : null);

  const amounts = orderAmounts(row, { ticketSubtotal: feeAmount ?? 0, feeIfUnpaid: 0 });

  return NextResponse.json({
    enrollment_id:   row.id,
    enrollment_ref:  row.enrollment_ref,
    student_name_en: row.student_name_en,
    student_name_mm: row.student_name_mm ?? null,
    nrc_number:      row.nrc_number ?? null,
    phone:           row.phone,
    email:           row.email ?? null,
    // Set on an account order: its email is the account's, so Edit Email is hidden.
    buyer_id:        row.buyer_id ?? null,
    form_data:       (row as unknown as Record<string, unknown>).form_data ?? {},
    form_fields:     formFieldDefs,
    status:          row.status,
    enrolled_at:     row.enrolled_at,
    // Physical ticket handed over (whole order). Not the order or payment status.
    collected_at:      row.collected_at ?? null,
    collected_by_name: row.collected_by_name ?? null,
    class_level:     classLevel,
    intake_name:     intakeName,
    // Tickets after any promo discount.
    fee_amount:         feeAmount === null ? null : amounts.netTickets,
    ticket_subtotal:    feeAmount === null ? null : amounts.ticketSubtotal,
    discount_amount:    amounts.discount,
    promo_code:         amounts.promoCode,
    items:           cartItems,
    runners:         runnerRows(
      (row as unknown as Record<string, unknown>).attendees,
      (classId) => tierByClass.get(classId) ?? "",
    ),
    payment: payment
      ? {
          id:               payment.id,
          status:           payment.status,
          payment_method:   payment.payment_method ?? null,
          payment_ref:      payment.payment_ref ?? null,
          amount:       payment.amount,
          bank_reference:      payment.bank_reference ?? null,
          payer_institution:   payment.payer_institution ?? null,
          submitted_at:        payment.created_at,
          verified_at:      payment.verified_at ?? null,
          proof_signed_url,
        }
      : null,
  });
}
