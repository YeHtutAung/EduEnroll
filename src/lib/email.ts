// ─── Email configuration & sending via Resend ───────────────────────────────

import { Resend } from "resend";

export const FROM_EMAIL = process.env.FROM_EMAIL ?? "noreply@kuunyi.com";
export const EMAIL_FOOTER_URL = "https://www.kuunyi.com";

function getResend() {
  return new Resend(process.env.RESEND_API_KEY);
}

// ─── Send email helper ──────────────────────────────────────────────────────

export type EmailAttachment = {
  filename: string;
  /** Base64-encoded content accepted by Resend's attachment API. */
  content: string;
};

interface SendEmailParams {
  to: string;
  subject: string;
  html: string;
  attachments?: EmailAttachment[];
  /** Aborts the Resend request (the SDK spreads its options into fetch). */
  signal?: AbortSignal;
}

/**
 * Logs fixed fields only. Resend writes the error message itself and it may
 * repeat the recipient address, so never log the message or the object.
 */
export async function sendEmail({ to, subject, html, attachments, signal }: SendEmailParams): Promise<boolean> {
  if (!process.env.RESEND_API_KEY) {
    console.warn("[email] RESEND_API_KEY not set — skipping email send.");
    return false;
  }

  try {
    const { error } = await getResend().emails.send(
      {
        from: FROM_EMAIL,
        to,
        subject,
        html,
        attachments,
      },
      // PostOptions doesn't declare signal, but Resend spreads the options
      // into its fetch() init, so it reaches fetch.
      (signal ? { signal } : {}) as Parameters<ReturnType<typeof getResend>["emails"]["send"]>[1],
    );

    if (error) {
      console.error("[email] Resend error:", String(error.name), Number(error.statusCode) || null);
      return false;
    }
    return true;
  } catch (err) {
    console.error("[email] Send failed:", err instanceof Error ? err.name : "unknown");
    return false;
  }
}

// ─── Org-aware labels ───────────────────────────────────────────────────────

type OrgType = "language_school" | "event" | "training_center";

interface OrgLabels {
  itemLabel: string;
  itemLabelMm: string;
  feeLabel: string;
  feeLabelMm: string;
  ticketSubtotalLabel: string;
  ticketSubtotalLabelMm: string;
  platformFeeLabel: string;
  platformFeeLabelMm: string;
  totalPaidLabel: string;
  totalPaidLabelMm: string;
  enrollLabel: string;
  enrollLabelMm: string;
  confirmedTitle: string;
  confirmedTitleMm: string;
  approvedTitle: string;
  approvedTitleMm: string;
  rejectedTitle: string;
  rejectedTitleMm: string;
  subjectPrefix: string;
  refLabel: string;
  contactLine: string;
  contactLineMm: string;
}

const ORG_LABELS: Record<OrgType, OrgLabels> = {
  language_school: {
    itemLabel: "Class Level",
    itemLabelMm: "အဆင့်",
    feeLabel: "Fee",
    feeLabelMm: "ကျောင်းလခ",
    ticketSubtotalLabel: "Classes",
    ticketSubtotalLabelMm: "အတန်းများ",
    platformFeeLabel: "Online platform fee",
    platformFeeLabelMm: "အွန်လိုင်း ဝန်ဆောင်ခ",
    totalPaidLabel: "Total paid",
    totalPaidLabelMm: "စုစုပေါင်း ပေးချေငွေ",
    enrollLabel: "Enrollment",
    enrollLabelMm: "စာရင်းသွင်းမှု",
    confirmedTitle: "Enrollment Successful!",
    confirmedTitleMm: "စာရင်းသွင်းမှု အောင်မြင်ပါသည်",
    approvedTitle: "Your Enrollment is Confirmed!",
    approvedTitleMm: "သင့်စာရင်းသွင်းမှု အတည်ပြုပြီးပါပြီ",
    rejectedTitle: "Enrollment Not Approved",
    rejectedTitleMm: "စာရင်းသွင်းမှု အတည်မပြုပါ",
    subjectPrefix: "Enrollment",
    refLabel: "Enrollment Reference",
    contactLine: "If you believe this is a mistake, please contact the school directly.",
    contactLineMm: "အမှားဖြစ်ပါက ကျောင်းသို့ တိုက်ရိုက်ဆက်သွယ်ပါ။",
  },
  event: {
    itemLabel: "Ticket",
    itemLabelMm: "လက်မှတ်",
    feeLabel: "Price",
    feeLabelMm: "စျေးနှုန်း",
    ticketSubtotalLabel: "Tickets",
    ticketSubtotalLabelMm: "လက်မှတ်များ",
    platformFeeLabel: "Online platform fee",
    platformFeeLabelMm: "အွန်လိုင်း ဝန်ဆောင်ခ",
    totalPaidLabel: "Total paid",
    totalPaidLabelMm: "စုစုပေါင်း ပေးချေငွေ",
    enrollLabel: "Order",
    enrollLabelMm: "အော်ဒါ",
    confirmedTitle: "Purchase Successful!",
    confirmedTitleMm: "ဝယ်ယူမှု အောင်မြင်ပါသည်",
    approvedTitle: "Your Order is Confirmed!",
    approvedTitleMm: "သင့်အော်ဒါ အတည်ပြုပြီးပါပြီ",
    rejectedTitle: "Order Not Approved",
    rejectedTitleMm: "အော်ဒါ အတည်မပြုပါ",
    subjectPrefix: "Order",
    refLabel: "Order Reference",
    contactLine: "If you believe this is a mistake, please contact us directly.",
    contactLineMm: "အမှားဖြစ်ပါက တိုက်ရိုက်ဆက်သွယ်ပါ။",
  },
  training_center: {
    itemLabel: "Course",
    itemLabelMm: "သင်တန်း",
    feeLabel: "Fee",
    feeLabelMm: "သင်တန်းကြေး",
    ticketSubtotalLabel: "Courses",
    ticketSubtotalLabelMm: "သင်တန်းများ",
    platformFeeLabel: "Online platform fee",
    platformFeeLabelMm: "အွန်လိုင်း ဝန်ဆောင်ခ",
    totalPaidLabel: "Total paid",
    totalPaidLabelMm: "စုစုပေါင်း ပေးချေငွေ",
    enrollLabel: "Enrollment",
    enrollLabelMm: "စာရင်းသွင်းမှု",
    confirmedTitle: "Enrollment Successful!",
    confirmedTitleMm: "စာရင်းသွင်းမှု အောင်မြင်ပါသည်",
    approvedTitle: "Your Enrollment is Confirmed!",
    approvedTitleMm: "သင့်စာရင်းသွင်းမှု အတည်ပြုပြီးပါပြီ",
    rejectedTitle: "Enrollment Not Approved",
    rejectedTitleMm: "စာရင်းသွင်းမှု အတည်မပြုပါ",
    subjectPrefix: "Enrollment",
    refLabel: "Enrollment Reference",
    contactLine: "If you believe this is a mistake, please contact us directly.",
    contactLineMm: "အမှားဖြစ်ပါက တိုက်ရိုက်ဆက်သွယ်ပါ။",
  },
};

function getLabels(orgType?: string): OrgLabels {
  return ORG_LABELS[(orgType as OrgType)] ?? ORG_LABELS.language_school;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

const mmDigits: Record<string, string> = {
  "0": "၀", "1": "၁", "2": "၂", "3": "၃", "4": "၄",
  "5": "၅", "6": "၆", "7": "၇", "8": "၈", "9": "၉",
};

function toMmFee(amount: number): string {
  return String(amount)
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",")
    .replace(/[0-9]/g, (d) => mmDigits[d]);
}

/** Clean class level display: "Madness Zone - Day 4 x1" → "Madness Zone - Day 4" */
function cleanClassLevel(level: string): string {
  return level.replace(/\s*x1$/i, "").trim();
}

// ─── Email templates ────────────────────────────────────────────────────────

function baseLayout(content: string, tenantName?: string, logoUrl?: string): string {
  let brandHeader = "";
  if (logoUrl) {
    brandHeader = `<div style="text-align: center; margin: 0 0 20px;"><img src="${logoUrl}" alt="${tenantName || ""}" style="max-height: 48px; max-width: 180px;" /></div>`;
  } else if (tenantName) {
    brandHeader = `<p style="text-align: center; font-size: 13px; font-weight: 600; color: #6b7280; letter-spacing: 0.5px; margin: 0 0 20px; text-transform: uppercase;">${tenantName}</p>`;
  }

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style>
    body { margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f5f7fa; color: #1a1a1a; }
    .container { max-width: 520px; margin: 0 auto; padding: 32px 20px; }
    .card { background: #ffffff; border-radius: 12px; padding: 32px; box-shadow: 0 1px 3px rgba(0,0,0,0.08); }
    .header { text-align: center; margin-bottom: 24px; }
    .ref-box { background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 16px; text-align: center; margin: 20px 0; }
    .ref-code { font-family: 'JetBrains Mono', monospace; font-size: 24px; font-weight: 700; color: #1a6b3c; letter-spacing: 1px; }
    .info-row { display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #f3f4f6; font-size: 14px; }
    .info-label { color: #6b7280; min-width: 100px; }
    .info-value { font-weight: 600; color: #1f2937; text-align: right; }
    .btn { display: inline-block; padding: 12px 28px; background: #1a6b3c; color: #ffffff; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 14px; }
    .btn-outline { display: inline-block; padding: 10px 24px; border: 1px solid #d1d5db; color: #374151; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 14px; }
    .footer { text-align: center; margin-top: 24px; font-size: 12px; color: #9ca3af; }
    .myanmar { font-family: 'Noto Sans Myanmar', sans-serif; }
    .alert-box { border-radius: 8px; padding: 16px; margin: 20px 0; }
    .alert-green { background: #f0fdf4; border: 1px solid #bbf7d0; }
    .alert-red { background: #fef2f2; border: 1px solid #fecaca; }
  </style>
</head>
<body>
  <div class="container">
    <div class="card">
      ${brandHeader}
      ${content}
    </div>
    <div class="footer">
      <p>&copy; ${new Date().getFullYear()} Powered by <a href="${EMAIL_FOOTER_URL}" style="color: #1a3f8a;">KuuNyi</a></p>
    </div>
  </div>
</body>
</html>`;
}

// ── Enrollment confirmation email (sent after successful enrollment) ─────────

export function enrollmentConfirmationEmail(params: {
  studentName: string;
  enrollmentRef: string;
  classLevel: string;
  feeAmount: number;
  feeFormatted: string;
  paymentUrl: string;
  statusUrl: string;
  orgType?: string;
  tenantName?: string;
  logoUrl?: string;
}): { subject: string; html: string } {
  const { studentName, enrollmentRef, classLevel, feeAmount, feeFormatted, paymentUrl, statusUrl, orgType, tenantName, logoUrl } = params;
  const l = getLabels(orgType);
  const feeMm = toMmFee(feeAmount);

  // Build ticket rows: split comma-separated items into individual rows
  const ticketItems = classLevel.split(",").map((s) => cleanClassLevel(s.trim())).filter(Boolean);
  const ticketRows = ticketItems
    .map(
      (item, i) =>
        `<div style="display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #f3f4f6; font-size: 14px;">
          <span style="color: #6b7280; min-width: 100px;">${i === 0 ? l.itemLabel : ""}</span>
          <span style="font-weight: 600; color: #1f2937; text-align: right;">${item}</span>
        </div>`,
    )
    .join("\n        ");

  return {
    subject: `${l.subjectPrefix} Confirmed — ${enrollmentRef}`,
    html: baseLayout(`
      <div style="text-align: center; margin-bottom: 24px;">
        <div style="width: 56px; height: 56px; border-radius: 50%; background: #dcfce7; margin: 0 auto 12px; display: flex; align-items: center; justify-content: center;">
          <span style="font-size: 28px;">✓</span>
        </div>
        <h1 style="margin: 0; font-size: 22px; color: #1a1a1a;">${l.confirmedTitle}</h1>
        <p style="margin: 4px 0 0; color: #6b7280; font-family: 'Noto Sans Myanmar', sans-serif;">${l.confirmedTitleMm}</p>
      </div>

      <p style="font-size: 14px; color: #374151;">
        Hi <strong>${studentName}</strong>, your ${l.enrollLabel.toLowerCase()} has been registered successfully.
      </p>

      <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 16px; text-align: center; margin: 20px 0;">
        <p style="font-size: 11px; text-transform: uppercase; letter-spacing: 1px; color: #1a6b3c; margin: 0 0 8px;">${l.refLabel}</p>
        <p style="font-family: 'JetBrains Mono', monospace; font-size: 24px; font-weight: 700; color: #1a6b3c; letter-spacing: 1px; margin: 0;">${enrollmentRef}</p>
      </div>

      <div style="margin: 20px 0;">
        ${ticketRows}
        <div style="display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #f3f4f6; font-size: 14px;">
          <span style="color: #6b7280; min-width: 100px;">${l.feeLabel}</span>
          <span style="font-weight: 600; color: #1f2937; text-align: right;">${feeFormatted}</span>
        </div>
        <div style="display: flex; justify-content: space-between; padding: 8px 0; font-size: 14px;">
          <span style="color: #6b7280; min-width: 100px; font-family: 'Noto Sans Myanmar', sans-serif;">${l.feeLabelMm}</span>
          <span style="font-weight: 600; color: #1f2937; text-align: right; font-family: 'Noto Sans Myanmar', sans-serif;">${feeMm} ကျပ်</span>
        </div>
      </div>

      <div style="text-align: center; margin: 28px 0 16px;">
        <a href="${paymentUrl}" style="display: inline-block; padding: 12px 28px; background: #1a6b3c; color: #ffffff; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 14px;">Upload Payment Proof</a>
      </div>
      <div style="text-align: center;">
        <a href="${statusUrl}" style="display: inline-block; padding: 10px 24px; border: 1px solid #d1d5db; color: #374151; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 14px;">Check Status</a>
      </div>

      <p style="margin-top: 24px; font-size: 13px; color: #6b7280; text-align: center;">
        Please make your payment and upload the transfer screenshot to complete your ${l.enrollLabel.toLowerCase()}.
      </p>
      <p style="font-size: 13px; color: #9ca3af; text-align: center; font-family: 'Noto Sans Myanmar', sans-serif;">
        ငွေပေးချေပြီး ငွေလွှဲပြေစာကို တင်သွင်းပေးပါ။
      </p>
    `, tenantName, logoUrl),
  };
}

// ── Enrollment approved email ───────────────────────────────────────────────

function escapeEmailText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * "Open My Tickets" for an order with account-bound tickets (design 6.3, 8.1).
 * Nothing at all without a link, so every other email is unchanged.
 *
 * NEEDS NATIVE REVIEW: the four Myanmar lines below are drafts.
 */
function myTicketsSection(myTicketsUrl: string | undefined): string {
  if (!myTicketsUrl) return "";
  return `

      <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 16px; margin: 20px 0; text-align: center;">
        <a href="${escapeEmailText(myTicketsUrl)}" style="display: inline-block; padding: 12px 28px; background: #0f1f42; color: #ffffff; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 14px;">Open My Tickets <span class="myanmar" style="font-family: 'Noto Sans Myanmar', sans-serif;">/ ကျွန်ုပ်၏ လက်မှတ်များကို ဖွင့်ရန်</span></a>
        <p style="margin: 12px 0 0; font-size: 14px; color: #1e3a8a;">Your ticket is on your account. Sign in on this site to open it.</p>
        <p class="myanmar" style="margin: 4px 0 0; font-size: 13px; color: #1e40af; font-family: 'Noto Sans Myanmar', sans-serif;">သင့်လက်မှတ်သည် သင့်အကောင့်ထဲတွင် ရှိပါသည်။ ဤဝက်ဘ်ဆိုက်တွင် အကောင့်ဝင်၍ ဖွင့်ပါ။</p>
        <p style="margin: 8px 0 0; font-size: 13px; color: #1e3a8a;">Open it again on your phone before the event day, and keep the page open at the gate.</p>
        <p class="myanmar" style="margin: 4px 0 0; font-size: 13px; color: #1e40af; font-family: 'Noto Sans Myanmar', sans-serif;">ပွဲနေ့မတိုင်မီ သင့်ဖုန်းတွင် ပြန်ဖွင့်ထားပြီး ဝင်ပေါက်တွင် ထိုစာမျက်နှာကို ဖွင့်ထားပါ။</p>
        <p style="margin: 8px 0 0; font-size: 13px; color: #1e3a8a;">You can share a seat with a friend from My Tickets until 24 hours before the event.</p>
        <p class="myanmar" style="margin: 4px 0 0; font-size: 13px; color: #1e40af; font-family: 'Noto Sans Myanmar', sans-serif;">ပွဲမစတင်မီ ၂၄ နာရီအထိ "ကျွန်ုပ်၏ လက်မှတ်များ" မှ ထိုင်ခုံတစ်ခုကို သူငယ်ချင်းတစ်ဦးနှင့် မျှဝေနိုင်ပါသည်။</p>
      </div>`;
}

/**
 * One line per runner (per-ticket answers), as entered at checkout. Nothing at
 * all for an order without runners, so other events' emails are unchanged.
 * The labels are buyer-typed, so they are escaped.
 */
function runnersSection(runners: { tier: string; label: string }[] | null | undefined): string {
  const list = (runners ?? []).filter((r) => r.label.trim() !== "");
  if (list.length === 0) return "";
  const rows = list
    .map(
      (r, i) =>
        `<div style="display: flex; justify-content: space-between; gap: 12px; padding: 8px 0; border-bottom: 1px solid #f3f4f6; font-size: 14px;">
          <span style="color: #6b7280; min-width: 100px;">${i + 1}. ${escapeEmailText(r.tier)}</span>
          <span style="font-weight: 600; color: #1f2937; text-align: right;">${escapeEmailText(r.label)}</span>
        </div>`,
    )
    .join("\n        ");
  return `
      <div style="margin: 20px 0;">
        <p style="margin: 0 0 4px; font-size: 13px; font-weight: 600; color: #374151;">${list.length === 1 ? "Runner" : `Runners (${list.length})`} <span style="font-family: 'Noto Sans Myanmar', sans-serif; font-weight: 400; color: #9ca3af;">/ ပြေးသူ</span></p>
        ${rows}
      </div>`;
}

/** Images an organiser uploaded for the tiers bought. Nothing at all when there are none. */
function eventImagesSection(images: { url: string; alt: string }[] | null | undefined): string {
  const safe = (images ?? []).filter((image) => image.url.startsWith("https://"));
  if (safe.length === 0) return "";
  const html = safe
    .map(
      (image) =>
        `<img src="${escapeEmailText(image.url)}" alt="${escapeEmailText(image.alt)}" width="600" style="display: block; width: 100%; max-width: 100%; height: auto; border: 0; border-radius: 8px; margin: 12px 0 0;" />`,
    )
    .join("\n        ");
  return `
      <div style="margin: 24px 0 0;">
        ${html}
      </div>`;
}

/** Organiser-written text, so it is escaped and its line breaks kept as typed. */
function eventTermsSection(terms: string | null | undefined): string {
  const text = terms?.trim();
  if (!text) return "";
  const html = escapeEmailText(text).replace(/\r?\n/g, "<br />");
  return `
      <div style="margin: 24px 0 0; padding: 16px; background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 8px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Noto Sans Myanmar', sans-serif; font-size: 13px; line-height: 1.6; color: #4b5563; word-break: break-word;">${html}</div>`;
}

export function enrollmentApprovedEmail(params: {
  studentName: string;
  enrollmentRef: string;
  classLevel: string;
  statusUrl: string;
  feeFormatted?: string;
  ticketSubtotalFormatted?: string;
  /** Already carries its minus sign. Unset when the order had no promo code. */
  discountFormatted?: string;
  promoCode?: string | null;
  platformFeeFormatted?: string;
  totalPaidFormatted?: string;
  ticketCount?: number;
  /** The event's own terms, from intakes.email_terms. */
  eventTerms?: string | null;
  /** Images for the tiers bought, from classes.email_image_url. */
  eventImages?: { url: string; alt: string }[] | null;
  /** One per ticket when the event asks per-ticket questions (runner name, size). */
  runners?: { tier: string; label: string }[] | null;
  /**
   * Set when the order has account-bound tickets (design 8.1): /account/tickets
   * on the TENANT's host. Those tickets are not in the PDF; the email shows an
   * "Open My Tickets" button instead. Unset, the email is unchanged.
   */
  myTicketsUrl?: string;
  /**
   * A free ticket given by the organiser (scripts/issue-complimentary-tickets.ts).
   * No payment was made, so the email must not say one was verified.
   */
  complimentary?: boolean;
  orgType?: string;
  tenantName?: string;
  logoUrl?: string;
}): { subject: string; html: string } {
  const {
    complimentary,
    studentName,
    enrollmentRef,
    classLevel,
    statusUrl,
    myTicketsUrl,
    feeFormatted,
    ticketSubtotalFormatted,
    discountFormatted,
    promoCode,
    platformFeeFormatted,
    totalPaidFormatted,
    ticketCount,
    eventTerms,
    eventImages,
    runners,
    orgType,
    tenantName,
    logoUrl,
  } = params;
  const l = getLabels(orgType);

  // Build ticket items as numbered list for alert box + individual rows for info section
  const ticketItems = classLevel.split(",").map((s) => cleanClassLevel(s.trim())).filter(Boolean);
  const isMultiTicket = ticketItems.length > 1;

  // Numbered list for alert box (clean display)
  const ticketListHtml = isMultiTicket
    ? `<ol style="margin: 8px 0 0; padding-left: 20px; font-size: 14px; color: #166534;">${ticketItems.map((t) => `<li style="margin: 2px 0;">${t}</li>`).join("")}</ol>`
    : "";
  const singleTicketBold = !isMultiTicket ? ` for <strong>${ticketItems[0] || classLevel}</strong>` : "";

  // Info section: one row per ticket
  const ticketRows = ticketItems
    .map(
      (item, i) =>
        `<div style="display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #f3f4f6; font-size: 14px;">
          <span style="color: #6b7280; min-width: 100px;">${i === 0 ? l.itemLabel : ""}</span>
          <span style="font-weight: 600; color: #1f2937; text-align: right;">${item}</span>
        </div>`,
    )
    .join("\n        ");

  const feeRow = feeFormatted
    ? `<div style="display: flex; justify-content: space-between; padding: 8px 0; font-size: 14px;">
        <span style="color: #6b7280; min-width: 100px;">${l.feeLabel}</span>
        <span style="font-weight: 600; color: #1f2937; text-align: right;">${feeFormatted}</span>
      </div>`
    : "";

  const discountRow = discountFormatted
    ? `
        <div style="display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #f3f4f6; font-size: 14px;">
          <span style="color: #6b7280; min-width: 100px;">Promo discount${promoCode ? ` (${promoCode})` : ""}<br /><span style="font-family: 'Noto Sans Myanmar', sans-serif; font-size: 12px; color: #9ca3af;">ပရိုမို လျှော့ဈေး</span></span>
          <span style="font-weight: 600; color: #1a6b3c; text-align: right;">${discountFormatted}</span>
        </div>`
    : "";

  const paymentRows = ticketSubtotalFormatted && platformFeeFormatted && totalPaidFormatted
    ? `
        <div style="display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #f3f4f6; font-size: 14px;">
          <span style="color: #6b7280; min-width: 100px;">${l.ticketSubtotalLabel}${ticketCount != null ? ` (${ticketCount})` : ""}<br /><span style="font-family: 'Noto Sans Myanmar', sans-serif; font-size: 12px; color: #9ca3af;">${l.ticketSubtotalLabelMm}</span></span>
          <span style="font-weight: 600; color: #1f2937; text-align: right;">${ticketSubtotalFormatted}</span>
        </div>${discountRow}
        <div style="display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #f3f4f6; font-size: 14px;">
          <span style="color: #6b7280; min-width: 100px;">${l.platformFeeLabel}<br /><span style="font-family: 'Noto Sans Myanmar', sans-serif; font-size: 12px; color: #9ca3af;">${l.platformFeeLabelMm}</span></span>
          <span style="font-weight: 600; color: #1f2937; text-align: right;">${platformFeeFormatted}</span>
        </div>
        <div style="display: flex; justify-content: space-between; padding: 8px 0; font-size: 14px;">
          <span style="font-weight: 600; color: #374151; min-width: 100px;">${l.totalPaidLabel}<br /><span style="font-family: 'Noto Sans Myanmar', sans-serif; font-size: 12px; color: #6b7280;">${l.totalPaidLabelMm}</span></span>
          <span style="font-weight: 700; color: #1a6b3c; text-align: right;">${totalPaidFormatted}</span>
        </div>`
    : feeRow;

  return {
    subject: `${l.subjectPrefix} Approved — ${enrollmentRef}`,
    html: baseLayout(`
      <div class="header">
        <div style="width: 56px; height: 56px; border-radius: 50%; background: #dcfce7; margin: 0 auto 12px; text-align: center; line-height: 56px;">
          <span style="font-size: 28px; line-height: 56px;">🎉</span>
        </div>
        <h1 style="margin: 0; font-size: 22px; color: #1a6b3c;">${l.approvedTitle}</h1>
        <p class="myanmar" style="margin: 4px 0 0; color: #6b7280;">${l.approvedTitleMm}</p>
      </div>

      <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 16px; margin: 20px 0;">
        <p style="margin: 0; font-size: 14px; color: #166534;">
          ${complimentary
            ? `<strong>${studentName}</strong>, your free ticket${singleTicketBold} is confirmed.`
            : `<strong>${studentName}</strong>, your payment has been verified and your ${l.enrollLabel.toLowerCase()}${singleTicketBold} is now confirmed.`}
        </p>
        ${ticketListHtml}
        <p class="myanmar" style="margin: 8px 0 0; font-size: 13px; color: #15803d;">
          ${complimentary
            ? "သင့်အခမဲ့လက်မှတ် အတည်ပြုပြီးပါပြီ။"
            : `သင့်ငွေပေးချေမှု အတည်ပြုပြီးဖြစ်ပြီး ${l.enrollLabelMm} အတည်ပြုပြီးပါပြီ။`}
        </p>
      </div>

      <div style="margin: 20px 0;">
        <div style="display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #f3f4f6; font-size: 14px;">
          <span style="color: #6b7280; min-width: 100px;">Reference</span>
          <span style="font-weight: 600; color: #1f2937; text-align: right; font-family: monospace;">${enrollmentRef}</span>
        </div>
        ${ticketRows}
        ${paymentRows}
      </div>${runnersSection(runners)}${myTicketsSection(myTicketsUrl)}

      <div style="text-align: center; margin: 24px 0;">
        <a href="${statusUrl}" style="display: inline-block; padding: 12px 28px; background: #1a6b3c; color: #ffffff; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 14px;">View ${l.enrollLabel} Details</a>
      </div>${eventImagesSection(eventImages)}
      ${eventTermsSection(eventTerms)}
    `, tenantName, logoUrl),
  };
}

// ── Partial payment email ────────────────────────────────────────────────────

export function partialPaymentEmail(params: {
  studentName: string;
  enrollmentRef: string;
  classLevel: string;
  totalAmount: number;
  receivedAmount: number | null;
  remainingAmount: number | null;
  adminNote: string;
  paymentUrl: string;
  statusUrl: string;
  orgType?: string;
  tenantName?: string;
  logoUrl?: string;
}): { subject: string; html: string } {
  const { studentName, enrollmentRef, classLevel, totalAmount, receivedAmount, remainingAmount, adminNote, paymentUrl, statusUrl, orgType, tenantName, logoUrl } = params;
  const l = getLabels(orgType);
  const displayLevel = cleanClassLevel(classLevel);

  const fmtMmk = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

  const receivedLine = receivedAmount != null
    ? `<div style="display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #f3f4f6; font-size: 14px;">
        <span style="color: #6b7280; min-width: 100px;">Received</span>
        <span style="font-weight: 600; color: #1a6b3c; text-align: right;">${fmtMmk(receivedAmount)} MMK</span>
      </div>`
    : "";

  const remainingLine = remainingAmount != null && remainingAmount > 0
    ? `<div style="display: flex; justify-content: space-between; padding: 8px 0; font-size: 14px;">
        <span style="color: #6b7280; min-width: 100px;">Remaining</span>
        <span style="font-weight: 700; color: #c0392b; text-align: right;">${fmtMmk(remainingAmount)} MMK</span>
      </div>`
    : "";

  return {
    subject: `Action Required: Complete Payment — ${enrollmentRef}`,
    html: baseLayout(`
      <div style="text-align: center; margin-bottom: 24px;">
        <div style="width: 56px; height: 56px; border-radius: 50%; background: #fef3c7; margin: 0 auto 12px; display: flex; align-items: center; justify-content: center;">
          <span style="font-size: 28px;">💰</span>
        </div>
        <h1 style="margin: 0; font-size: 22px; color: #92400e;">Partial Payment Received</h1>
        <p style="margin: 4px 0 0; color: #6b7280; font-family: 'Noto Sans Myanmar', sans-serif;">ငွေတစ်စိတ်တစ်ပိုင်း လက်ခံရရှိပြီး</p>
      </div>

      <div style="background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; padding: 16px; margin: 20px 0;">
        <p style="margin: 0; font-size: 14px; color: #92400e;">
          <strong>${studentName}</strong>, we have received a partial payment for your ${displayLevel} ${l.enrollLabel.toLowerCase()}. Please complete the remaining payment to confirm your spot.
        </p>
        <p style="margin: 8px 0 0; font-size: 13px; color: #a16207; font-family: 'Noto Sans Myanmar', sans-serif;">
          ${displayLevel} ${l.enrollLabelMm}အတွက် ငွေတစ်စိတ်တစ်ပိုင်း လက်ခံရရှိပြီးပါပြီ။ သင့်နေရာ အတည်ပြုရန် ကျန်ငွေကို ပေးချေပါ။
        </p>
      </div>

      <div style="margin: 20px 0;">
        <div style="display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #f3f4f6; font-size: 14px;">
          <span style="color: #6b7280; min-width: 100px;">Reference</span>
          <span style="font-weight: 600; color: #1f2937; text-align: right; font-family: monospace;">${enrollmentRef}</span>
        </div>
        <div style="display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #f3f4f6; font-size: 14px;">
          <span style="color: #6b7280; min-width: 100px;">Total Amount</span>
          <span style="font-weight: 600; color: #1f2937; text-align: right;">${fmtMmk(totalAmount)} MMK</span>
        </div>
        ${receivedLine}
        ${remainingLine}
      </div>

      ${adminNote ? `
      <div style="background: #f9fafb; border-radius: 8px; padding: 12px 16px; margin: 16px 0;">
        <p style="margin: 0 0 4px; font-size: 12px; color: #6b7280; text-transform: uppercase; letter-spacing: 0.5px;">Message from admin</p>
        <p style="margin: 0; font-size: 14px; color: #374151;">${adminNote}</p>
      </div>` : ""}

      <div style="text-align: center; margin: 28px 0 16px;">
        <a href="${paymentUrl}" style="display: inline-block; padding: 12px 28px; background: #b07d2a; color: #ffffff; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 14px;">Upload Remaining Payment Proof</a>
      </div>
      <div style="text-align: center;">
        <a href="${statusUrl}" style="display: inline-block; padding: 10px 24px; border: 1px solid #d1d5db; color: #374151; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 14px;">Check Status</a>
      </div>

      <p style="margin-top: 24px; font-size: 13px; color: #6b7280; text-align: center;">
        Please transfer the remaining amount and upload the receipt screenshot.
      </p>
      <p class="myanmar" style="font-size: 13px; color: #9ca3af; text-align: center;">
        ကျန်ငွေကို လွှဲပေးပြီး ငွေလွှဲပြေစာကို တင်သွင်းပါ။
      </p>
    `, tenantName, logoUrl),
  };
}

// ── Enrollment rejected email ───────────────────────────────────────────────

export function enrollmentRejectedEmail(params: {
  studentName: string;
  enrollmentRef: string;
  classLevel: string;
  reason?: string | null;
  statusUrl: string;
  orgType?: string;
  tenantName?: string;
  logoUrl?: string;
}): { subject: string; html: string } {
  const { studentName, enrollmentRef, classLevel, reason, statusUrl, orgType, tenantName, logoUrl } = params;
  const l = getLabels(orgType);
  const displayLevel = cleanClassLevel(classLevel);

  return {
    subject: `${l.subjectPrefix} Update — ${enrollmentRef}`,
    html: baseLayout(`
      <div style="text-align: center; margin-bottom: 24px;">
        <div style="width: 56px; height: 56px; border-radius: 50%; background: #fee2e2; margin: 0 auto 12px; display: flex; align-items: center; justify-content: center;">
          <span style="font-size: 28px;">⚠️</span>
        </div>
        <h1 style="margin: 0; font-size: 22px; color: #991b1b;">${l.rejectedTitle}</h1>
        <p style="margin: 4px 0 0; color: #6b7280; font-family: 'Noto Sans Myanmar', sans-serif;">${l.rejectedTitleMm}</p>
      </div>

      <div style="background: #fef2f2; border: 1px solid #fecaca; border-radius: 8px; padding: 16px; margin: 20px 0;">
        <p style="margin: 0; font-size: 14px; color: #991b1b;">
          <strong>${studentName}</strong>, your ${l.enrollLabel.toLowerCase()} for <strong>${displayLevel}</strong> (${enrollmentRef}) was not approved.
        </p>
        ${reason ? `
        <p style="margin: 12px 0 0; font-size: 13px; color: #7f1d1d;">
          <strong>Reason:</strong> ${reason}
        </p>` : ""}
        <p style="margin: 8px 0 0; font-size: 13px; color: #b91c1c; font-family: 'Noto Sans Myanmar', sans-serif;">
          သင့် ${displayLevel} ${l.enrollLabelMm}ကို အတည်မပြုပါ။
        </p>
      </div>

      <p style="font-size: 14px; color: #374151;">
        ${l.contactLine}
      </p>
      <p style="font-size: 13px; color: #6b7280; font-family: 'Noto Sans Myanmar', sans-serif;">
        ${l.contactLineMm}
      </p>

      <div style="text-align: center; margin: 24px 0;">
        <a href="${statusUrl}" style="display: inline-block; padding: 10px 24px; border: 1px solid #d1d5db; color: #374151; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 14px;">View Details</a>
      </div>
    `, tenantName, logoUrl),
  };
}

// ── Shared tier-coverage block for the two priority-window emails below ─────
// Extracted per the file's existing convention for small reused builders
// (see cleanClassLevel, toMmFee). Guards the empty-tiers case itself so both
// templates get the guard for free: with no covered tiers there is nothing
// true to say about what the head start includes, so the whole section
// (header, list, and footnote) is omitted rather than left pointing at an
// empty list.
function tierCoverageSection(coveredTiers: string[]): string {
  if (!coveredTiers.length) return "";

  const tierListHtml = `<ol style="margin: 8px 0 0; padding-left: 20px; font-size: 14px; color: #1f2937;">${coveredTiers.map((t) => `<li style="margin: 2px 0;">${t}</li>`).join("")}</ol>`;
  const plural = coveredTiers.length === 1 ? "" : "s";

  return `
      <div style="margin: 20px 0;">
        <p style="margin: 0 0 4px; font-size: 11px; text-transform: uppercase; letter-spacing: 1px; color: #6b7280;">Your head start covers</p>
        ${tierListHtml}
      </div>

      <p style="font-size: 13px; color: #6b7280;">
        This head start applies only to the ticket type${plural} listed above. Other ticket types for this event may already be on sale to the general public.
      </p>
      <p style="font-size: 12px; color: #9ca3af; font-family: 'Noto Sans Myanmar', sans-serif;">
        ဤဦးစားပေးအချိန်သည် အထက်ဖော်ပြပါ လက်မှတ်အမျိုးအစားများအတွက်သာ သက်ရောက်ပါသည်။ အခြားလက်မှတ်အမျိုးအစားများကို အများပြည်သူထံ ရောင်းချပြီးဖြစ်နိုင်ပါသည်။
      </p>`;
}

// ── Interest confirmation email (sent at signup, and again on resend) ───────

export function interestConfirmationEmail(params: {
  name: string;
  eventName: string;
  link: string;
  windowOpensAt: string; // already formatted for display; do not format it here
  coveredTiers: string[]; // the tiers the head start actually applies to
  isResend: boolean;
  tenantName?: string;
  logoUrl?: string;
}): { subject: string; html: string } {
  const { name, eventName, link, windowOpensAt, coveredTiers, isResend, tenantName, logoUrl } = params;

  const resendNoticeHtml = isResend
    ? `<div style="background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; padding: 16px; margin: 20px 0;">
        <p style="margin: 0; font-size: 13px; color: #92400e;">
          <strong>Your previous link will stop working shortly.</strong> Please switch to the one below now so you're not caught out later.
        </p>
        <p style="margin: 6px 0 0; font-size: 12px; color: #a16207; font-family: 'Noto Sans Myanmar', sans-serif;">
          သင့်ရှေးလင့်ခ်ကို မကြာမီ အသုံးပြု၍ မရတော့ပါ။ ယခုမှစ၍ အောက်ပါလင့်ခ်ကိုသာ အသုံးပြုပါ။
        </p>
      </div>`
    : "";

  return {
    subject: isResend
      ? `Your Priority Access Link (Resent) — ${eventName}`
      : `You're on the Priority List — ${eventName}`,
    html: baseLayout(`
      <div style="text-align: center; margin-bottom: 24px;">
        <div style="width: 56px; height: 56px; border-radius: 50%; background: #dbeafe; margin: 0 auto 12px; display: flex; align-items: center; justify-content: center;">
          <span style="font-size: 28px;">🎟️</span>
        </div>
        <h1 style="margin: 0; font-size: 22px; color: #1a1a1a;">${isResend ? "Your Priority Link Has Been Resent" : "You're on the Priority List!"}</h1>
        <p style="margin: 4px 0 0; color: #6b7280; font-family: 'Noto Sans Myanmar', sans-serif;">${isResend ? "သင့်ဦးစားပေးလင့်ခ်ကို ပြန်လည်ပေးပို့ထားပါသည်" : "သင့်ကို ဦးစားပေးစာရင်းတွင် ထည့်သွင်းထားပါပြီ"}</p>
      </div>

      <p style="font-size: 14px; color: #374151;">
        Hi <strong>${name}</strong>, thanks for registering your interest in <strong>${eventName}</strong>. The link below is your personal priority access — keep this email.
      </p>

      ${resendNoticeHtml}

      <div style="text-align: center; margin: 24px 0 16px;">
        <a href="${link}" style="display: inline-block; padding: 12px 28px; background: #1a6b3c; color: #ffffff; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 14px;">Open My Priority Access Link</a>
      </div>
      <p style="font-size: 13px; color: #374151; text-align: center;">
        If the button does not work, use the link below:
      </p>
      <p style="font-size: 13px; color: #374151; text-align: center; font-family: 'Noto Sans Myanmar', sans-serif;">
        ခလုတ်အလုပ်မလုပ်ပါက အောက်ပါလင့်ခ်ကို အသုံးပြုပါ။
      </p>
      <p style="font-size: 13px; color: #1a6b3c; text-align: center; word-break: break-all;">
        <a href="${link}" style="color: #1a6b3c;">${link}</a>
      </p>

      <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 16px; margin: 20px 0;">
        <p style="margin: 0; font-size: 13px; color: #1e3a8a;">
          <strong>This link does not work yet.</strong> It activates on <strong>${windowOpensAt}</strong>. If you open it before then, you'll see a page saying the window hasn't opened — that is expected, not an error. Come back after that time.
        </p>
        <p style="margin: 6px 0 0; font-size: 12px; color: #1e40af; font-family: 'Noto Sans Myanmar', sans-serif;">
          ဤလင့်ခ်သည် ${windowOpensAt} မှစတင်၍ အလုပ်လုပ်ပါမည်။ ယခုနှိပ်ပါက မဖွင့်သေးကြောင်း စာမျက်နှာကိုသာ တွေ့ရပါလိမ့်မည်၊ ချို့ယွင်းချက် မဟုတ်ပါ။
        </p>
      </div>
      ${tierCoverageSection(coveredTiers)}
    `, tenantName, logoUrl),
  };
}

// ── New-phone notice (an account-bound ticket was bound to another phone) ───
//
// The only anti-takeover signal for an account-bound ticket: sent when a
// ticket moves from one phone to another (bind_ticket_device → bound_again).
// It carries no link, token or key. The Myanmar line needs native review.

export function ticketNewPhoneEmail(params: {
  tier: string;
  tenantName?: string;
  logoUrl?: string;
}): { subject: string; html: string } {
  const { tier, tenantName, logoUrl } = params;
  return {
    subject: "Your ticket was opened on a new phone",
    html: baseLayout(`
      <div style="text-align: center; margin-bottom: 24px;">
        <h1 style="margin: 0; font-size: 22px; color: #1a1a1a;">Your ticket is on a new phone</h1>
        <p style="margin: 4px 0 0; color: #6b7280; font-family: 'Noto Sans Myanmar', sans-serif;">သင့်လက်မှတ်ကို ဖုန်းအသစ်တွင် ဖွင့်ထားပါသည်</p>
      </div>

      <div style="background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; padding: 16px; margin: 20px 0;">
        <p style="margin: 0; font-size: 14px; color: #92400e;">
          Your ticket was opened on a new phone. If this wasn't you, sign in and open your ticket again to move it back.
        </p>
        <p style="margin: 6px 0 0; font-size: 13px; color: #a16207; font-family: 'Noto Sans Myanmar', sans-serif;">
          သင့်လက်မှတ်ကို ဖုန်းအသစ်တစ်လုံးတွင် ဖွင့်ထားပါသည်။ သင်မဟုတ်ပါက အကောင့်သို့ ဝင်ပြီး လက်မှတ်ကို ပြန်ဖွင့်၍ သင့်ဖုန်းသို့ ပြန်ရွှေ့ပါ။
        </p>
      </div>

      <p style="font-size: 13px; color: #374151; text-align: center;">
        Ticket: <strong>${escapeEmailText(tier)}</strong>
      </p>
    `, tenantName ? escapeEmailText(tenantName) : undefined, logoUrl),
  };
}

// ── Seat sharing (design 6.4) ────────────────────────────────────────────────
// Sent to the leader when a friend claims a shared seat, and when a friend
// gives one back. Neither carries a link or token. `claimedBy` is already
// masked by the caller; the full address never reaches this builder.
//
// NEEDS NATIVE REVIEW: every Myanmar line in these two emails is a draft.

export function seatClaimedEmail(params: {
  tier: string;
  /** Masked address of the friend who claimed the seat. */
  claimedBy: string;
  tenantName: string;
  logoUrl?: string;
}): { subject: string; html: string } {
  const tier = escapeEmailText(params.tier);
  const who = escapeEmailText(params.claimedBy);
  const org = escapeEmailText(params.tenantName);
  return {
    subject: `Your ${params.tier} seat was claimed`,
    html: baseLayout(`
      <div style="text-align: center; margin-bottom: 24px;">
        <h1 style="margin: 0; font-size: 22px; color: #1a1a1a;">Your seat was claimed</h1>
        <p style="margin: 4px 0 0; color: #6b7280; font-family: 'Noto Sans Myanmar', sans-serif;">သင့်နေရာကို လက်ခံယူလိုက်ပါပြီ</p>
      </div>

      <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 16px; margin: 20px 0;">
        <p style="margin: 0; font-size: 14px; color: #1e3a8a;">
          Your seat was claimed by <strong>${who}</strong>. Only their phone can show its QR now.
        </p>
        <p style="margin: 6px 0 0; font-size: 13px; color: #1e40af; font-family: 'Noto Sans Myanmar', sans-serif;">
          သင့်နေရာကို <strong>${who}</strong> က လက်ခံယူလိုက်ပါပြီ။ ယခု သူ၏ဖုန်းမှသာ QR ကို ပြနိုင်ပါသည်။
        </p>
      </div>

      <p style="font-size: 13px; color: #374151; text-align: center;">
        Ticket: <strong>${tier}</strong>
      </p>
    `, org, params.logoUrl),
  };
}

export function seatGivenBackEmail(params: {
  tier: string;
  tenantName: string;
  logoUrl?: string;
}): { subject: string; html: string } {
  const tier = escapeEmailText(params.tier);
  const org = escapeEmailText(params.tenantName);
  return {
    subject: `Your ${params.tier} seat was given back to you`,
    html: baseLayout(`
      <div style="text-align: center; margin-bottom: 24px;">
        <h1 style="margin: 0; font-size: 22px; color: #1a1a1a;">A seat was given back to you</h1>
        <p style="margin: 4px 0 0; color: #6b7280; font-family: 'Noto Sans Myanmar', sans-serif;">နေရာတစ်ခုကို သင့်ထံ ပြန်ပေးလိုက်ပါပြီ</p>
      </div>

      <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 16px; margin: 20px 0;">
        <p style="margin: 0; font-size: 14px; color: #1e3a8a;">
          A seat you shared was given back to you. Open it in My Tickets to show its QR.
        </p>
        <p style="margin: 6px 0 0; font-size: 13px; color: #1e40af; font-family: 'Noto Sans Myanmar', sans-serif;">
          သင်မျှဝေခဲ့သော နေရာတစ်ခုကို သင့်ထံ ပြန်ပေးလိုက်ပါပြီ။ QR ကိုပြရန် My Tickets တွင် ဖွင့်ပါ။
        </p>
      </div>

      <p style="font-size: 13px; color: #374151; text-align: center;">
        Ticket: <strong>${tier}</strong>
      </p>
    `, org, params.logoUrl),
  };
}

// ── Order moved to another account (design 4.7 step 6) ───────────────────────
// Sent to both addresses after the tenant owner moves an order. The old one has
// no link: it exists so a real owner notices a wrong move and calls the organiser.
//
// NEEDS NATIVE REVIEW: every Myanmar line in these two emails is a draft.

export function orderMovedAwayEmail(params: {
  enrollmentRef: string;
  tenantName: string;
  logoUrl?: string;
}): { subject: string; html: string } {
  const ref = escapeEmailText(params.enrollmentRef);
  const org = escapeEmailText(params.tenantName);
  return {
    subject: `Your order ${params.enrollmentRef} was moved to another account`,
    html: baseLayout(`
      <div style="text-align: center; margin-bottom: 24px;">
        <h1 style="margin: 0; font-size: 22px; color: #1a1a1a;">Your order was moved</h1>
        <p style="margin: 4px 0 0; color: #6b7280; font-family: 'Noto Sans Myanmar', sans-serif;">သင့်အော်ဒါကို ရွှေ့ပြောင်းလိုက်ပါသည်</p>
      </div>

      <div style="background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; padding: 16px; margin: 20px 0;">
        <p style="margin: 0; font-size: 14px; color: #92400e;">
          Order <strong>${ref}</strong> was moved to another account by ${org}. If you didn't ask for this, contact ${org}.
        </p>
        <p style="margin: 6px 0 0; font-size: 13px; color: #a16207; font-family: 'Noto Sans Myanmar', sans-serif;">
          အော်ဒါ <strong>${ref}</strong> ကို ${org} မှ အခြားအကောင့်တစ်ခုသို့ ရွှေ့လိုက်ပါသည်။ သင် မတောင်းဆိုခဲ့ပါက ${org} ကို ဆက်သွယ်ပါ။
        </p>
      </div>
    `, org, params.logoUrl),
  };
}

export function orderMovedInEmail(params: {
  enrollmentRef: string;
  tenantName: string;
  /** /account/tickets on the tenant's own host. */
  myTicketsUrl: string;
  logoUrl?: string;
}): { subject: string; html: string } {
  const ref = escapeEmailText(params.enrollmentRef);
  const org = escapeEmailText(params.tenantName);
  const href = escapeEmailText(params.myTicketsUrl);
  let host = params.myTicketsUrl;
  try {
    host = new URL(params.myTicketsUrl).host;
  } catch {
    // Shows the whole link when it can't be parsed.
  }
  const site = `<a href="${href}" style="color: #1a3f8a; font-weight: 600;">${escapeEmailText(host)}</a>`;
  return {
    subject: `Order ${params.enrollmentRef} was added to your account`,
    html: baseLayout(`
      <div style="text-align: center; margin-bottom: 24px;">
        <h1 style="margin: 0; font-size: 22px; color: #1a1a1a;">An order was added to your account</h1>
        <p style="margin: 4px 0 0; color: #6b7280; font-family: 'Noto Sans Myanmar', sans-serif;">သင့်အကောင့်ထဲသို့ အော်ဒါတစ်ခု ထည့်ပြီးပါပြီ</p>
      </div>

      <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 16px; margin: 20px 0;">
        <p style="margin: 0; font-size: 14px; color: #1e3a8a;">
          Order <strong>${ref}</strong> was added to your account. Sign in on ${site} to open your tickets.
        </p>
        <p style="margin: 6px 0 0; font-size: 13px; color: #1e40af; font-family: 'Noto Sans Myanmar', sans-serif;">
          အော်ဒါ <strong>${ref}</strong> ကို သင့်အကောင့်ထဲသို့ ထည့်ပြီးပါပြီ။ သင့်လက်မှတ်များကို ဖွင့်ရန် ${site} တွင် အကောင့်ဝင်ပါ။
        </p>
      </div>
    `, org, params.logoUrl),
  };
}

// ── Priority window reminder email (sent by an admin) ────────────────────────
//
// An invitation is explicitly permitted BEFORE the window opens and AFTER it
// has opened — the design says so, and an organiser who schedules the window
// and then presses send is in the second case as often as the first. So the
// copy has to branch. A template that unconditionally says "Opens Soon" and
// "this link will not work until X" tells a recipient their working link is
// dead at the one moment they are being urged to use it, which is worse than
// sending nothing.
//
// `windowIsOpen` is passed in rather than derived here: `windowOpensAt` is
// already formatted for display in the event's timezone, and parsing a
// human-readable string back into an instant to make a correctness decision is
// exactly the kind of round trip that breaks on the first locale change. The
// caller holds the real timestamp.

export function priorityWindowReminderEmail(params: {
  name: string;
  eventName: string;
  link: string;
  windowOpensAt: string;
  coveredTiers: string[];
  /** True when the window has already opened, so the link works right now. */
  windowIsOpen?: boolean;
  tenantName?: string;
  logoUrl?: string;
}): { subject: string; html: string } {
  const {
    name, eventName, link, windowOpensAt, coveredTiers, tenantName, logoUrl,
  } = params;
  const windowIsOpen = params.windowIsOpen === true;

  return {
    subject: windowIsOpen
      ? `Your Priority Window Is Open — ${eventName}`
      : `Your Priority Window Opens Soon — ${eventName}`,
    html: baseLayout(`
      <div style="text-align: center; margin-bottom: 24px;">
        <div style="width: 56px; height: 56px; border-radius: 50%; background: #fef3c7; margin: 0 auto 12px; display: flex; align-items: center; justify-content: center;">
          <span style="font-size: 28px;">⏰</span>
        </div>
        <h1 style="margin: 0; font-size: 22px; color: #1a1a1a;">${windowIsOpen ? "Your Priority Window Is Open" : "Your Priority Window Opens Soon"}</h1>
        <p style="margin: 4px 0 0; color: #6b7280; font-family: 'Noto Sans Myanmar', sans-serif;">${windowIsOpen ? "သင့်ဦးစားပေးအချိန် ဖွင့်လှစ်ပြီးဖြစ်ပါသည်" : "သင့်ဦးစားပေးအချိန် မကြာမီ ဖွင့်လှစ်တော့မည်"}</p>
      </div>

      <p style="font-size: 14px; color: #374151;">
        ${windowIsOpen
          ? `Hi <strong>${name}</strong>, your priority window for <strong>${eventName}</strong> is open now. Use the link below to book before tickets go on general sale.`
          : `Hi <strong>${name}</strong>, your priority window for <strong>${eventName}</strong> opens on <strong>${windowOpensAt}</strong>.`}
      </p>

      <div style="background: #fef2f2; border: 1px solid #fecaca; border-radius: 8px; padding: 16px; margin: 20px 0;">
        <p style="margin: 0; font-size: 13px; color: #991b1b;">
          <strong>This is a new link and supersedes any link from your earlier confirmation email.</strong> That old link will stop working shortly — switch to the one below now.
        </p>
        <p style="margin: 6px 0 0; font-size: 12px; color: #b91c1c; font-family: 'Noto Sans Myanmar', sans-serif;">
          ဤလင့်ခ်သည် အသစ်ဖြစ်ပြီး သင့်ရှေးအတည်ပြုအီးမေးလ်ထဲက လင့်ခ်ကို အစားထိုးပါသည်။ ရှေးလင့်ခ်ကို မကြာမီ အသုံးပြု၍ မရတော့ပါ။ ယခုမှစ၍ အောက်ပါလင့်ခ်ကိုသာ အသုံးပြုပါ။
        </p>
      </div>

      <div style="text-align: center; margin: 24px 0 16px;">
        <a href="${link}" style="display: inline-block; padding: 12px 28px; background: #1a6b3c; color: #ffffff; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 14px;">Open My Priority Access Link</a>
      </div>
      <p style="font-size: 13px; color: #374151; text-align: center;">
        If the button does not work, use the link below:
      </p>
      <p style="font-size: 13px; color: #374151; text-align: center; font-family: 'Noto Sans Myanmar', sans-serif;">
        ခလုတ်အလုပ်မလုပ်ပါက အောက်ပါလင့်ခ်ကို အသုံးပြုပါ။
      </p>
      <p style="font-size: 13px; color: #1a6b3c; text-align: center; word-break: break-all;">
        <a href="${link}" style="color: #1a6b3c;">${link}</a>
      </p>

      ${windowIsOpen
        ? `<div style="background: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 8px; padding: 16px; margin: 20px 0;">
        <p style="margin: 0; font-size: 13px; color: #065f46;">
          <strong>This link works right now.</strong> Your priority window opened on ${windowOpensAt} and closes when tickets go on general sale — go now.
        </p>
        <p style="margin: 6px 0 0; font-size: 12px; color: #047857; font-family: 'Noto Sans Myanmar', sans-serif;">
          ဤလင့်ခ်ကို ယခုပင် အသုံးပြုနိုင်ပါပြီ။ သင့်ဦးစားပေးအချိန်သည် ${windowOpensAt} တွင် စတင်ခဲ့ပါသည်။ ယခုပင် ဝင်ရောက်ပါ။
        </p>
      </div>`
        : `<div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 16px; margin: 20px 0;">
        <p style="margin: 0; font-size: 13px; color: #1e3a8a;">
          <strong>This link will not work until ${windowOpensAt}.</strong> If you open it before then, you'll see a page saying the window hasn't opened yet — that is expected, not an error.
        </p>
        <p style="margin: 6px 0 0; font-size: 12px; color: #1e40af; font-family: 'Noto Sans Myanmar', sans-serif;">
          ဤလင့်ခ်သည် ${windowOpensAt} မှစတင်၍ အလုပ်လုပ်ပါမည်။ ယခုနှိပ်ပါက မဖွင့်သေးကြောင်း စာမျက်နှာကိုသာ တွေ့ရပါလိမ့်မည်၊ ချို့ယွင်းချက် မဟုတ်ပါ။
        </p>
      </div>`}
      ${tierCoverageSection(coveredTiers)}
    `, tenantName, logoUrl),
  };
}
