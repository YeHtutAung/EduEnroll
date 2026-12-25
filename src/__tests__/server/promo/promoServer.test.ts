import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const consume = vi.fn();
vi.mock("@/server/buyers/rateLimit", () => ({ consumeRateLimit: (...args: unknown[]) => consume(...args) }));

import { promoAvailable, type PromoOrder } from "@/server/promo/promoAvailable";
import { limitPromoTry } from "@/server/promo/promoLimits";

type Answer = { data: unknown; error: { message: string } | null };
let answers: Record<string, Answer>;
let read: string[];

// The filters themselves are checked against a real database, in
// db/promo-code-box.db.test.ts.
const admin = {
  from: (table: string) => {
    read.push(table);
    const chain: Record<string, unknown> = {
      maybeSingle: async () => answers[table],
      limit: async () => answers[table],
    };
    for (const step of ["select", "eq", "or"]) chain[step] = () => chain;
    return chain;
  },
} as never;

const order: PromoOrder = {
  tenantId: "t1", status: "pending_payment", enrolledAt: "2027-01-02T00:00:00+00:00", paymentStarted: false, intakeIds: ["i1"],
};

beforeEach(() => {
  read = [];
  answers = {
    promo_settings: { data: { enabled_at: "2027-01-01T00:00:00+00:00" }, error: null },
    promo_codes: { data: [{ id: "c1" }], error: null },
  };
  consume.mockReset().mockResolvedValue("ok");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("promoAvailable", () => {
  it("is true when a code could work", async () => expect(await promoAvailable(admin, order)).toBe(true));

  it.each<[string, Partial<PromoOrder>]>([
    ["not waiting for payment", { status: "confirmed" }],
    ["part-paid", { status: "partial_payment" }],
    ["already being paid", { paymentStarted: true }],
    ["of unknown age", { enrolledAt: null }],
    ["without a known event", { intakeIds: [null, undefined] }],
  ])("is false, without a query, for an order %s", async (_why, over) => {
    expect(await promoAvailable(admin, { ...order, ...over })).toBe(false);
    expect(read).toEqual([]);
  });

  it.each([null, "2027-01-03T00:00:00+00:00"])("is false when promo codes were turned on at %s", async (enabled_at) => {
    answers.promo_settings.data = { enabled_at };
    expect(await promoAvailable(admin, order)).toBe(false);
    expect(read).toEqual(["promo_settings"]);
  });

  it.each(["promo_settings", "promo_codes"])("hides the box when %s can't be read", async (table) => {
    answers[table] = { data: null, error: { message: "down" } };
    expect(await promoAvailable(admin, order)).toBe(false);
    expect(console.error).toHaveBeenCalled();
  });
});

describe("limitPromoTry", () => {
  const headers = new Headers({ "x-real-ip": "203.0.113.9" });

  it("counts 10 per order, then 60 per address, in 15 minutes", async () => {
    expect(await limitPromoTry(admin, "order-1", headers)).toBe("ok");
    expect(consume.mock.calls.map((c) => c.slice(2))).toEqual([[900, 10], [900, 60]]);
    const keys = consume.mock.calls.map((c) => c[1] as string);
    expect(keys[0]).toMatch(/^promoorder:.{22}$/);
    expect(keys[1]).toMatch(/^promoip:.{22}$/);
    expect(keys.join()).not.toMatch(/order-1|203\.0/);
  });

  it.each(["limited", "unavailable"])("stops at an order that is %s", async (result) => {
    consume.mockResolvedValueOnce(result);
    expect(await limitPromoTry(admin, "order-1", headers)).toBe(result);
    expect(consume).toHaveBeenCalledTimes(1);
  });
});
