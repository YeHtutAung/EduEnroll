import { NextRequest, NextResponse } from "next/server";
import { loadEmailRunners } from "@/server/notifications/eventEmailRunners";
import { createAdminClient } from "@/lib/supabase/admin";
import mmpay from "@/lib/mmpay";
import { issueTicketsForEnrollment } from "@/server/tickets/issueTickets";
import { sendEmail, enrollmentApprovedEmail } from "@/lib/email";
import { sendTelegramStatusNotification } from "@/lib/telegram/notify";
import { sendChannelInviteIfEligible } from "@/lib/telegram/channel-invite";
import { resolveEmailFromFormData, resolvePhoneFromFormData } from "@/lib/utils";
import { sendSms } from "@/lib/sms";
import {
  accountTicketsUrl,
  buildTicketEmailParts,
  NO_TICKET_EMAIL_PARTS,
} from "@/server/tickets/eticketEmailAttachment";
import { tenantLinkOrigin } from "@/lib/origin";
import { loadEventEmailTerms } from "@/server/notifications/eventEmailTerms";
import { loadEventEmailImages } from "@/server/notifications/eventEmailImages";
import { loadTicketAmounts } from "@/server/payments/orderPrice";

// ─── POST /api/webhooks/mmpay ─────────────────────────────────
// MyanMyanPay webhook callback handler.
// Verifies HMAC signature, then updates payment + enrollment status.

export async function POST(request: NextRequest) {
  // ── 1. Read headers and body ───────────────────────────────
  const signature = request.headers.get("x-mmpay-signature") ?? "";
  const nonce = request.headers.get("x-mmpay-nonce") ?? "";
  const bodyText = await request.text();

  // ── 2. Verify HMAC signature ───────────────────────────────
  const isValid = await mmpay.verifyCb(bodyText, nonce, signature);
  if (!isValid) {
    console.warn("[mmqr-webhook] Invalid signature");
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // ── 3. Parse payload ───────────────────────────────────────
  let payload: {
    orderId: string;
    amount: number;
    currency: string;
    vendor: string;
    method: string;
    status: "PENDING" | "SUCCESS" | "FAILED" | "REFUNDED";
    condition: string;
    transactionRefId: string;
  };

  try {
    payload = JSON.parse(bodyText);
  } catch {
    return NextResponse.json({ error: "Bad Request" }, { status: 400 });
  }

  const supabase = createAdminClient();

  // ── 4. Find payment by payment_ref ─────────────────────────
  const { data: payment } = (await supabase
    .from("payments")
    .select("id, enrollment_id, status")
    .eq("payment_ref", payload.orderId)
    .single()) as {
    data: { id: string; enrollment_id: string; status: string } | null;
    error: unknown;
  };

  if (!payment) {
    console.warn("[mmqr-webhook] Payment not found for orderId:", payload.orderId);
    return NextResponse.json({ error: "Not Found" }, { status: 404 });
  }

  // Skip if payment already finalized
  if (payment.status === "verified" || payment.status === "rejected") {
    return NextResponse.json({ message: "Already processed" }, { status: 200 });
  }

  // ── 5. Update based on status ──────────────────────────────
  if (payload.status === "SUCCESS") {
    // Update payment to verified
    await supabase
      .from("payments")
      .update({
        mmqr_status: "SUCCESS",
        status: "verified",
        paid_at: new Date().toISOString(),
        bank_reference: payload.transactionRefId,
      } as never)
      .eq("id", payment.id);

    // Update enrollment to confirmed
    await supabase
      .from("enrollments")
      .update({ status: "confirmed" } as never)
      .eq("id", payment.enrollment_id);

    try {
      await issueTicketsForEnrollment(payment.enrollment_id);
    } catch (err) {
      console.error("[tickets] issueTicketsForEnrollment failed:", err);
    }

    // Send notifications (best-effort)
    const { data: enrollment } = (await supabase
      .from("enrollments")
      .select("tenant_id, telegram_chat_id, email, phone, enrollment_ref, student_name_en, class_id, quantity, form_data")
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
      } | null;
      error: unknown;
    };

    if (enrollment) {
      // Resolve email: column first, then form_data
      const enrollEmail = enrollment.email
        || resolveEmailFromFormData(enrollment.form_data as Record<string, string> | null);
      // Use the configured app origin, not the inbound Host header (spoofable).
      const appOrigin = process.env.NEXT_PUBLIC_APP_URL ?? "https://kuunyi.com";
      const statusUrl = `${appOrigin}/status?ref=${enrollment.enrollment_ref}`;

      // Resolve class level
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
          feeFormatted = String(total).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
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
          feeFormatted = String(total).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
        }
      }

      // Fetch tenant info for email branding
      const { data: tenantInfo } = (await supabase
        .from("tenants")
        .select("name, org_type, logo_url, currency, sms_on_payment, subdomain")
        .eq("id", enrollment.tenant_id)
        .single()) as {
        data: { name: string; org_type: string; logo_url: string | null; currency: string; sms_on_payment: boolean; subdomain?: string | null } | null;
        error: unknown;
      };
      const tenantCurrency = tenantInfo?.currency ?? "MMK";
      if (feeFormatted) feeFormatted = `${feeFormatted} ${tenantCurrency}`;

      // Collect notification promises — must await before returning
      // so Vercel serverless doesn't kill the function prematurely
      const notifyTasks: Promise<unknown>[] = [];

      // Telegram notification
      if (enrollment.telegram_chat_id) {
        notifyTasks.push(
          sendTelegramStatusNotification({
            tenantId: enrollment.tenant_id,
            telegramChatId: enrollment.telegram_chat_id,
            action: "approve",
            studentName: enrollment.student_name_en || "Student",
            enrollmentRef: enrollment.enrollment_ref,
            classLevel,
            statusUrl,
            paymentUrl: statusUrl,
            currency: tenantCurrency,
          }).catch((err) => {
            console.error("[mmqr-webhook] Telegram notification failed:", err);
          }),
        );
      }

      // Email notification
      if (enrollEmail) {
        // Asked first: an order with account-bound tickets gets "Open My
        // Tickets" in the body instead of their QR in the PDF (design 8.1).
        const parts = await buildTicketEmailParts(payment.enrollment_id).catch((err) => {
          console.error("[mmqr-webhook] e-ticket attachment failed:", err);
          return NO_TICKET_EMAIL_PARTS;
        });
        // Without the tenant the link would land on the platform host, where
        // there is no tenant or session. Keep that visible.
        if (parts.accountTickets && !tenantInfo?.subdomain) {
          console.error("[mmqr-webhook] tenant unreadable; My Tickets link on the platform host");
        }
        const emailData = enrollmentApprovedEmail({
          studentName: enrollment.student_name_en || "Student",
          enrollmentRef: enrollment.enrollment_ref,
          classLevel,
          statusUrl,
          feeFormatted,
          eventTerms: await loadEventEmailTerms(payment.enrollment_id),
          runners: await loadEmailRunners(payment.enrollment_id),
          eventImages: await loadEventEmailImages(payment.enrollment_id),
          orgType: tenantInfo?.org_type,
          tenantName: tenantInfo?.name,
          logoUrl: tenantInfo?.logo_url ?? undefined,
          // statusUrl above is on the platform root, which has no tenant or
          // buyer session, so this link is built on the tenant's own host.
          ...(parts.accountTickets
            ? { myTicketsUrl: accountTicketsUrl(tenantLinkOrigin(tenantInfo?.subdomain)) }
            : {}),
        });
        notifyTasks.push(
          sendEmail({
            to: enrollEmail,
            ...emailData,
            ...(parts.attachment ? { attachments: [parts.attachment] } : {}),
          }).catch((err) => {
            console.error("[mmqr-webhook] Approval email failed:", err);
          }),
        );
      }

      // SMS notification
      const enrollPhone = enrollment.phone
        || resolvePhoneFromFormData(enrollment.form_data as Record<string, string> | null);
      if (enrollPhone && tenantInfo?.sms_on_payment !== false) {
        const name = enrollment.student_name_en || "Student";
        notifyTasks.push(
          sendSms({
            to: enrollPhone,
            message: `Hi ${name}, your payment for ${enrollment.enrollment_ref} has been confirmed. Welcome to class!`,
            clientReference: enrollment.enrollment_ref,
          }).catch((err) => {
            console.error("[mmqr-webhook] Approval SMS failed:", err);
          }),
        );
      }

      // Channel invite (language_school only, gated inside)
      if (enrollment.telegram_chat_id) {
        notifyTasks.push(
          sendChannelInviteIfEligible({
            tenantId: enrollment.tenant_id,
            enrollmentId: payment.enrollment_id,
            classId: enrollment.class_id,
            telegramChatId: enrollment.telegram_chat_id,
            studentName: enrollment.student_name_en || "Student",
          }).catch((err) => {
            console.error("[mmqr-webhook] Channel invite failed:", err);
          }),
        );
      }

      await Promise.allSettled(notifyTasks);
    }
  } else if (payload.status === "FAILED") {
    await supabase
      .from("payments")
      .update({
        mmqr_status: "FAILED",
      } as never)
      .eq("id", payment.id);
  } else if (payload.status === "REFUNDED") {
    await supabase
      .from("payments")
      .update({
        mmqr_status: "REFUNDED",
        status: "rejected",
      } as never)
      .eq("id", payment.id);
  }

  return NextResponse.json({ message: "OK" }, { status: 200 });
}
