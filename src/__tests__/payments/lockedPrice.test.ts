import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { lockAnswer } from "../helpers/orderPrice";

// The Stripe card form and the bank-transfer upload. The other seven routes
// have the same cases in topUpCharge.test.ts.

type Row = Record<string, unknown>;

let lockResult: unknown;
const asked = vi.fn();

const enrollment = {
  id: "e-1", enrollment_ref: "R", tenant_id: "ten-1", class_id: "c-1", quantity: 1, status: "pending_payment",
  // The live price differs from the saved one.
  classes: { id: "c-1", fee_amount: 99_000 }, enrollment_items: null,
};

function chainFor(table: string) {
  const single = async () => {
    if (table === "enrollments") return { data: enrollment, error: null };
    if (table === "tenants") return { data: { currency: "SGD", payment_mode: "stripe", platform_fee_mode: "none" }, error: null };
    return { data: null, error: null };
  };
  const chain: Row = { single, maybeSingle: single };
  for (const m of ["select", "update", "eq", "in", "or", "not", "is", "neq", "order", "limit"]) chain[m] = () => chain;
  chain.insert = (row: Row) => {
    if (table === "payments") asked({ amount: row.amount, fee: row.platform_fee });
    return chain;
  };
  chain.then = (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve);
  return chain;
}

vi.mock("@/lib/api", async (original) => ({ ...(await original<object>()), resolveTenantId: async () => "ten-1" }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: chainFor,
    rpc: async (name: string) =>
      name === "lock_order_price" ? lockResult : { data: null, error: { message: "stop after Stripe" } },
    storage: { from: () => ({ upload: async () => ({ error: null }), remove: async () => ({ error: null }) }) },
  }),
}));
vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({
    paymentIntents: {
      create: async (a: { amount: number }) => {
        asked({ amount: a.amount / 100 });
        return { id: "pi", client_secret: "s", status: "requires_payment_method" };
      },
      cancel: async () => ({}),
    },
  }),
}));

const send: Record<string, (expected: number) => Promise<Response>> = {
  "stripe/intent": async (expected) => {
    const { POST } = await import("@/app/api/public/payments/stripe/intent/route");
    return POST(new NextRequest("https://t.kuunyi.com/x", {
      method: "POST", body: JSON.stringify({ enrollmentRef: "R", expected_total: expected }),
    }));
  },
  upload: async (expected) => {
    const { POST } = await import("@/app/api/public/payments/upload/route");
    const form = new FormData();
    form.append("enrollment_ref", "R");
    form.append("expected_total", String(expected));
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);
    form.append("proof_image", new File([png], "r.png", { type: "image/png" }));
    return POST(new NextRequest("https://t.kuunyi.com/x", { method: "POST", body: form }));
  },
};

beforeEach(() => {
  asked.mockClear();
  process.env.STRIPE_SALES_OPEN = "true";
});

describe.each(Object.keys(send))("%s with a saved price", (route) => {
  it("asks for the saved, discounted total", async () => {
    lockResult = lockAnswer("already_locked", 40_000, 4_000, 3_000);
    await send[route](39_000);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(asked).toHaveBeenCalledWith(route === "upload" ? { amount: 39_000, fee: 3_000 } : { amount: 39_000 });
  });

  it("starts nothing when the buyer saw another total, and says the new one", async () => {
    lockResult = lockAnswer("already_locked", 40_000, 4_000, 3_000);
    const res = await send[route](43_000);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "total_changed", amount_due: 39_000 });
    expect(asked).not.toHaveBeenCalled();
  });

  it("starts nothing when the price could not be saved", async () => {
    lockResult = { data: null, error: { message: "down" } };
    expect((await send[route](39_000)).status).toBe(503);
    expect(asked).not.toHaveBeenCalled();
  });
});
