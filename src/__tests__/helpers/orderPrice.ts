// lock_order_price for route tests that are not about promo codes: the order is
// "not covered", so it is priced as it was before they existed.

type Rpc = (...args: never[]) => unknown;

export const lockAnswer = (outcome: string, subtotal: number | null = null, discount: number | null = null, fee: number | null = null) => ({
  data: [{ outcome, ticket_subtotal: subtotal, discount, platform_fee: fee }],
  error: null,
});

/** Answers lock_order_price itself and hands every other call to `rpc`. */
export const withOrderPrice =
  (rpc?: Rpc) =>
  (...args: unknown[]) => {
    if (args[0] === "lock_order_price") return Promise.resolve(lockAnswer("not_covered"));
    if (!rpc) throw new Error(`unexpected rpc: ${String(args[0])}`);
    return rpc(...(args as never[]));
  };
