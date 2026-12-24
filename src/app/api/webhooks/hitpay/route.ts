import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import hitpay from "@/lib/hitpay";
import { issueTicketsForEnrollment } from "@/server/tickets/issueTickets";
import { dispatchPaymentApproved } from "@/server/notifications/dispatchPaymentApproved";
import { resolveEmailFromFormData, resolvePhoneFromFormData } from "@/lib/utils";
import { loadTicketAmounts } from "@/server/payments/orderPrice";

// ─── POST /api/webhooks/hitpay ────────────────────────────────────────────────
// HitPay payment webhook. Verifies HMAC-SHA256 signature, confirms enrollment.
// Always returns 200 — HitPay retries on non-200.

export async function POST(request: NextRequest) {
  const bodyText = await request.text();
  const signature = request.headers.get("hitpay-signature");

  // ── 1. Verify signature ────────────────────────────────────────────────────
  // HitPay sends application/json with HMAC-SHA256 in Hitpay-Signature header.
  if (!signature) {
    console.warn("[hitpay-webhook] Missing Hitpay-Signature header");
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const isValid = hitpay.verifyWebhook(bodyText, signature);
    if (!isValid) {
      console.warn("[hitpay-webhook] Invalid signature");
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
  } catch {
    console.warn("[hitpay-webhook] Signature verification error");
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // ── 2. Parse payload ───────────────────────────────────────────────────────
  let payload: ReturnType<typeof hitpay.parseWebhookPayload>;
  try {
    payload = hitpay.parseWebhookPayload(bodyText);
  } catch {
    console.warn("[hitpay-webhook] Failed to parse payload");
    return NextResponse.json({ ok: true });
  }

  const supabase = createAdminClient();

  // ── 3. Handle failed status ────────────────────────────────────────────────
  if (payload.status === "failed") {
    const { data: payment } = (await supabase
      .from("payments")
      .select("id")
      .eq("hitpay_payment_id", payload.id)
      .single()) as { data: { id: string } | null; error: unknown };

    if (payment) {
      await supabase
        .from("payments")
        .update({ status: "rejected" } as never)
        .eq("id", payment.id);
    }
    return NextResponse.json({ ok: true });
  }

  // ── 4. Only process completed ──────────────────────────────────────────────
  if (payload.status !== "completed") {
    return NextResponse.json({ ok: true });
  }

  // ── 5. Find payment by hitpay_payment_id ──────────────────────────────────
  const { data: payment } = (await supabase
    .from("payments")
    .select("id, enrollment_id, amount, status")
    .eq("hitpay_payment_id", payload.id)
    .single()) as {
    data: { id: string; enrollment_id: string; amount: number; status: string } | null;
    error: unknown;
  };

  if (!payment) {
    console.warn("[hitpay-webhook] Payment not found for hitpay_payment_id:", payload.id);
    return NextResponse.json({ ok: true });
  }

  // ── 6. Replay guard ────────────────────────────────────────────────────────
  // Settlement happens once; fulfilment does not. This branch was returning
  // before reaching issuance, leaving verified orders ticketless. Only a
  // verified payment fulfils — a rejected one must never mint an admission.
  // Failure is logged and acknowledged, not retried (durable retry is #186).
  if (payment.status === "verified" || payment.status === "rejected") {
    if (payment.status === "verified") {
      try {
        await issueTicketsForEnrollment(payment.enrollment_id);
      } catch (err) {
        console.error("[tickets] replay fulfilment failed:", err);
      }
    }
    return NextResponse.json({ ok: true });
  }

  // ── 7. Confirm payment + enrollment ───────────────────────────────────────
  const now = new Date().toISOString();

  await supabase
    .from("payments")
    .update({ status: "verified", verified_at: now, received_amount: payment.amount } as never)
    .eq("id", payment.id);

  await supabase
    .from("enrollments")
    .update({ status: "confirmed" } as never)
    .eq("id", payment.enrollment_id);

  try {
    await issueTicketsForEnrollment(payment.enrollment_id);
  } catch (err) {
    console.error("[tickets] issueTicketsForEnrollment failed:", err);
  }

  // ── 8. Fetch notification data ─────────────────────────────────────────────
  const { data: enrollment } = (await supabase
    .from("enrollments")
    .select(
      "tenant_id, telegram_chat_id, email, phone, enrollment_ref, student_name_en, class_id, quantity, form_data, messenger_psid",
    )
    .eq("id", payment.enrollment_id)
    .single()) as {
    data: {
      tenant_id: string;
      telegram_chat_id: string | null;
      email: string | null;
      phone: string | null;
      enrollment_ref: string;
      student_name_en: string;
      class_id: string | null;
      quantity: number | null;
      form_data: Record<string, string> | null;
      messenger_psid: string | null;
    } | null;
    error: unknown;
  };

  if (!enrollment) return NextResponse.json({ ok: true });

  // Use the configured app origin, not the inbound Host header (spoofable).
  const appOrigin = process.env.NEXT_PUBLIC_APP_URL ?? "https://kuunyi.com";
  const statusUrl = `${appOrigin}/status?ref=${enrollment.enrollment_ref}`;

  const { data: tenantInfo } = (await supabase
    .from("tenants")
    .select("name, org_type, logo_url, currency, sms_on_payment")
    .eq("id", enrollment.tenant_id)
    .single()) as {
    data: {
      name: string;
      org_type: string;
      logo_url: string | null;
      currency: string;
      sms_on_payment: boolean;
    } | null;
    error: unknown;
  };

  const tenantCurrency = tenantInfo?.currency ?? "SGD";
  let classLevel = "Ticket";
  let feeFormatted: string | undefined;
  const isCart = enrollment.class_id === null;

  if (isCart) {
    const { data: items } = (await supabase
      .from("enrollment_items")
      .select("quantity, fee_amount, classes(level)")
      .eq("enrollment_id", payment.enrollment_id)) as {
      data: { quantity: number; fee_amount: number; classes: { level: string } | null }[] | null;
      error: unknown;
    };
    if (items && items.length > 0) {
      classLevel = items
        .map((i) => (i.quantity > 1 ? `${i.classes?.level ?? "?"} x${i.quantity}` : (i.classes?.level ?? "?")))
        .join(", ");
      const subtotal = items.reduce((s, i) => s + i.fee_amount * i.quantity, 0);
      const total = (await loadTicketAmounts(supabase, payment.enrollment_id, subtotal)).netTickets;
      feeFormatted = `${String(total).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} ${tenantCurrency}`;
    }
  } else {
    const { data: cls } = (await supabase
      .from("classes")
      .select("level, fee_amount")
      .eq("id", enrollment.class_id!)
      .single()) as { data: { level: string; fee_amount: number } | null; error: unknown };
    if (cls) {
      classLevel = cls.level;
      const subtotal = cls.fee_amount * (enrollment.quantity ?? 1);
      const total = (await loadTicketAmounts(supabase, payment.enrollment_id, subtotal)).netTickets;
      feeFormatted = `${String(total).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} ${tenantCurrency}`;
    }
  }

  // ── 9. Dispatch notifications ──────────────────────────────────────────────
  await dispatchPaymentApproved({
    tenantId: enrollment.tenant_id,
    enrollmentId: payment.enrollment_id,
    enrollmentRef: enrollment.enrollment_ref,
    studentName: enrollment.student_name_en || "Student",
    classLevel,
    feeFormatted,
    statusUrl,
    paymentUrl: statusUrl,
    currency: tenantCurrency,
    email: enrollment.email || resolveEmailFromFormData(enrollment.form_data),
    phone: enrollment.phone || resolvePhoneFromFormData(enrollment.form_data),
    messengerPsid: enrollment.messenger_psid,
    telegramChatId: enrollment.telegram_chat_id,
    classId: enrollment.class_id,
    tenantName: tenantInfo?.name,
    orgType: tenantInfo?.org_type,
    logoUrl: tenantInfo?.logo_url ?? undefined,
    smsOnPayment: tenantInfo?.sms_on_payment,
  });

  return NextResponse.json({ ok: true });
}
