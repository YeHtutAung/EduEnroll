import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import PromoCodeBox from "@/components/payments/PromoCodeBox";
import { PROMO_REFUSALS, refusalFor } from "@/lib/promo/promoOutcome";
import { changePromoCode } from "@/lib/promo/promoRequest";

const box = (props: Partial<ComponentProps<typeof PromoCodeBox>>) =>
  renderToStaticMarkup(
    <PromoCodeBox orderRef="R" available={false} code={null} locked={false} onChanged={async () => {}} {...props} />,
  );

describe("PromoCodeBox", () => {
  it.each([
    ["the organiser has no usable code", {}],
    ["the server did not say", { available: undefined, code: undefined, locked: undefined }],
    ["payment has started", { available: true, code: "SKY10", locked: true }],
  ])("shows nothing when %s", (_why, props) => expect(box(props)).toBe(""));

  it("offers the box when a code could work", () => {
    const html = box({ available: true });
    expect(html).toContain("Apply");
    expect(html).not.toContain("Remove");
  });

  it("offers Remove and a replacement when the order holds a code", () => {
    const html = box({ available: true, code: "SKY10" });
    expect(html).toContain('aria-label="Remove promo code SKY10"');
    expect(html).toContain("<form");
  });

  // Paused or ended after it was applied: it could otherwise block the payment.
  it("still offers Remove when no code can be applied any more", () => {
    const html = box({ available: false, code: "SKY10" });
    expect(html).toContain("Remove promo code SKY10");
    expect(html).not.toContain("<form");
  });
});

describe("refusals", () => {
  it.each(["invalid", "ended", "used_up", "not_applicable", "locked", "not_payable", "not_found"] as const)(
    "keeps the database's %s", (outcome) => expect(refusalFor(outcome)).toBe(outcome));

  it("does not say that promo codes are off", () => expect(refusalFor("disabled")).toBe("invalid"));

  // Names on Object.prototype and the app's own reasons are not outcomes.
  it.each([null, undefined, "", "new_outcome", "toString", "empty", "too_many_tries"])(
    "treats %j as a fault, not a bad code", (outcome) => expect(refusalFor(outcome)).toBe("unavailable"));

  it.each(Object.entries(PROMO_REFUSALS))("%s has English and Burmese", (_reason, text) => {
    expect(text.message).toMatch(/^[\x20-\x7e]+\.$/);
    expect(text.message_mm).toMatch(/[\u1000-\u109f]/);
  });
});

describe("changePromoCode", () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (value: unknown) => {
    const call = vi.fn(async () => value as Response);
    vi.stubGlobal("fetch", call);
    return call;
  };

  it("sends the code, and nothing about price", async () => {
    const call = answer(Response.json({ promo_code: "SKY10" }));
    expect(await changePromoCode("A/B", "sky10")).toBeNull();
    expect(call).toHaveBeenCalledWith("/api/public/enrollment/A%2FB/promo", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: '{"code":"sky10"}',
    });
  });

  it("removes with DELETE", async () => {
    const call = answer(Response.json({}));
    expect(await changePromoCode("R", null)).toBeNull();
    expect(call).toHaveBeenCalledWith("/api/public/enrollment/R/promo", { method: "DELETE" });
  });

  it("passes on the server's message", async () => {
    answer(Response.json({ message: "No.", message_mm: "မရပါ။" }, { status: 422 }));
    expect(await changePromoCode("R", "X")).toEqual({ message: "No.", message_mm: "မရပါ။" });
  });

  it("asks to try again when the answer is not readable", async () => {
    answer(new Response("<html>", { status: 502 }));
    expect((await changePromoCode("R", "X"))?.message).toBe(PROMO_REFUSALS.unavailable.message);
  });

  it("asks to try again when the connection fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
    expect((await changePromoCode("R", "X"))?.message).toBe(PROMO_REFUSALS.unavailable.message);
  });
});

// Reading the source is the only check that covers both pages.
describe("both checkout pages", () => {
  it.each([
    ["src/app/(public)/enroll/[slug]/checkout/page.tsx", "<form onSubmit={handleSubmit}"],
    ["src/app/(public)/enroll/payment/[ref]/page.tsx", "Pay via Stripe"],
  ])("%s has the box before the payment action", (file, payment) => {
    const source = readFileSync(join(process.cwd(), file), "utf8");
    expect(source.match(/<PromoCodeBox/g)).toHaveLength(1);
    expect(source.indexOf("<PromoCodeBox")).toBeLessThan(source.indexOf(payment));
  });
});
