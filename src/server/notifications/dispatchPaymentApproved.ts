import { sendEmail, enrollmentApprovedEmail } from "@/lib/email";
import { loadEmailRunners } from "@/server/notifications/eventEmailRunners";
import { sendSms } from "@/lib/sms";
import { sendStatusNotification } from "@/lib/messenger/notify";
import { sendTelegramStatusNotification } from "@/lib/telegram/notify";
import { sendChannelInviteIfEligible } from "@/lib/telegram/channel-invite";
import {
  accountTicketsUrl,
  buildTicketEmailParts,
  NO_TICKET_EMAIL_PARTS,
} from "@/server/tickets/eticketEmailAttachment";
import { createAdminClient } from "@/lib/supabase/admin";
import { tenantLinkOrigin } from "@/lib/origin";
import { loadEventEmailTerms } from "@/server/notifications/eventEmailTerms";
import { loadEventEmailImages } from "@/server/notifications/eventEmailImages";

export interface ApprovalNotificationInput {
  tenantId: string;
  enrollmentId: string;
  enrollmentRef: string;
  studentName: string;
  classLevel: string;
  feeFormatted?: string;
  statusUrl: string;
  paymentUrl: string;
  currency: string;
  // Contact
  email?: string | null;
  phone?: string | null;
  messengerPsid?: string | null;
  telegramChatId?: string | null;
  classId?: string | null;
  // Tenant settings
  tenantName?: string;
  orgType?: string;
  logoUrl?: string;
  smsOnPayment?: boolean;
}

/**
 * Dispatches all approval notifications for a confirmed payment.
 * Runs all enabled channels concurrently (Promise.allSettled).
 * Errors in individual channels are logged but do not fail the dispatch.
 */
export async function dispatchPaymentApproved(input: ApprovalNotificationInput): Promise<void> {
  const tasks: Promise<unknown>[] = [];

  if (input.email) {
    // Asked together: none needs another's answer, and the admin waits for all
    // of them. None rejects, so one failure cannot stop the email.
    const [{ parts, myTicketsUrl }, eventTerms, runners, eventImages] = await Promise.all([
      loadTicketParts(input),
      loadEventEmailTerms(input.enrollmentId),
      loadEmailRunners(input.enrollmentId),
      loadEventEmailImages(input.enrollmentId),
    ]);
    const emailData = enrollmentApprovedEmail({
      studentName: input.studentName,
      enrollmentRef: input.enrollmentRef,
      classLevel: input.classLevel,
      statusUrl: input.statusUrl,
      feeFormatted: input.feeFormatted,
      eventTerms,
      runners,
      eventImages,
      orgType: input.orgType,
      tenantName: input.tenantName,
      logoUrl: input.logoUrl,
      ...(myTicketsUrl ? { myTicketsUrl } : {}),
    });
    tasks.push(
      sendEmail({
        to: input.email,
        ...emailData,
        ...(parts.attachment ? { attachments: [parts.attachment] } : {}),
      }).catch((err) => {
        console.error("[dispatchPaymentApproved] Email failed:", err);
      }),
    );
  }

  if (input.phone && input.smsOnPayment !== false) {
    tasks.push(
      sendSms({
        to: input.phone,
        message: `Hi ${input.studentName}, your payment for ${input.enrollmentRef} has been confirmed. Welcome to class!`,
        clientReference: input.enrollmentRef,
      }).catch((err) => {
        console.error("[dispatchPaymentApproved] SMS failed:", err);
      }),
    );
  }

  if (input.messengerPsid) {
    tasks.push(
      sendStatusNotification({
        tenantId: input.tenantId,
        messengerPsid: input.messengerPsid,
        action: "approve",
        studentName: input.studentName,
        enrollmentRef: input.enrollmentRef,
        classLevel: input.classLevel,
        statusUrl: input.statusUrl,
        paymentUrl: input.paymentUrl,
        currency: input.currency,
      }).catch((err) => {
        console.error("[dispatchPaymentApproved] Messenger failed:", err);
      }),
    );
  }

  if (input.telegramChatId) {
    tasks.push(
      sendTelegramStatusNotification({
        tenantId: input.tenantId,
        telegramChatId: input.telegramChatId,
        action: "approve",
        studentName: input.studentName,
        enrollmentRef: input.enrollmentRef,
        classLevel: input.classLevel,
        statusUrl: input.statusUrl,
        paymentUrl: input.paymentUrl,
        currency: input.currency,
      }).catch((err) => {
        console.error("[dispatchPaymentApproved] Telegram failed:", err);
      }),
    );

    tasks.push(
      sendChannelInviteIfEligible({
        tenantId: input.tenantId,
        enrollmentId: input.enrollmentId,
        classId: input.classId ?? null,
        telegramChatId: input.telegramChatId,
        studentName: input.studentName,
      }).catch((err) => {
        console.error("[dispatchPaymentApproved] Channel invite failed:", err);
      }),
    );
  }

  await Promise.allSettled(tasks);
}

/**
 * What the email carries for the order's tickets. An order with account-bound
 * tickets gets "Open My Tickets" in the body instead of their QR in the PDF
 * (design 8.1).
 */
async function loadTicketParts(input: ApprovalNotificationInput) {
  const parts = await buildTicketEmailParts(input.enrollmentId).catch((err) => {
    console.error("[dispatchPaymentApproved] e-ticket attachment failed:", err);
    return NO_TICKET_EMAIL_PARTS;
  });
  const myTicketsUrl = parts.accountTickets
    ? await myTicketsUrlFor(input.tenantId, input.statusUrl)
    : undefined;
  return { parts, myTicketsUrl };
}

/**
 * /account/tickets on the tenant's own host. Read from the tenant row, not from
 * `statusUrl`: some callers (the PayPay and HitPay webhooks) pass a status link
 * on the platform root, where there is no tenant and no buyer session.
 */
async function myTicketsUrlFor(tenantId: string, statusUrl: string): Promise<string> {
  try {
    const { data, error } = (await createAdminClient()
      .from("tenants")
      .select("subdomain")
      .eq("id", tenantId)
      .single()) as { data: { subdomain: string | null } | null; error: unknown };
    if (!error && data) return accountTicketsUrl(tenantLinkOrigin(data.subdomain));
  } catch {
    // Falls through to the status link's host.
  }
  console.error("[dispatchPaymentApproved] tenant host lookup failed; using the status link host");
  return accountTicketsUrl(statusUrl);
}
