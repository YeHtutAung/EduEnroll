import { NextRequest, NextResponse } from "next/server";
import { checkAttendees } from "@/server/enrollment/attendeeContext";
import { withAccountEmail } from "@/server/enrollment/protection";
import type { Attendee, AttendeeResult } from "@/lib/enrollment/attendees";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveTenantId } from "@/lib/api";
import { getStripe } from "@/lib/stripe";
import { emailBlockedFor, emailBlockedMessage } from "@/lib/enrollment/emailAddress";
import { signTicketJwt } from "@/lib/tickets/sign";
import { isTicketQrFormat, ticketQrPayload, type TicketQrFormat } from "@/lib/tickets/qrPayload";
import { clientIpFrom, publicEnrollmentLookupLimiter } from "@/lib/rateLimit";
import {
  admissionCount,
  computePlatformFee,
  selectOrderPayment,
} from "@/server/payments/platformFee";
import { summarisePartialPayment } from "@/server/payments/partialPayment";
import { repairInterruptedFulfilment } from "@/server/payments/repairFulfilment";
import { ORDER_PRICE_COLUMNS, orderAmounts, type OrderPriceRow } from "@/server/payments/orderAmounts";
import { promoAvailable } from "@/server/promo/promoAvailable";

// "Not found" and "the query failed" are different answers, and only the first
// is an enumeration signal.
//
// Counting a database fault as a miss would let a transient outage spend the
// budget of the callers whose references are valid, locking them out for the
// rest of the window after the database has recovered. A venue behind one NAT
// address shares that budget, so a brief blip during entry could shut a whole
// gate out - the exact failure the misses-only design exists to avoid.
//
// PGRST116 is what PostgREST returns from .single() when no row matched.
function recordIfDefinitelyAbsent(clientIp: string, error: unknown, where: string): void {
  const code = (error as { code?: string } | null)?.code;
  if (!error || code === "PGRST116") {
    publicEnrollmentLookupLimiter.recordMiss(clientIp);
    return;
  }
  console.error(`[enrollment] ${where} lookup failed, not counted as a miss:`, code ?? "unknown");
}

// Shared by both handlers: they spend one budget, because they consume the same
// reference space.
function throttled(clientIp: string) {
  return NextResponse.json(
    { error: "Too Many Requests", message: "Too many failed lookups. Try again later." },
    {
      status: 429,
      headers: { "Retry-After": String(publicEnrollmentLookupLimiter.retryAfter(clientIp)) },
    },
  );
}

// ─── GET /api/public/enrollment/[ref] ────────────────────────────────────────
// Returns enrollment summary for the Trusted Official checkout flow.
// Public — enrollment_ref acts as the access token.
//
// The reference IS the credential here, and a successful response carries
// order details and ticket credentials, so failed lookups are throttled per
// client address. Do not remove that without replacing it.
//
// Only misses count against the budget. That distinction is what keeps the
// control safe to deploy: a venue full of attendees behind one NAT address
// opening valid ticket links produces successes, never misses.

export async function GET(
  request: NextRequest,
  { params }: { params: { ref: string } },
) {
  // Cheapest possible rejection, so a spent address costs no tenant lookup and
  // no query.
  const clientIp = clientIpFrom(request.headers);
  if (publicEnrollmentLookupLimiter.isBlocked(clientIp)) {
    return throttled(clientIp);
  }

  const tenantId = await resolveTenantId();
  if (tenantId instanceof NextResponse) return tenantId;

  const supabase = createAdminClient();

  const { data: enrollment, error } = (await supabase
    .from("enrollments")
    .select(`
      id, enrollment_ref, status, student_name_en, email, enrolled_at,
      enrollment_items(class_id, quantity, fee_amount, classes(level, pack_size, intakes(id, name, slug))),
      class_id,
      classes(level, fee_amount, pack_size, intakes(id, name, slug)),
      quantity,
      payments(stripe_payment_intent_id, status, payment_method, card_brand, card_last4, amount, platform_fee, received_amount, created_at),
      ${ORDER_PRICE_COLUMNS}
    `)
    .eq("enrollment_ref", params.ref.trim())
    .eq("tenant_id", tenantId)
    .single()) as { data: EnrollmentRow | null; error: unknown };

  if (error || !enrollment) {
    recordIfDefinitelyAbsent(clientIp, error, "GET");
    // Answered identically either way, so the response still reveals nothing
    // about which references exist.
    return NextResponse.json({ error: "Not Found" }, { status: 404 });
  }

  if (enrollment.status === "cancelled") {
    return NextResponse.json({ error: "Gone", message: "This order has expired." }, { status: 410 });
  }

  // Build items list (cart or single class)
  const items =
    enrollment.enrollment_items && enrollment.enrollment_items.length > 0
      ? enrollment.enrollment_items.map((i) => ({
          // Keys each runner card on the checkout page (seats 1..N per class).
          class_id: i.class_id,
          level: (i.classes as { level: string } | null)?.level ?? "Ticket",
          quantity: i.quantity,
          fee_amount: i.fee_amount,
          pack_size: i.classes?.pack_size ?? 1,
        }))
      : enrollment.classes
      ? [{
          class_id: enrollment.class_id,
          level: enrollment.classes.level,
          quantity: enrollment.quantity ?? 1,
          fee_amount: enrollment.classes.fee_amount,
          pack_size: enrollment.classes.pack_size ?? 1,
        }]
      : [];

  const ticketSubtotal = items.reduce((s, i) => s + i.fee_amount * i.quantity, 0);

  // Conditionally retrieve stripe client_secret if an active PaymentIntent exists
  let stripeClientSecret: string | undefined;
  const payments = enrollment.payments as PaymentRow[] | null;
  const activePayment = payments?.find(
    (p) => p.payment_method === "stripe" && p.status === "awaiting_payment" && p.stripe_payment_intent_id,
  );
  if (enrollment.status === "pending_payment" && activePayment?.stripe_payment_intent_id) {
    try {
      const pi = await getStripe().paymentIntents.retrieve(activePayment.stripe_payment_intent_id);
      if (["requires_payment_method", "requires_confirmation", "requires_action"].includes(pi.status)) {
        stripeClientSecret = pi.client_secret ?? undefined;
      }
    } catch {
      // Stripe API error — omit client_secret, client will handle
    }
  }

  const verifiedPayment = payments?.find((p) => p.status === "verified");

  // The row that represents the WHOLE order, chosen deterministically.
  //
  // Only settled rows count. A payment row exists from the moment an order is
  // created, long before any money moves, so an abandoned attempt — made when
  // the fee was higher, or before an admin reduced it — would otherwise be
  // reported as the amount charged. 'verified' is the one status that means
  // the money arrived: settleMmqrPayment and verifyPayment both transition to
  // it, and nothing else does.
  //
  // Among settled rows the largest is the order-level one, since a
  // partial-payment top-up is by definition a remainder. The embedded relation
  // has no ORDER BY, so `find` above returns whichever row the database
  // happened to hand back — fine for reading a card brand, not for money.
  //
  // A part-paid order's largest settled row can still be a top-up, which is only
  // a remainder and records no fee. The row that recorded the first part-payment
  // holds the order's saved total and fee, so that one speaks for the order.
  const settledPayment = selectOrderPayment(payments);
  const partial = summarisePartialPayment(
    [...(payments ?? [])]
      .map((p) => ({ ...p, amount: p.amount ?? 0 }))
      .sort((a, b) => a.created_at.localeCompare(b.created_at)),
  );
  const orderPayment =
    partial.orderTotal !== null && (settledPayment?.amount ?? 0) < partial.orderTotal
      ? { amount: partial.orderTotal, platform_fee: partial.orderFee }
      : settledPayment;
  // Fall back to any payment so the success page can show the method even before verification
  const anyPayment = payments?.[0];

  // Fetch branding + payment config in parallel
  const [appearanceResult, tenantResult, bankResult] = await Promise.all([
    supabase
      // `tenant_appearance`, singular. The plural name here silently returned
      // nothing, so every e-ticket lost its tenant logo, brand colour and
      // sponsor settings — and the sponsor resolver then substituted demo
      // placeholders, which is why fake sponsor names appeared on real tickets.
      .from("tenant_appearance")
      .select("logo_url, primary_color, sponsor_config")
      .eq("tenant_id", tenantId)
      .single() as unknown as Promise<{ data: { logo_url: string | null; primary_color: string | null; sponsor_config: unknown } | null; error: unknown }>,
    supabase
      .from("tenants")
      .select("org_type, payment_mode, mmqr_provider, platform_fee_mode, platform_fee_amount")
      .eq("id", tenantId)
      .single() as unknown as Promise<{ data: { org_type: string | null; payment_mode: string | null; mmqr_provider: string | null; platform_fee_mode: string | null; platform_fee_amount: number | null } | null; error: unknown }>,
    supabase
      .from("bank_accounts")
      .select("bank_name, account_number, account_holder, qr_code_url")
      .eq("tenant_id", tenantId)
      .eq("is_active", true)
      .order("bank_name") as unknown as Promise<{ data: { bank_name: string; account_number: string; account_holder: string; qr_code_url: string | null }[] | null; error: unknown }>,
  ]);

  // Logged, not swallowed. `appearance?.x ?? null` turns a failed lookup into
  // "this tenant has no branding", which is indistinguishable from the real
  // thing — that is how a wrong table name went unnoticed. A missing row is
  // legitimate (PGRST116 from .single()); anything else is a fault worth seeing.
  if (appearanceResult.error) {
    const code = (appearanceResult.error as { code?: string } | null)?.code;
    if (code !== "PGRST116") {
      console.error("[enrollment] tenant_appearance lookup failed:", code ?? "unknown");
    }
  }

  const appearance = appearanceResult.data;
  const tenant = tenantResult.data;
  const bankAccounts = bankResult.data ?? [];

  // Build signed ticket JWTs for confirmed enrollments only.
  let tickets: { jti: string; tier: string; admits: number; jwt: string; qr: string; holder: string | null }[] = [];
  // Tickets on an account-bound (protected) event: never signed or returned
  // here, only counted. They live on /account/tickets (design 8.1).
  let accountTicketCount = 0;
  if (enrollment.status === "confirmed") {
    const loadTicketRows = async () =>
      ((await supabase
        .from("tickets")
        .select("id, intake_id, tier, admits, exp, status, class_id, seat_no, attendee")
        .eq("enrollment_id", enrollment.id)) as unknown as {
        data: TicketRow[] | null;
        error: unknown;
      }).data;

    let ticketRows = await loadTicketRows();

    // The settlement may have been cut off before the ticket, and a buyer who
    // left the page has no status poll left to repair it.
    if (ticketRows?.length === 0 && tenant?.org_type === "event") {
      await repairInterruptedFulfilment(enrollment.id);
      ticketRows = await loadTicketRows();
    }

    // Seat order: "1 of 3" and each runner then follow the order entered.
    const validRows = (ticketRows ?? [])
      .filter((t) => t.status === "valid")
      .sort((a, b) =>
        (a.class_id ?? "").localeCompare(b.class_id ?? "") || (a.seat_no ?? 0) - (b.seat_no ?? 0),
      );

    // What each QR encodes is chosen per event. A separate query, not a column
    // on the enrollment select above, so that if this code ever runs ahead of
    // its migration only ticket display fails — not every order lookup.
    const events = await loadTicketEvents(supabase, validRows);
    if (!events) {
      // Unknown is not "the default": a jwt QR on a uuid event is a ticket the
      // gate cannot read. The page treats 503 as an error and blocks download.
      return NextResponse.json(
        { error: "Service Unavailable", message: "Tickets are temporarily unavailable. Please try again." },
        { status: 503 },
      );
    }

    const { formats, protectedIntakes } = events;
    accountTicketCount = validRows.filter((t) => protectedIntakes.has(t.intake_id)).length;

    tickets = validRows.filter((t) => !protectedIntakes.has(t.intake_id)).map((t) => {
      const jwt = signTicketJwt({
        jti: t.id,
        eid: t.intake_id,
        tier: t.tier,
        admits: t.admits,
        exp: Math.floor(Date.parse(t.exp) / 1000),
      });
      return {
        jti: t.id,
        tier: t.tier,
        admits: t.admits,
        jwt,
        qr: ticketQrPayload(formats.get(t.intake_id)!, t.id, () => jwt),
        holder: typeof t.attendee?.label === "string" ? t.attendee.label : null,
      };
    });
  }

  // Once money has moved, the payment row is the truth and the tenant's current
  // settings are not. The row carries both the amount and the fee inside it, so
  // this reports the split that was charged rather than one recomputed from
  // settings an admin can still edit.
  //
  // Before payment there is no such record, and quoting the current setting is
  // correct: it is what the buyer would be charged.
  //
  // An order with a saved price answers from that price instead.
  const amounts = orderAmounts(enrollment, { ticketSubtotal, feeIfUnpaid: computePlatformFee(
      {
        payment_mode: tenant?.payment_mode,
        platform_fee_mode: tenant?.platform_fee_mode,
        platform_fee_amount: tenant?.platform_fee_amount,
      },
      ticketSubtotal,
      admissionCount(items),
    ) }, orderPayment);

  const showPromoBox = await promoAvailable(supabase, {
    tenantId,
    status: enrollment.status,
    enrolledAt: enrollment.enrolled_at,
    paymentStarted: amounts.locked || (payments?.length ?? 0) > 0,
    intakeIds: [
      enrollment.classes?.intakes?.id,
      ...(enrollment.enrollment_items ?? []).map((i) => i.classes?.intakes?.id),
    ],
  });

  return NextResponse.json({
    enrollment_ref: enrollment.enrollment_ref,
    status: enrollment.status,
    student_name_en: enrollment.student_name_en ?? "",
    email: enrollment.email ?? "",
    // Ticket subtotal and the fee, plus the combined figure the payer was
    // charged. Sent as a split so the confirmation screen can show what the
    // total is made of instead of one number the buyer cannot account for.
    ticket_subtotal: amounts.ticketSubtotal,
    discount_amount: amounts.discount,
    promo_code: amounts.promoCode,
    price_locked: amounts.locked,
    promo_available: showPromoBox,
    platform_fee: amounts.platformFee,
    // The amount actually charged where one exists, so a later settings change
    // cannot alter what a completed order reports.
    total_amount: amounts.total,
    items,
    intake_id:
      (enrollment.classes as { intakes?: { id: string } | null } | null)?.intakes?.id ??
      (enrollment.enrollment_items?.[0]?.classes as { intakes?: { id: string } | null } | null)?.intakes?.id ??
      null,
    event_name:
      (enrollment.classes as { intakes?: { name: string } | null } | null)?.intakes?.name ??
      (enrollment.enrollment_items?.[0]?.classes as { intakes?: { name: string } | null } | null)?.intakes?.name ??
      "",
    logo_url: appearance?.logo_url ?? null,
    brand_color: appearance?.primary_color ?? null,
    sponsor_config: appearance?.sponsor_config ?? null,
    payment_mode: tenant?.payment_mode ?? "bank_transfer",
    mmqr_provider: tenant?.mmqr_provider ?? null,
    bank_accounts: bankAccounts,
    payment_method: verifiedPayment?.payment_method ?? anyPayment?.payment_method ?? null,
    card_brand: verifiedPayment?.card_brand ?? null,
    card_last4: verifiedPayment?.card_last4 ?? null,
    tickets,
    // Only when there are some, so an unprotected order's response is unchanged.
    ...(accountTicketCount > 0 ? { account_ticket_count: accountTicketCount } : {}),
    ...(stripeClientSecret ? { stripe_client_secret: stripeClientSecret } : {}),
  });
}

// ─── PATCH /api/public/enrollment/[ref] ──────────────────────────────────────
// Updates attendee details on a pending enrollment. Idempotent.
//
// Throttled on the same budget as GET, and for a stronger reason: this handler
// WRITES the buyer's name and email from a reference alone, and the email is
// where the e-ticket is delivered. A swept reference here redirects someone's
// ticket rather than merely reading it.

export async function PATCH(
  request: NextRequest,
  { params }: { params: { ref: string } },
) {
  const clientIp = clientIpFrom(request.headers);
  if (publicEnrollmentLookupLimiter.isBlocked(clientIp)) {
    return throttled(clientIp);
  }

  const tenantId = await resolveTenantId();
  if (tenantId instanceof NextResponse) return tenantId;

  let body: { student_name_en?: string; email?: string; form_data?: Record<string, string>; attendees?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Bad Request", message: "Invalid JSON." }, { status: 400 });
  }

  const { student_name_en, email, form_data, attendees } = body;
  if (!student_name_en || !email) {
    return NextResponse.json({ error: "Bad Request", message: "student_name_en and email are required." }, { status: 400 });
  }

  const emailSuggestion = emailBlockedFor(email);
  if (emailSuggestion) {
    const blocked = emailBlockedMessage(emailSuggestion);
    return NextResponse.json(
      { error: "Invalid Email", message: blocked.en, message_mm: blocked.mm, suggestion: emailSuggestion },
      { status: 400 },
    );
  }

  const supabase = createAdminClient();

  const { data: enrollment, error: lookupError } = (await supabase
    .from("enrollments")
    .select("id, status, class_id, quantity, buyer_id, email, enrollment_items(class_id, quantity)")
    .eq("enrollment_ref", params.ref.trim())
    .eq("tenant_id", tenantId)
    .single()) as {
    data: {
      id: string;
      status: string;
      class_id: string | null;
      quantity: number | null;
      buyer_id?: string | null;
      email?: string | null;
      enrollment_items: { class_id: string; quantity: number }[] | null;
    } | null;
    error: unknown;
  };

  if (!enrollment) {
    recordIfDefinitelyAbsent(clientIp, lookupError, "PATCH");
    return NextResponse.json({ error: "Not Found" }, { status: 404 });
  }
  if (enrollment.status !== "pending_payment") {
    return NextResponse.json({ error: "Conflict", message: "This order is no longer pending." }, { status: 409 });
  }

  // Runners: checked against the order's OWN lines (the same source ticket
  // issuing uses), before anything is written.
  const lines =
    enrollment.enrollment_items && enrollment.enrollment_items.length > 0
      ? enrollment.enrollment_items.map((i) => ({ class_id: i.class_id, quantity: i.quantity }))
      : enrollment.class_id
      ? [{ class_id: enrollment.class_id, quantity: enrollment.quantity ?? 1 }]
      : [];
  let runners: Attendee[] = [];
  if (lines.length > 0) {
    let check: AttendeeResult;
    try {
      check = await checkAttendees(supabase, lines, attendees);
    } catch {
      console.error("[enrollment] runner check failed");
      return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
    }
    if (!check.ok) {
      return NextResponse.json(
        { error: "Bad Request", message: check.message, code: "ATTENDEES_INVALID" },
        { status: 400 },
      );
    }
    runners = check.attendees;
  }

  // An account order (buyer_id set, Plan 3): its email is the buyer's account
  // email, written by the submit RPC. The body's email is ignored and never
  // written, and the form's email fields carry the stored one. No session is
  // read here: the order's buyer was fixed by the POST.
  const accountOrder = typeof enrollment.buyer_id === "string" && enrollment.buyer_id !== "";
  // Fail closed: an account order always has its email (the RPC refuses one
  // without). If it somehow doesn't, never pass the body's raw form_data
  // through, or its email fields would become where the tickets go.
  if (accountOrder && !(typeof enrollment.email === "string" && enrollment.email)) {
    console.error("[enrollment] account order without a stored email");
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
  const formData =
    accountOrder && form_data && typeof enrollment.email === "string" && enrollment.email
      ? withAccountEmail(form_data, enrollment.email)
      : form_data;

  // The pending check above is a read; payment can settle between it and this
  // write (checkout in one tab, payment in another). Ticket issuing copies the
  // runners once and never rewrites a ticket, so the write itself must refuse
  // a confirmed order, or the order and its tickets would disagree.
  const { data: updated, error: updateError } = (await supabase
    .from("enrollments")
    .update({
      student_name_en: student_name_en.trim(),
      ...(accountOrder ? {} : { email: email.trim() }),
      ...(formData && Object.keys(formData).length > 0 ? { form_data: formData } : {}),
      ...(runners.length > 0 ? { attendees: runners } : {}),
    } as never)
    .eq("id", enrollment.id)
    .eq("status", "pending_payment")
    .select("id")) as { data: { id: string }[] | null; error: { code?: string } | null };
  if (updateError) {
    console.error(`[enrollment] details NOT saved for enrollment ${enrollment.id}:`, updateError.code ?? "unknown");
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
  if (!updated || updated.length === 0) {
    return NextResponse.json({ error: "Conflict", message: "This order is no longer pending." }, { status: 409 });
  }

  return NextResponse.json({ enrollment_ref: params.ref, status: enrollment.status });
}

/**
 * The QR format of every event the given tickets belong to, or null when any
 * of them cannot be read with certainty — a failed query, a missing event, or a
 * value this code does not recognise all come back as null, never as a guess.
 */
async function loadTicketEvents(
  supabase: ReturnType<typeof createAdminClient>,
  rows: TicketRow[],
): Promise<{ formats: Map<string, TicketQrFormat>; protectedIntakes: Set<string> } | null> {
  const formats = new Map<string, TicketQrFormat>();
  const protectedIntakes = new Set<string>();
  if (rows.length === 0) return { formats, protectedIntakes };

  // Protection is read in the same query as the format, so a ticket is shown
  // only once both are known; any failure is the 503 below (fails closed).
  const intakeIds = [...new Set(rows.map((t) => t.intake_id))];
  const { data, error } = (await supabase
    .from("intakes")
    .select("id, ticket_qr_format, ticket_protection")
    .in("id", intakeIds)) as unknown as {
    data: { id: string; ticket_qr_format: unknown; ticket_protection?: unknown }[] | null;
    error: unknown;
  };

  if (error || !data) {
    const code = (error as { code?: string } | null)?.code;
    console.error("[enrollment] ticket QR format lookup failed:", code ?? "no data");
    return null;
  }

  for (const intake of data) {
    if (isTicketQrFormat(intake.ticket_qr_format)) formats.set(intake.id, intake.ticket_qr_format);
    if (intake.ticket_protection === true) protectedIntakes.add(intake.id);
  }

  const unknown = intakeIds.filter((id) => !formats.has(id));
  if (unknown.length > 0) {
    console.error(`[enrollment] no readable ticket QR format for ${unknown.length} event(s)`);
    return null;
  }
  return { formats, protectedIntakes };
}

// ─── Internal types ───────────────────────────────────────────────────────────

interface PaymentRow {
  stripe_payment_intent_id: string | null;
  status: string;
  amount: number | null;
  platform_fee: number | null;
  received_amount: number | null;
  created_at: string;
  payment_method: string;
  card_brand: string | null;
  card_last4: string | null;
}

interface TicketRow {
  id: string;
  intake_id: string;
  tier: string;
  admits: number;
  exp: string;
  status: string;
  class_id?: string;
  seat_no?: number;
  /** {label, answers} copied from the order's runners at issue; null without. */
  attendee?: { label?: unknown } | null;
}

interface EnrollmentRow extends OrderPriceRow {
  id: string;
  enrollment_ref: string;
  status: string;
  student_name_en: string | null;
  email: string | null;
  enrolled_at?: string | null;
  quantity: number | null;
  class_id: string | null;
  enrollment_items: { class_id: string; quantity: number; fee_amount: number; classes: { level: string; pack_size: number | null; intakes: { id: string; name: string; slug: string } | null } | null }[] | null;
  classes: { level: string; fee_amount: number; pack_size: number | null; intakes: { id: string; name: string; slug: string } | null } | null;
  payments: PaymentRow[] | null;
}
