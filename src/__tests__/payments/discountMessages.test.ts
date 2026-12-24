import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { enrollmentApprovedEmail } from "@/lib/email";

const source = (file: string) => readFileSync(join(process.cwd(), file), "utf8");

describe("the confirmation email", () => {
  const email = (extra: object) =>
    enrollmentApprovedEmail({
      studentName: "A", enrollmentRef: "R-1", classLevel: "GA", statusUrl: "https://t.test/status", orgType: "event",
      ticketSubtotalFormatted: "40,000 MMK", platformFeeFormatted: "3,000 MMK", totalPaidFormatted: "39,000 MMK", ...extra,
    }).html;

  it("puts the discount between the tickets and the fee", () => {
    const html = email({ discountFormatted: "-4,000 MMK", promoCode: "SKY10" });
    const at = ["40,000 MMK", "Promo discount (SKY10)", "-4,000 MMK", "3,000 MMK", "39,000 MMK"].map((t) => html.indexOf(t));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(at[0]).toBeGreaterThan(-1);
  });

  it("has no discount line without a code", () => {
    expect(email({})).not.toContain("Promo discount");
  });
});

// Reading the source is the only check that covers every caller at once.
describe("callers", () => {
  it.each([
    "src/app/api/webhooks/abank/route.ts",
    "src/app/api/webhooks/hitpay/route.ts",
    "src/app/api/webhooks/mmpay/route.ts",
    "src/app/api/webhooks/paypay/route.ts",
    "src/app/api/public/payments/abank/status/route.ts",
    "src/app/api/public/payments/paypay/status/route.ts",
    "src/app/api/admin/enrollments/[id]/resend-email/route.ts",
    "src/server/payments/notifyEnrollmentConfirmed.ts",
    "src/server/payments/verifyPayment.ts",
  ])("%s quotes tickets after the discount", (file) => {
    expect(source(file)).toMatch(/await loadTicketAmounts\(/);
  });
});
