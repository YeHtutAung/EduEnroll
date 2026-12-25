import { describe, it, expect } from "vitest";
import { linesForCharge, orderAmounts } from "@/server/payments/orderAmounts";
import { computeOrderTotal, displayTotals } from "@/server/payments/platformFee";

const live = { ticketSubtotal: 20_000, feeIfUnpaid: 1_000 };
const held = { code: "SKY10", discount_amount: 2_000 };
const locked = {
  price_locked_at: "2026-12-25T00:00:00Z",
  locked_ticket_subtotal: 16_000, locked_discount: 1_600, locked_platform_fee: 500,
};
const sum = (lines: { amount: number; quantity: number }[]) => lines.reduce((n, l) => n + l.amount * l.quantity, 0);

describe("computeOrderTotal with a discount", () => {
  it("takes it off the total and leaves the fee alone", () => {
    const tenant = { payment_mode: "mmqr", platform_fee_mode: "per_ticket", platform_fee_amount: 500 };
    expect(computeOrderTotal([{ fee_amount: 10_000, quantity: 1, pack_size: 3 }], tenant, 0, 1_000))
      .toMatchObject({ ticketSubtotal: 10_000, discount: 1_000, platformFee: 1_500, total: 10_500 });
  });
});

describe("displayTotals with a discount", () => {
  it("reads a discounted full payment as the order total", () => {
    expect(displayTotals(20_000, { amount: 19_000, platform_fee: 1_000 }, 0, 2_000)).toEqual({ platformFee: 1_000, total: 19_000 });
  });
  it("still reads a smaller payment as a remaining balance", () => {
    expect(displayTotals(20_000, { amount: 10_000, platform_fee: 0 }, 1_000, 2_000)).toEqual({ platformFee: 1_000, total: 19_000 });
  });
  it("works out an unrecorded fee from the net tickets", () => {
    expect(displayTotals(20_000, { amount: 19_000, platform_fee: 0 }, 0, 2_000)).toEqual({ platformFee: 1_000, total: 19_000 });
  });
});

describe("orderAmounts", () => {
  it("changes nothing without a discount", () => {
    expect(orderAmounts({}, live)).toMatchObject({ discount: 0, netTickets: 20_000, total: 21_000, promoCode: null, locked: false });
  });
  it.each([["an object", held], ["a list", [held]]])("reads the discount embedded as %s", (_l, promo_redemptions) => {
    expect(orderAmounts({ promo_redemptions }, live)).toMatchObject({ discount: 2_000, netTickets: 18_000, total: 19_000, promoCode: "SKY10" });
  });
  it("answers from the saved price only once locked", () => {
    expect(orderAmounts({ ...locked, promo_redemptions: [held] }, live, { amount: 99_000, platform_fee: 9_000 }))
      .toEqual({ ticketSubtotal: 16_000, discount: 1_600, netTickets: 14_400, platformFee: 500, total: 14_900, promoCode: "SKY10", locked: true });
  });
});

describe("linesForCharge", () => {
  const lines = [{ name: "GA", amount: 10_000, quantity: 2 }];
  const price = { ticketSubtotal: 20_000, discount: 0, platformFee: 1_000, promoCode: null, charge: 21_000, isRemainder: false };

  it("keeps the ticket lines of an ordinary order", () => {
    expect(linesForCharge(lines, price)).toEqual([...lines, { name: "Online platform fee", amount: 1_000, quantity: 1 }]);
  });
  it("sends one combined line for a discounted order", () => {
    const out = linesForCharge(lines, { ...price, discount: 2_000, promoCode: "SKY10", charge: 19_000 });
    expect(out[0]).toEqual({ name: "Tickets (promo SKY10)", amount: 18_000, quantity: 1 });
    expect(sum(out)).toBe(19_000);
  });
  it("combines the lines when they no longer match the saved price", () => {
    const out = linesForCharge(lines, { ...price, ticketSubtotal: 16_000, charge: 17_000 });
    expect(out[0].name).toBe("Tickets");
    expect(sum(out)).toBe(17_000);
  });
  it("sends one line for a remaining balance", () => {
    expect(linesForCharge(lines, { ...price, charge: 5_000, isRemainder: true })).toEqual([{ name: "Remaining balance", amount: 5_000, quantity: 1 }]);
  });
});
