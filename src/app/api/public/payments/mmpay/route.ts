import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveTenantId } from "@/lib/api";
import { platformOrigin } from "@/lib/origin";
import mmpay from "@/lib/mmpay";
import { linesForCharge } from "@/server/payments/orderAmounts";
import { priceForPayment, readExpectedTotal } from "@/server/payments/orderPrice";

// ─── POST /api/public/payments/mmqr ─────────────────────────────────────────
// Creates an MMQR payment via MyanMyanPay and returns a QR code.
//
// Body: { enrollmentRef: string }
//
// Looks up the enrollment + calculates total fee, then calls MyanMyanPay SDK.

export async function POST(request: NextRequest) {
  const tenantId = await resolveTenantId();
  if (tenantId instanceof NextResponse) return tenantId;

  // ── 1. Parse body ──────────────────────────────────────────
  let body: { enrollmentRef?: string; expected_total?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Bad Request", message: "Invalid JSON body." },
      { status: 400 },
    );
  }

  const { enrollmentRef } = body;
  if (!enrollmentRef || typeof enrollmentRef !== "string") {
    return NextResponse.json(
      { error: "Bad Request", message: "enrollmentRef is required." },
      { status: 400 },
    );
  }

  const expectedTotal = readExpectedTotal(body.expected_total);
  if (expectedTotal instanceof NextResponse) return expectedTotal;

  const supabase = createAdminClient();

  // ── 2. Look up enrollment ──────────────────────────────────
  const { data: enrollment, error: enrollmentError } = (await supabase
    .from("enrollments")
    .select("*, classes(id, fee_amount, level), enrollment_items(class_id, quantity, fee_amount)")
    .eq("enrollment_ref", enrollmentRef.trim())
    .eq("tenant_id", tenantId)
    .single()) as {
    data: {
      id: string;
      enrollment_ref: string;
      tenant_id: string;
      class_id: string | null;
      quantity: number | null;
      status: string;
      student_name_en: string;
      classes: { id: string; fee_amount: number; level: string } | null;
      enrollment_items: { class_id: string; quantity: number; fee_amount: number }[] | null;
    } | null;
    error: unknown;
  };

  if (enrollmentError || !enrollment) {
    return NextResponse.json(
      { error: "Not Found", message: "Enrollment not found." },
      { status: 404 },
    );
  }

  // ── 3. Guard: only pending_payment or partial_payment ──────
  if (enrollment.status !== "pending_payment" && enrollment.status !== "partial_payment") {
    return NextResponse.json(
      { error: "Conflict", message: "This enrollment is not awaiting payment." },
      { status: 409 },
    );
  }

  // ── 4. Price ───────────────────────────────────────────────
  // Saved on the order before the provider is called, so a retry, a reused QR
  // or another method can never ask for a different amount.
  const price = await priceForPayment(supabase, enrollment, { expectedTotal });
  if (price instanceof NextResponse) return price;
  const { charge: totalFee, recordedFee } = price;

  // ── 5. Line items ──────────────────────────────────────────
  // MMPay rejects an order whose lines do not add up to the amount.
  const ticketLines =
    !enrollment.class_id && enrollment.enrollment_items?.length
      ? enrollment.enrollment_items.map((item) => ({
          name: "Enrollment item",
          amount: item.fee_amount,
          quantity: item.quantity,
        }))
      : enrollment.classes
        ? [{
            name: enrollment.classes.level,
            amount: enrollment.classes.fee_amount,
            quantity: enrollment.quantity ?? 1,
          }]
        : [];
  const items = linesForCharge(ticketLines, price);

  // ── 6. Generate orderId and call MyanMyanPay ───────────────
  const orderId = `KNY-${tenantId.slice(0, 8)}-${enrollment.id.slice(0, 8)}-${Date.now()}`;

  // Use sandbox or production based on env var (default: sandbox)
  const useProd = process.env.MMPAY_MODE === "production";
  const callbackPath = useProd ? "/api/payments/webhook" : "/api/sandbox/payments/webhook";

  // Never the inbound Host. On a tenant custom domain that would aim settlement
  // at a domain the client controls and could remove, stranding in-flight
  // payments — and would need every custom domain registered with MyanMyanPay.
  // platformOrigin() takes no tenant, so it cannot drift onto tenant DNS.
  const callbackUrl = `${platformOrigin()}${callbackPath}`;

  try {
    const pay = useProd ? mmpay.pay : mmpay.sandboxPay;
    const result = await pay({
      orderId,
      amount: totalFee,
      currency: "MMK",
      callbackUrl,
      items,
    });

    // ── 7. Create payment record with MMQR method ────────────
    await supabase.from("payments").insert({
      enrollment_id: enrollment.id,
      tenant_id: enrollment.tenant_id,
      amount: totalFee,
      platform_fee: recordedFee,
      payment_ref: orderId,
      payment_method: "mmqr",
      mmqr_status: "PENDING",
      status: "awaiting_payment",
    } as never);

    return NextResponse.json({
      qr: result.qr ?? null,
      orderId,
      amount: totalFee,
      transactionRefId: result.transactionRefId ?? null,
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.error("[mmqr] MyanMyanPay SDK error:", errMsg);
    return NextResponse.json(
      { error: "Payment Gateway Error", message: "Failed to generate QR code. Please try again." },
      { status: 502 },
    );
  }
}
