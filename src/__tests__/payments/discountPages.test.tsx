import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import DiscountRow from "@/components/payments/DiscountRow";
import { changedAmounts } from "@/lib/payments/amountChanged";

const source = (file: string) => readFileSync(join(process.cwd(), file), "utf8");

describe("changedAmounts", () => {
  const body = { ticket_subtotal: 100, discount_amount: 0, platform_fee: 0, total_amount: 100, amount_due: 40 };

  it.each(["total_changed", "price_changed"])("reads the new amounts from %s", (code) => {
    expect(changedAmounts({ ...body, code })?.amount_due).toBe(40);
  });

  it.each([null, {}, { message: "This enrollment is not awaiting payment." }, { code: "total_changed" }])(
    "ignores any other answer (%j)",
    (other) => expect(changedAmounts(other)).toBeNull(),
  );
});

describe("DiscountRow", () => {
  it("shows the code and the amount taken off", () => {
    const html = renderToStaticMarkup(<DiscountRow amount={4000} code="SKY10" currency="MMK" />);
    expect(html).toContain("Promo discount (SKY10)");
    expect(html).toMatch(/-[^<]*4,000/);
  });

  it.each([0, null, undefined])("shows nothing for %s", (amount) => {
    expect(renderToStaticMarkup(<DiscountRow amount={amount} />)).toBe("");
  });
});

// Reading the source is the only check that covers every caller at once.
describe("callers", () => {
  // Each place a page starts a payment, and how many it has.
  it.each([
    ["src/app/(public)/enroll/payment/[ref]/page.tsx", 4],
    ["src/app/(public)/enroll/[slug]/checkout/payment/page.tsx", 3],
    ["src/app/(public)/enroll/[slug]/checkout/page.tsx", 1],
    ["src/components/payments/QRPaymentModal.tsx", 2],
  ])("%s sends the total it shows", (file, count) => {
    expect(source(file).match(/expected_total["]?[:,]/g)).toHaveLength(count);
  });

  it.each([
    "src/app/(public)/enroll/payment/[ref]/page.tsx",
    "src/app/(public)/enroll/[slug]/checkout/page.tsx",
    "src/app/(public)/enroll/[slug]/checkout/payment/page.tsx",
    "src/app/(public)/enroll/[slug]/checkout/success/page.tsx",
    "src/app/(public)/enroll/[slug]/status/StatusClient.tsx",
    "src/app/(public)/enroll/[slug]/success/page.tsx",
    "src/app/(public)/status/StatusLookupClient.tsx",
  ])("%s has a discount line", (file) => {
    expect(source(file)).toContain("<DiscountRow");
  });
});
