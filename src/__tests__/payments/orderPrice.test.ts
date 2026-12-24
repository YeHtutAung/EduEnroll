import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";
import { priceForPayment, readExpectedTotal } from "@/server/payments/orderPrice";

type Row = Record<string, unknown>;
type Result = { data: unknown; error: { message: string } | null };

let tables: Record<string, Result>;
let lock: Result;
const rpc = vi.fn<(name: string, args: Row) => Promise<Result>>(async () => lock);

// Awaiting the chain, .single() and .maybeSingle() all answer by table name.
const from = (table: string) => {
  const result = async () => tables[table] ?? { data: null, error: null };
  const chain: Row = { maybeSingle: result, single: result };
  for (const m of ["select", "eq", "in", "order"]) chain[m] = () => chain;
  chain.then = (resolve: (v: Result) => unknown) => result().then(resolve);
  return chain;
};
const client = { from, rpc } as unknown as Parameters<typeof priceForPayment>[0];

const ORDER = {
  id: "e-1", tenant_id: "t-1", status: "pending_payment", quantity: 2,
  classes: { id: "c-1", fee_amount: 10_000 }, enrollment_items: null,
};
const lockRow = (outcome: string, s: number | null = null, d: number | null = null, f: number | null = null): Result => ({
  data: [{ outcome, ticket_subtotal: s, discount: d, platform_fee: f }], error: null,
});
const partPaid = { data: [{ amount: 19_000, received_amount: 9_000, platform_fee: 1_000 }], error: null };

async function body(res: unknown) {
  expect(res).toBeInstanceOf(NextResponse);
  const r = res as NextResponse;
  return { status: r.status, ...(await r.json()) };
}

beforeEach(() => {
  rpc.mockClear();
  tables = {
    tenants: { data: { payment_mode: "mmqr", platform_fee_mode: "per_transaction", platform_fee_amount: 1_000 }, error: null },
    promo_redemptions: { data: { code: "SKY10", discount_amount: 2_000 }, error: null },
  };
  lock = lockRow("locked", 20_000, 2_000, 1_000);
});

describe("priceForPayment", () => {
  it("passes the quote to the lock and charges the saved price", async () => {
    const price = await priceForPayment(client, ORDER, { expectedTotal: 19_000 });
    expect(rpc).toHaveBeenCalledWith("lock_order_price", {
      p_enrollment_id: "e-1", p_tenant_id: "t-1",
      p_subtotal: 20_000, p_discount: 2_000, p_fee: 1_000, p_expected_total: 19_000,
    });
    expect(price).toEqual({
      ticketSubtotal: 20_000, discount: 2_000, platformFee: 1_000, total: 19_000,
      promoCode: "SKY10", charge: 19_000, recordedFee: 1_000, isRemainder: false,
    });
  });

  it("charges the snapshot, not today's ticket price", async () => {
    lock = lockRow("already_locked", 16_000, 1_600, 500);
    expect(await priceForPayment(client, ORDER)).toMatchObject({ total: 14_900, charge: 14_900, recordedFee: 500 });
  });

  it("refuses when a locked order's total is not the one shown", async () => {
    lock = lockRow("already_locked", 16_000, 1_600, 500);
    expect(await body(await priceForPayment(client, ORDER, { expectedTotal: 19_000 }))).toMatchObject({
      status: 409, code: "total_changed", total_amount: 14_900, amount_due: 14_900,
    });
  });

  it.each([["quote_changed", "total_changed"], ["price_changed", "price_changed"]])(
    "answers %s with the new amounts", async (outcome, code) => {
      lock = lockRow(outcome, 20_000, 0, 1_000);
      expect(await body(await priceForPayment(client, ORDER))).toMatchObject({
        status: 409, code, ticket_subtotal: 20_000, discount_amount: 0, platform_fee: 1_000, total_amount: 21_000,
      });
    });

  it("prices an uncovered order as before, and ignores the total shown", async () => {
    tables.promo_redemptions = { data: null, error: null };
    lock = lockRow("not_covered");
    expect(await priceForPayment(client, ORDER, { expectedTotal: 1 })).toMatchObject({ charge: 21_000, recordedFee: 1_000 });
  });

  it("charges an uncovered order no fee when the fee settings can't be read", async () => {
    tables.promo_redemptions = { data: null, error: null };
    tables.tenants = { data: null, error: { message: "down" } };
    lock = lockRow("not_covered");
    expect(await priceForPayment(client, ORDER)).toMatchObject({ charge: 20_000, recordedFee: 0 });
    expect(rpc.mock.calls[0][1].p_fee).toBeNull();
  });

  it("passes null for a discount it could not read", async () => {
    tables.promo_redemptions = { data: null, error: { message: "down" } };
    lock = lockRow("quote_unavailable");
    expect((await body(await priceForPayment(client, ORDER))).status).toBe(503);
    expect(rpc.mock.calls[0][1].p_discount).toBeNull();
  });

  it.each(["quote_unavailable", "missing_snapshot", "something_new"])("starts no payment on %s", async (outcome) => {
    lock = lockRow(outcome);
    expect((await body(await priceForPayment(client, ORDER))).status).toBe(503);
  });

  it("starts no payment when the lock itself fails", async () => {
    lock = { data: null, error: { message: "down" } };
    expect((await body(await priceForPayment(client, ORDER))).status).toBe(503);
  });

  it("charges a part-paid order its remaining balance and records no fee", async () => {
    tables.payments = partPaid;
    lock = lockRow("already_locked", 20_000, 2_000, 1_000);
    expect(await priceForPayment(client, { ...ORDER, status: "partial_payment" }, { expectedTotal: 10_000 }))
      .toMatchObject({ total: 19_000, charge: 10_000, recordedFee: 0, isRemainder: true });
  });

  it("compares a part-paid order with its remaining balance", async () => {
    tables.payments = partPaid;
    lock = lockRow("already_locked", 20_000, 2_000, 1_000);
    expect(await body(await priceForPayment(client, { ...ORDER, status: "partial_payment" }, { expectedTotal: 19_000 })))
      .toMatchObject({ status: 409, amount_due: 10_000, total_amount: 19_000 });
  });

  it("refuses a gateway charge with no balance, but not a receipt", async () => {
    tables.payments = { data: [{ amount: 19_000, received_amount: 19_000, platform_fee: 1_000 }], error: null };
    lock = lockRow("already_locked", 20_000, 2_000, 1_000);
    const order = { ...ORDER, status: "partial_payment" };
    expect((await body(await priceForPayment(client, order))).status).toBe(409);
    expect(await priceForPayment(client, order, { mode: "receipt" })).toMatchObject({ total: 19_000 });
  });

  it("asks refuse before saving a price", async () => {
    const refuse = (n: number) => (n < 50_000 ? NextResponse.json({}, { status: 422 }) : null);
    expect((await body(await priceForPayment(client, ORDER, { refuse }))).status).toBe(422);
    expect(rpc).not.toHaveBeenCalled();
  });

  describe("a minimum, when the order's price is already saved", () => {
    const refuse = (n: number) => (n < 20_000 ? NextResponse.json({}, { status: 422 }) : null);
    // Today's quote is 19,000, below the minimum.
    beforeEach(() => { tables.enrollments = { data: { price_locked_at: "2027-01-01T00:00:00Z" }, error: null }; });

    it("is compared with the saved price, not today's", async () => {
      lock = lockRow("already_locked", 24_000, 2_000, 1_000);
      expect(await priceForPayment(client, ORDER, { refuse, expectedTotal: 23_000 })).toMatchObject({ charge: 23_000 });
    });

    it("still refuses a saved price below it", async () => {
      lock = lockRow("already_locked", 16_000, 1_600, 500);
      expect((await body(await priceForPayment(client, ORDER, { refuse }))).status).toBe(422);
    });

    it("asks the buyer to retry when the order can't be read", async () => {
      tables.enrollments = { data: null, error: { message: "down" } };
      expect((await body(await priceForPayment(client, ORDER, { refuse }))).status).toBe(503);
      expect(rpc).not.toHaveBeenCalled();
    });
  });
});

describe("readExpectedTotal", () => {
  it.each([[undefined, undefined], [null, undefined], [0, 0], [19_000, 19_000], ["19000", 19_000]])(
    "reads %s", (input, out) => expect(readExpectedTotal(input)).toBe(out));
  it.each([-1, 1.5, "abc", "", "1e3", {}, 3_000_000_000])("refuses %s", (input) =>
    expect((readExpectedTotal(input) as NextResponse).status).toBe(400));
});
