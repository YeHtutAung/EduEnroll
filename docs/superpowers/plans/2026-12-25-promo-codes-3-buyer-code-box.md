# Promo Codes PR 3: Buyer Code Box Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A buyer can enter, replace or remove a promo code in the order summary on both checkout pages, and sees the new total before paying.

**Architecture:** PR 1's database functions already decide whether a code applies and how much it takes off. This PR adds a public API that calls them, a check that tells the pages when to offer the box, and one shared box used by both pages. The browser sends only the code and then reads the order again. It never works out a price.

**Tech Stack:** Next.js 14 App Router, TypeScript, Supabase Postgres, Tailwind, Vitest.

**Spec:** [Promo codes: design](../specs/2026-12-24-promo-codes-design.md), approved 2026-12-24. This plan covers "Buyer: code box", "Messages" and "Guessing" in section 7, and `promo_available` in section 6.

---

## Scope

This is PR 3 of four. It needs PR 1 (#538) and PR 2 (#540), both merged into `dev`.

**There is no migration.** PR 1's migration already has everything this needs.

**What people see after this PR:** nothing new. The platform switch (`promo_settings.enabled_at`) stays off, and while it is off the box never appears.

**Not in this PR:** Sales Analytics and GA4 item prices (PR 4), and turning promo codes on.

## Decisions made while planning

The design left these open. The owner can change any of them when reviewing this plan.

| # | Decision | Why |
|---|---|---|
| D1 | While an order holds a code, Remove is always offered until payment starts, even if the code has since been paused or has ended. | If the ticket price changes after a code is applied, payment is refused until the buyer applies the code again or removes it. Without Remove, a buyer with a paused code could not pay. |
| D2 | Removing a code is not counted as a try, and works when the limiter is down. | It reveals nothing about codes, and it must never block a payment. |
| D3 | The box can appear for a code that is already fully used. The buyer then reads "This promo code has been fully used." | Hiding it would mean counting uses on every page load. The design's rule for showing the box doesn't mention the limit either. |
| D4 | If the check for showing the box fails, the box is hidden and the order can be paid as usual. | Promo codes must never stop a sale. |
| D5 | Three messages the design doesn't list: an empty field, an order that is no longer waiting for payment, and "We could not check the promo code just now. Please try again." | A database fault must not read as "your code is bad". |
| D6 | Messages are shown in English and Burmese together. | The checkout pages already do this. |

## How this plan was checked

The code below was built and run in a scratch copy of `dev` at `b381c87c` on 2026-12-25.

| Check | Result |
|---|---|
| Full test suite | 275 files, 5,011 tests, all pass |
| Database tests on the local Supabase stack | 25 files, 518 tests, all pass. 12 are new and run the real routes against the real database. |
| Type-check, lint, `next build` | Exit 0 |
| Browser, phone width, local stack with made-up orders | See below |

In the browser: unknown, ended and too-large codes; applying a code on both pages; the half-filled details form kept its values; a ticket price changed after applying, then applied again; a paused code removed; an order whose payment had started; and an organiser with no codes, whose page had no box.

**Not proven yet:**

- A real payment with a code, through any provider. Task 5 covers one on the dev site.
- The box after closing the MMQR or PayPay window, or after a PayNow QR is made. The code is there, but it was not run against a provider.
- A real phone.
- The Burmese wording. It needs a native speaker's review before release.

## Before you start

- [ ] **Work in a new worktree from `origin/dev`:**

```bash
git fetch origin
git log origin/dev --oneline | grep 540
git worktree add .claude/worktrees/promo-codes-3 -b feat/promo-codes-buyer origin/dev
cd .claude/worktrees/promo-codes-3
git config user.email   # must be the personal address
npm ci
```

- `npm ci` changes `public/mockServiceWorker.js`. Never commit that change.
- Copy `.env.test.local` from the main checkout for the database tests. It must point at the local stack, never at dev or production.
- The local stack needs both promo migrations (`20261225120000` and `20261226120000`).
- Before each commit, run `git status` and `git diff --staged`.
- **Applying a `diff` block:** save it outside the repo and run `git apply --ignore-whitespace <file>`. If it doesn't apply, make the same edit by hand.

## File structure

| File | Responsibility |
|---|---|
| `src/server/promo/promoAvailable.ts` | Whether to offer the box on an order |
| `src/server/promo/promoLimits.ts` | Counting tries |
| `src/lib/promo/promoOutcome.ts` | Every refusal's status and wording |
| `src/app/api/public/enrollment/[ref]/promo/route.ts` | Apply (`POST`) and remove (`DELETE`) |
| `src/app/api/public/enrollment/[ref]/route.ts`, `src/app/api/public/status/route.ts` | Add `promo_available` |
| `src/lib/promo/promoRequest.ts` | The browser's call to the API |
| `src/components/payments/PromoCodeBox.tsx` | The box |
| The two checkout pages | Show the box and refresh the total |

---

### Task 1: When to offer the box, and counting tries

**Files:**

- Create: `src/server/promo/promoAvailable.ts`
- Create: `src/server/promo/promoLimits.ts`
- Test: `src/__tests__/server/promo/promoServer.test.ts`

`promoAvailable` runs on every order and status read, so it stops as early as it can: no query for an order that can't take a code, and one small query while promo codes are off.

- [ ] **Step 1: Write the failing test**

`src/__tests__/server/promo/promoServer.test.ts`:

```ts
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
```

- [ ] **Step 2: Run it to see it fail**

Run: `npx vitest run src/__tests__/server/promo`
Expected: FAIL, `@/server/promo/promoAvailable` not found.

- [ ] **Step 3: Write both files**

`src/server/promo/promoAvailable.ts`:

```ts
import type { createAdminClient } from "@/lib/supabase/admin";

type Admin = ReturnType<typeof createAdminClient>;

export type PromoOrder = {
  tenantId: string;
  status: string;
  /** enrollments.enrolled_at: the same time apply_promo_code compares. */
  enrolledAt: string | null | undefined;
  /** Its price is saved, or it has a payment row. */
  paymentStarted: boolean;
  /** The events its tickets belong to. */
  intakeIds: (string | null | undefined)[];
};

/**
 * Whether to offer the code box: promo codes are on for this order, and the
 * organiser has a code that could work on it. apply_promo_code still decides.
 *
 * Never throws and never blocks: a failed read hides the box, and the order can
 * be paid as usual.
 */
export async function promoAvailable(supabase: Admin, order: PromoOrder): Promise<boolean> {
  if (order.status !== "pending_payment" || order.paymentStarted || !order.enrolledAt) return false;
  const intakeIds = [...new Set(order.intakeIds.filter((id): id is string => Boolean(id)))];
  if (intakeIds.length === 0) return false;

  try {
    const settings = (await supabase
      .from("promo_settings" as never)
      .select("enabled_at")
      .maybeSingle()) as unknown as { data: { enabled_at: string | null } | null; error: { message: string } | null };
    if (settings.error) throw new Error(settings.error.message);
    const enabledAt = settings.data?.enabled_at;
    if (!enabledAt || Date.parse(order.enrolledAt) < Date.parse(enabledAt)) return false;

    const now = new Date().toISOString();
    const codes = (await supabase
      .from("promo_codes" as never)
      .select("id")
      .eq("tenant_id", order.tenantId)
      .eq("is_active", true)
      .or(`intake_id.is.null,intake_id.in.(${intakeIds.join(",")})`)
      .or(`starts_at.is.null,starts_at.lte.${now}`)
      .or(`ends_at.is.null,ends_at.gt.${now}`)
      .limit(1)) as unknown as { data: { id: string }[] | null; error: { message: string } | null };
    if (codes.error) throw new Error(codes.error.message);
    return (codes.data ?? []).length > 0;
  } catch (err) {
    console.error("[promo] could not tell whether to offer the code box:", err instanceof Error ? err.message : err);
    return false;
  }
}
```

`src/server/promo/promoLimits.ts`:

```ts
import { createHash } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { clientIpFrom } from "@/lib/rateLimit";
import { consumeRateLimit, type RateLimitResult } from "@/server/buyers/rateLimit";

const WINDOW_SECONDS = 900;
const PER_ORDER = 10;
// Higher than the order's: many buyers can share one mobile network address.
const PER_ADDRESS = 60;

const hashed = (value: string) => createHash("sha256").update(value).digest("base64url").slice(0, 22);

/** Counts one try at a code. The order's budget goes first, then the address's. */
export async function limitPromoTry(
  admin: SupabaseClient<Database>,
  enrollmentId: string,
  headers: Headers,
): Promise<RateLimitResult> {
  const byOrder = await consumeRateLimit(admin, `promoorder:${hashed(enrollmentId)}`, WINDOW_SECONDS, PER_ORDER);
  if (byOrder !== "ok") return byOrder;
  return consumeRateLimit(admin, `promoip:${hashed(clientIpFrom(headers))}`, WINDOW_SECONDS, PER_ADDRESS);
}
```

- [ ] **Step 4: Run the test again**

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/server/promo src/__tests__/server/promo
git commit -m "feat(promo): decide when to offer the code box, and limit tries"
```

---

### Task 2: The API

**Files:**

- Create: `src/lib/promo/promoOutcome.ts`
- Create: `src/app/api/public/enrollment/[ref]/promo/route.ts`
- Test: `src/__tests__/api/public/enrollmentPromo.test.ts`

Three things to keep:

- The tenant comes from the request's host, never from the body.
- "Promo codes are off" and "another tenant's code" get the same answer as an unknown code.
- A failed order lookup spends the same budget as the existing order lookup. A database fault does not.

- [ ] **Step 1: Write the failing test**

`src/__tests__/api/public/enrollmentPromo.test.ts`:

```ts
import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const limit = vi.fn();
const rpc = vi.fn();
const lookup = vi.fn();
const filters: [string, unknown][] = [];

vi.mock("@/lib/api", () => ({ resolveTenantId: vi.fn() }));
vi.mock("@/server/promo/promoLimits", () => ({ limitPromoTry: (...args: unknown[]) => limit(...args) }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc,
    from: () => {
      const chain: Record<string, unknown> = { maybeSingle: lookup };
      chain.select = () => chain;
      chain.eq = (key: string, value: unknown) => { filters.push([key, value]); return chain; };
      return chain;
    },
  }),
}));

import { DELETE, POST } from "@/app/api/public/enrollment/[ref]/promo/route";
import { resolveTenantId } from "@/lib/api";
import { publicEnrollmentLookupLimiter } from "@/lib/rateLimit";

const params = { params: { ref: "REF-1" } };
const request = (method: string, body?: string) =>
  new NextRequest("https://t.kuunyi.com/api/public/enrollment/REF-1/promo", {
    method, headers: { "x-real-ip": "198.51.100.7" }, ...(body === undefined ? {} : { body }),
  });
const post = (body: unknown = { code: " sky10 " }) => POST(request("POST", JSON.stringify(body)), params);
const del = () => DELETE(request("DELETE"), params);
const outcome = (value: string) => ({ data: [{ outcome: value, code: null, discount_amount: null }], error: null });

beforeEach(() => {
  filters.length = 0;
  publicEnrollmentLookupLimiter.reset();
  vi.mocked(resolveTenantId).mockReset().mockResolvedValue("ten-1");
  limit.mockReset().mockResolvedValue("ok");
  lookup.mockReset().mockResolvedValue({ data: { id: "enr-1" }, error: null });
  rpc.mockReset().mockResolvedValue({ data: [{ outcome: "applied", code: "SKY10", discount_amount: 5000 }], error: null });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("POST", () => {
  it("applies the code on the tenant the request arrived at, whatever the body says", async () => {
    const res = await post({ code: " sky10 ", tenant_id: "ten-2", discount_amount: 1 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ promo_code: "SKY10", discount_amount: 5000 });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(filters).toEqual([["enrollment_ref", "REF-1"], ["tenant_id", "ten-1"]]);
    expect(rpc).toHaveBeenCalledWith("apply_promo_code", {
      p_enrollment_id: "enr-1", p_tenant_id: "ten-1", p_code: "sky10",
    });
  });

  it.each([
    ["invalid", 422, "invalid"], ["disabled", 422, "invalid"], ["ended", 422, "ended"], ["used_up", 422, "used_up"],
    ["not_applicable", 422, "not_applicable"], ["locked", 409, "locked"], ["not_payable", 409, "not_payable"],
    ["not_found", 404, "not_found"], ["something_new", 503, "unavailable"],
  ])("answers %s with %i %s", async (from, status, code) => {
    rpc.mockResolvedValue(outcome(from));
    const res = await post();
    expect(res.status).toBe(status);
    expect(await res.json()).toMatchObject({ code, message: expect.any(String), message_mm: expect.any(String) });
  });

  it("answers 503 when the database fails, not that the code is bad", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "down" } });
    expect((await post()).status).toBe(503);
  });

  it.each(["not json", "null", "{}", '{"code":5}', '{"code":"  "}'])("refuses %s without spending a try", async (body) => {
    const res = await POST(request("POST", body), params);
    expect(res.status).toBe(400);
    expect(limit).not.toHaveBeenCalled();
  });

  it.each([["limited", 429], ["unavailable", 503]])("does not apply when the limiter says %s", async (result, status) => {
    limit.mockResolvedValue(result);
    expect((await post()).status).toBe(status);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("DELETE", () => {
  it("removes the code, even when the limiter is unavailable", async () => {
    limit.mockResolvedValue("unavailable");
    rpc.mockResolvedValue({ data: "removed", error: null });
    expect((await del()).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("remove_promo_code", { p_enrollment_id: "enr-1", p_tenant_id: "ten-1" });
  });

  it.each([["locked", 409], ["not_payable", 409], ["not_found", 404]])("answers %s with %i", async (data, status) => {
    rpc.mockResolvedValue({ data, error: null });
    expect((await del()).status).toBe(status);
  });

  it("answers 503 when the database fails", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "down" } });
    expect((await del()).status).toBe(503);
  });
});

describe.each([["POST", post], ["DELETE", del]])("%s order lookups", (_method, send) => {
  it("counts a missing order as a miss, then refuses the address", async () => {
    lookup.mockResolvedValue({ data: null, error: null });
    for (let i = 0; i < 10; i++) expect((await send()).status).toBe(404);
    lookup.mockResolvedValue({ data: { id: "enr-1" }, error: null });
    const res = await send();
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("does not count a database fault as a miss", async () => {
    lookup.mockResolvedValue({ data: null, error: { code: "08006" } });
    for (let i = 0; i < 11; i++) expect((await send()).status).toBe(503);
  });

  it("passes on an unknown tenant's answer", async () => {
    vi.mocked(resolveTenantId).mockResolvedValue(NextResponse.json({}, { status: 404 }));
    expect((await send()).status).toBe(404);
    expect(lookup).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `npx vitest run src/__tests__/api/public/enrollmentPromo.test.ts`
Expected: FAIL, the route file is not found.

- [ ] **Step 3: Write the messages**

`src/lib/promo/promoOutcome.ts`:

```ts
// What a buyer is told when a promo code can't be applied or removed.
// Shared by the API route and the code box. Pure: no database.
// Design: docs/superpowers/specs/2026-12-24-promo-codes-design.md, section 7.

export type PromoRefusal =
  | "invalid"
  | "ended"
  | "used_up"
  | "not_applicable"
  | "locked"
  | "not_payable"
  | "not_found"
  | "empty"
  | "too_many_tries"
  | "unavailable";

export type PromoMessage = { message: string; message_mm: string };

export const PROMO_REFUSALS: Record<PromoRefusal, PromoMessage & { status: number }> = {
  invalid: {
    status: 422,
    message: "This promo code isn't valid for this order.",
    message_mm: "ဤပရိုမိုကုဒ်ကို ဤအော်ဒါတွင် အသုံးပြု၍ မရပါ။",
  },
  ended: {
    status: 422,
    message: "This promo code has ended.",
    message_mm: "ဤပရိုမိုကုဒ် သက်တမ်းကုန်သွားပါပြီ။",
  },
  used_up: {
    status: 422,
    message: "This promo code has been fully used.",
    message_mm: "ဤပရိုမိုကုဒ်ကို အသုံးပြုနိုင်သည့် အကြိမ်အရေအတွက် ပြည့်သွားပါပြီ။",
  },
  not_applicable: {
    status: 422,
    message: "This promo code can't be used on this order amount.",
    message_mm: "ဤပရိုမိုကုဒ်ကို ဤအော်ဒါပမာဏတွင် အသုံးပြု၍ မရပါ။",
  },
  locked: {
    status: 409,
    message: "Payment has started, so the promo code can't be changed.",
    message_mm: "ငွေပေးချေမှု စတင်ပြီးဖြစ်၍ ပရိုမိုကုဒ်ကို ပြောင်းလဲ၍ မရပါ။",
  },
  not_payable: {
    status: 409,
    message: "This order is not waiting for payment, so the promo code can't be changed.",
    message_mm: "ဤအော်ဒါသည် ငွေပေးချေရန် စောင့်ဆိုင်းနေခြင်း မဟုတ်သဖြင့် ပရိုမိုကုဒ်ကို ပြောင်းလဲ၍ မရပါ။",
  },
  not_found: {
    status: 404,
    message: "Order not found.",
    message_mm: "အော်ဒါကို ရှာမတွေ့ပါ။",
  },
  empty: {
    status: 400,
    message: "Enter a promo code.",
    message_mm: "ပရိုမိုကုဒ် ထည့်ပါ။",
  },
  too_many_tries: {
    status: 429,
    message: "Too many tries. Please wait and try again.",
    message_mm: "ကြိုးစားမှု များလွန်းပါသည်။ ခဏစောင့်ပြီး ထပ်မံကြိုးစားပါ။",
  },
  unavailable: {
    status: 503,
    message: "We could not check the promo code just now. Please try again.",
    message_mm: "ပရိုမိုကုဒ်ကို ယခု စစ်ဆေး၍ မရသေးပါ။ ထပ်မံကြိုးစားပါ။",
  },
};

const FROM_DATABASE = new Set<string>([
  "invalid", "ended", "used_up", "not_applicable", "locked", "not_payable", "not_found",
]);

/**
 * apply_promo_code's or remove_promo_code's outcome as a refusal. "disabled"
 * reads the same as an unknown code. Anything unexpected is a fault, not a
 * verdict on the code.
 */
export function refusalFor(outcome: string | null | undefined): PromoRefusal {
  if (outcome === "disabled") return "invalid";
  return outcome && FROM_DATABASE.has(outcome) ? (outcome as PromoRefusal) : "unavailable";
}
```

- [ ] **Step 4: Write the route**

`src/app/api/public/enrollment/[ref]/promo/route.ts`:

```ts
import { NextRequest, NextResponse } from "next/server";
import { resolveTenantId } from "@/lib/api";
import { PROMO_REFUSALS, refusalFor, type PromoRefusal } from "@/lib/promo/promoOutcome";
import { clientIpFrom, publicEnrollmentLookupLimiter } from "@/lib/rateLimit";
import { createAdminClient } from "@/lib/supabase/admin";
import { limitPromoTry } from "@/server/promo/promoLimits";

// ─── /api/public/enrollment/[ref]/promo ─────────────────────────────────────
// POST {code} applies a promo code, replacing any the order holds. DELETE
// removes it. The database functions decide; this route looks the order up,
// counts tries and words the answer.
//
// The reference is the only credential, so failed lookups spend the same
// per-address budget as GET /api/public/enrollment/[ref]. Do not remove that
// without replacing it.

type Admin = ReturnType<typeof createAdminClient>;
type Params = { params: { ref: string } };

const NO_STORE = { "Cache-Control": "no-store" };

function refuse(reason: PromoRefusal, headers: Record<string, string> = {}) {
  const { status, message, message_mm } = PROMO_REFUSALS[reason];
  return NextResponse.json(
    { error: "Promo code refused", code: reason, message, message_mm },
    { status, headers: { ...NO_STORE, ...headers } },
  );
}

/** The order on the tenant this request arrived at, or the answer to send. */
async function findOrder(
  request: NextRequest,
  ref: string,
): Promise<{ supabase: Admin; tenantId: string; orderId: string } | NextResponse> {
  const clientIp = clientIpFrom(request.headers);
  if (publicEnrollmentLookupLimiter.isBlocked(clientIp)) {
    return refuse("too_many_tries", { "Retry-After": String(publicEnrollmentLookupLimiter.retryAfter(clientIp)) });
  }

  const tenantId = await resolveTenantId();
  if (tenantId instanceof NextResponse) return tenantId;

  const supabase = createAdminClient();
  const { data, error } = (await supabase
    .from("enrollments")
    .select("id")
    .eq("enrollment_ref", ref.trim())
    .eq("tenant_id", tenantId)
    .maybeSingle()) as { data: { id: string } | null; error: { code?: string } | null };

  if (error) {
    // A fault is not a miss: an outage must not spend the buyers' budget.
    console.error("[promo] order lookup failed:", error.code ?? "unknown");
    return refuse("unavailable");
  }
  if (!data) {
    publicEnrollmentLookupLimiter.recordMiss(clientIp);
    return refuse("not_found");
  }
  return { supabase, tenantId, orderId: data.id };
}

export async function POST(request: NextRequest, { params }: Params) {
  const order = await findOrder(request, params.ref);
  if (order instanceof NextResponse) return order;

  const body = (await request.json().catch(() => null)) as { code?: unknown } | null;
  const code = typeof body?.code === "string" ? body.code.trim() : "";
  if (!code) return refuse("empty");

  const allowed = await limitPromoTry(order.supabase, order.orderId, request.headers);
  if (allowed === "limited") return refuse("too_many_tries");
  if (allowed !== "ok") {
    console.error("[promo] rate limiter unavailable; code not applied");
    return refuse("unavailable");
  }

  const { data, error } = (await order.supabase.rpc("apply_promo_code" as never, {
    p_enrollment_id: order.orderId,
    p_tenant_id: order.tenantId,
    p_code: code,
  } as never)) as unknown as {
    data: { outcome: string; code: string | null; discount_amount: number | null }[] | null;
    error: { message: string } | null;
  };
  const row = data?.[0];
  if (!error && row?.outcome === "applied") {
    return NextResponse.json({ promo_code: row.code, discount_amount: row.discount_amount }, { headers: NO_STORE });
  }
  const reason = refusalFor(error ? null : row?.outcome);
  if (reason === "unavailable") console.error("[promo] apply failed:", error?.message ?? row?.outcome ?? "no row");
  return refuse(reason);
}

// Not counted as a try: it reveals nothing about codes, and a buyer whose code
// stopped working must always be able to remove it and pay.
export async function DELETE(request: NextRequest, { params }: Params) {
  const order = await findOrder(request, params.ref);
  if (order instanceof NextResponse) return order;

  const { data, error } = (await order.supabase.rpc("remove_promo_code" as never, {
    p_enrollment_id: order.orderId,
    p_tenant_id: order.tenantId,
  } as never)) as unknown as { data: string | null; error: { message: string } | null };
  if (!error && data === "removed") {
    return NextResponse.json({ promo_code: null, discount_amount: 0 }, { headers: NO_STORE });
  }
  const reason = refusalFor(error ? null : data);
  if (reason === "unavailable") console.error("[promo] remove failed:", error?.message ?? data ?? "no answer");
  return refuse(reason);
}
```

- [ ] **Step 5: Run the test again**

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/lib/promo/promoOutcome.ts "src/app/api/public/enrollment/[ref]/promo" src/__tests__/api/public/enrollmentPromo.test.ts
git commit -m "feat(promo): public API to apply and remove a promo code"
```

---

### Task 3: Tell the pages, and prove it against the database

**Files:**

- Modify: `src/app/api/public/enrollment/[ref]/route.ts`
- Modify: `src/app/api/public/status/route.ts`
- Test: `src/__tests__/db/promo-code-box.db.test.ts`

One query offers the box and a database function applies the code. If they disagree, a buyer sees a box that never works, or misses one that would. This test runs both for each kind of code.

- [ ] **Step 1: Write the failing test**

`src/__tests__/db/promo-code-box.db.test.ts`:

```ts
import { randomUUID } from "crypto";
import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// ─── The buyer's code box, from the routes to the REAL database ─────────────
//
// The box is offered by one query and the code is applied by a database
// function. If the two disagree, a buyer sees a box that never works or misses
// one that would. Only a real PostgREST proves the query's filters.

let tenant = "";
vi.mock("@/lib/api", () => ({ resolveTenantId: async () => tenant }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () =>
    createClient(process.env.SUPABASE_TEST_URL!, process.env.SUPABASE_TEST_SERVICE_KEY!, { auth: { persistSession: false } }),
}));

import { DELETE, POST } from "@/app/api/public/enrollment/[ref]/promo/route";
import { GET as orderGET } from "@/app/api/public/enrollment/[ref]/route";
import { GET as statusGET } from "@/app/api/public/status/route";
import { publicEnrollmentLookupLimiter } from "@/lib/rateLimit";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await pool.query(text, params)).rows as T[];

type World = { tenant: string; intake: string; otherIntake: string; cls: string };
let made: string[] = [];
let enabledBefore: Date | null = null;

async function makeWorld(): Promise<World> {
  const slug = `box${randomUUID().slice(0, 8)}`;
  const one = async (text: string, params: unknown[]) => (await sql<{ id: string }>(`${text} RETURNING id`, params))[0].id;
  const t = await one(`INSERT INTO tenants (name, subdomain, org_type) VALUES ($1, $1, 'event')`, [slug]);
  made.push(t);
  const intake = (name: string) => one(`INSERT INTO intakes (tenant_id, name, year) VALUES ($1, $2, 2027)`, [t, name]);
  const [a, b] = [await intake("A"), await intake("B")];
  const cls = await one(
    `INSERT INTO classes (tenant_id, intake_id, level, fee_amount, seat_total, seat_remaining, status)
     VALUES ($1, $2, 'GA', 20000, 50, 50, 'open')`, [t, a]);
  return { tenant: t, intake: a, otherIntake: b, cls };
}

async function makeOrder(w: World, cart = true) {
  const [e] = await sql<{ id: string; ref: string }>(
    `INSERT INTO enrollments (enrollment_ref, tenant_id, student_name_en, phone, quantity, status, class_id)
     VALUES ('', $1, 'Box Test', '09000000000', 2, 'pending_payment', $2) RETURNING id, enrollment_ref AS ref`,
    [w.tenant, cart ? null : w.cls]);
  if (cart) {
    await sql(`INSERT INTO enrollment_items (enrollment_id, class_id, tenant_id, quantity, fee_amount) VALUES ($1,$2,$3,2,20000)`,
      [e.id, w.cls, w.tenant]);
  }
  return e;
}

const makeCode = (w: World, code: string, over: Record<string, unknown> = {}) => {
  const row: Record<string, unknown> = { tenant_id: w.tenant, code, discount_type: "percent", discount_value: 10, ...over };
  return sql(
    `INSERT INTO promo_codes (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map((_, i) => `$${i + 1}`).join(",")})`,
    Object.values(row));
};
const enable = (at: string | null) => sql(`UPDATE promo_settings SET enabled_at = $1::timestamptz`, [at]);
const fromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

const url = "https://t.kuunyi.com/api";
let ip = "";
const headers = () => ({ "x-real-ip": ip });
const apply = (ref: string, code: string) =>
  POST(new NextRequest(url, { method: "POST", headers: headers(), body: JSON.stringify({ code }) }), { params: { ref } });
const remove = (ref: string) => DELETE(new NextRequest(url, { method: "DELETE", headers: headers() }), { params: { ref } });
const order = async (ref: string) => (await orderGET(new NextRequest(url, { headers: headers() }), { params: { ref } })).json();
const status = async (ref: string) =>
  (await statusGET(new NextRequest(`${url}?ref=${ref}`, { headers: headers() }))).json();

beforeAll(async () => {
  enabledBefore = (await sql<{ enabled_at: Date | null }>(`SELECT enabled_at FROM promo_settings`))[0].enabled_at;
});
beforeEach(async () => {
  ip = randomUUID(); // a fresh address budget for every test
  publicEnrollmentLookupLimiter.reset();
  await enable(fromNow(-60));
});
afterEach(async () => {
  // Orders first: a code that was used can only go with its whole tenant.
  await sql(`DELETE FROM payments WHERE tenant_id = ANY($1)`, [made]);
  await sql(`DELETE FROM enrollments WHERE tenant_id = ANY($1)`, [made]);
  await sql(`DELETE FROM tenants WHERE id = ANY($1)`, [made]);
  made = [];
});
afterAll(async () => {
  await enable(enabledBefore?.toISOString() ?? null);
  await pool.end();
});

describe("offering the box", () => {
  // [why, the code's settings, offered]
  it.each<[string, (w: World) => Record<string, unknown>, boolean]>([
    ["a code for every event", () => ({}), true],
    ["a code for this event", (w) => ({ intake_id: w.intake }), true],
    ["a code in date", () => ({ starts_at: fromNow(-5), ends_at: fromNow(5) }), true],
    ["a code for another event", (w) => ({ intake_id: w.otherIntake }), false],
    ["a paused code", () => ({ is_active: false }), false],
    ["a code that has not started", () => ({ starts_at: fromNow(5) }), false],
    ["a code that has ended", () => ({ starts_at: fromNow(-9), ends_at: fromNow(-5) }), false],
  ])("%s: the box and apply agree", async (_why, over, offered) => {
    const w = await makeWorld();
    tenant = w.tenant;
    await makeCode(w, "SKY10", over(w));
    for (const cart of [true, false]) {
      const { ref } = await makeOrder(w, cart);
      expect((await order(ref)).promo_available).toBe(offered);
      expect((await status(ref)).promo_available).toBe(offered);
      expect((await apply(ref, "SKY10")).ok).toBe(offered);
    }
  });

  it("does not offer it for another tenant's code, or while promo codes are off", async () => {
    const [mine, theirs] = [await makeWorld(), await makeWorld()];
    tenant = mine.tenant;
    await makeCode(theirs, "THEIRS");
    const { ref } = await makeOrder(mine);
    expect((await order(ref)).promo_available).toBe(false);
    const other = await apply(ref, "THEIRS");
    const unknown = await apply(ref, "NOSUCHCODE");
    // Word for word the same, so the reply never shows the code exists.
    expect(await other.json()).toEqual(await unknown.json());

    await makeCode(mine, "SKY10");
    expect((await order(ref)).promo_available).toBe(true);
    await enable(null);
    expect((await order(ref)).promo_available).toBe(false);
  });
});

describe("using the box", () => {
  it("applies, replaces, keeps the code when a replacement is refused, and removes", async () => {
    const w = await makeWorld();
    tenant = w.tenant;
    await makeCode(w, "SKY10");
    await makeCode(w, "SKY25", { discount_value: 25 });
    const { ref } = await makeOrder(w);

    expect((await apply(ref, " sky10 ")).status).toBe(200);
    expect(await order(ref)).toMatchObject({ promo_code: "SKY10", discount_amount: 4_000, total_amount: 36_000 });
    expect((await apply(ref, "SKY25")).status).toBe(200);
    expect(await status(ref)).toMatchObject({ promo_code: "SKY25", discount_amount: 10_000, total_amount: 30_000 });
    expect((await apply(ref, "WRONG")).status).toBe(422);
    expect(await order(ref)).toMatchObject({ promo_code: "SKY25", total_amount: 30_000 });

    await enable(null);
    expect((await remove(ref)).status).toBe(200);
    expect(await order(ref)).toMatchObject({ promo_code: null, discount_amount: 0, total_amount: 40_000 });
  });

  it("changes nothing once payment has started", async () => {
    const w = await makeWorld();
    tenant = w.tenant;
    await makeCode(w, "SKY10");
    const { id, ref } = await makeOrder(w);
    await apply(ref, "SKY10");
    await sql(`SELECT * FROM lock_order_price($1,$2,40000,4000,0,36000)`, [id, w.tenant]);

    for (const res of [await apply(ref, "SKY10"), await remove(ref)]) {
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("locked");
    }
    expect(await order(ref)).toMatchObject({ promo_code: "SKY10", price_locked: true, promo_available: false, total_amount: 36_000 });
  });

  it("does not find the order from another tenant's site", async () => {
    const [w, other] = [await makeWorld(), await makeWorld()];
    const { ref } = await makeOrder(w);
    tenant = other.tenant;
    expect((await apply(ref, "SKY10")).status).toBe(404);
    expect((await remove(ref)).status).toBe(404);
  });

  it("refuses the 11th try on one order, but still removes", async () => {
    const w = await makeWorld();
    tenant = w.tenant;
    await makeCode(w, "SKY10");
    const { ref } = await makeOrder(w);
    const tries: number[] = [];
    for (let i = 0; i < 10; i++) tries.push((await apply(ref, "WRONG")).status);
    expect(tries).toEqual(Array(10).fill(422));
    expect((await apply(ref, "SKY10")).status).toBe(429);
    expect((await remove(ref)).status).toBe(200);
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `npx vitest run --config vitest.db.config.ts src/__tests__/db/promo-code-box.db.test.ts`
Expected: 9 fail because `promo_available` is undefined. The other 3 need only the API from Task 2 and pass.

- [ ] **Step 3: Add the field to both APIs**

`src/app/api/public/enrollment/[ref]/route.ts`:

```diff
diff --git a/src/app/api/public/enrollment/[ref]/route.ts b/src/app/api/public/enrollment/[ref]/route.ts
index 97a7e5d4..68ff6ae8 100644
--- a/src/app/api/public/enrollment/[ref]/route.ts
+++ b/src/app/api/public/enrollment/[ref]/route.ts
@@ -17,6 +17,7 @@ import {
 import { summarisePartialPayment } from "@/server/payments/partialPayment";
 import { repairInterruptedFulfilment } from "@/server/payments/repairFulfilment";
 import { ORDER_PRICE_COLUMNS, orderAmounts, type OrderPriceRow } from "@/server/payments/orderAmounts";
+import { promoAvailable } from "@/server/promo/promoAvailable";
 
 // "Not found" and "the query failed" are different answers, and only the first
 // is an enumeration signal.
@@ -80,7 +81,7 @@ export async function GET(
   const { data: enrollment, error } = (await supabase
     .from("enrollments")
     .select(`
-      id, enrollment_ref, status, student_name_en, email,
+      id, enrollment_ref, status, student_name_en, email, enrolled_at,
       enrollment_items(class_id, quantity, fee_amount, classes(level, pack_size, intakes(id, name, slug))),
       class_id,
       classes(level, fee_amount, pack_size, intakes(id, name, slug)),
@@ -299,6 +300,17 @@ export async function GET(
       admissionCount(items),
     ) }, orderPayment);
 
+  const showPromoBox = await promoAvailable(supabase, {
+    tenantId,
+    status: enrollment.status,
+    enrolledAt: enrollment.enrolled_at,
+    paymentStarted: amounts.locked || (payments?.length ?? 0) > 0,
+    intakeIds: [
+      enrollment.classes?.intakes?.id,
+      ...(enrollment.enrollment_items ?? []).map((i) => i.classes?.intakes?.id),
+    ],
+  });
+
   return NextResponse.json({
     enrollment_ref: enrollment.enrollment_ref,
     status: enrollment.status,
@@ -311,6 +323,7 @@ export async function GET(
     discount_amount: amounts.discount,
     promo_code: amounts.promoCode,
     price_locked: amounts.locked,
+    promo_available: showPromoBox,
     platform_fee: amounts.platformFee,
     // The amount actually charged where one exists, so a later settings change
     // cannot alter what a completed order reports.
@@ -554,6 +567,7 @@ interface EnrollmentRow extends OrderPriceRow {
   status: string;
   student_name_en: string | null;
   email: string | null;
+  enrolled_at?: string | null;
   quantity: number | null;
   class_id: string | null;
   enrollment_items: { class_id: string; quantity: number; fee_amount: number; classes: { level: string; pack_size: number | null; intakes: { id: string; name: string; slug: string } | null } | null }[] | null;
```

`src/app/api/public/status/route.ts`:

```diff
diff --git a/src/app/api/public/status/route.ts b/src/app/api/public/status/route.ts
index 12cee036..4a8fae0c 100644
--- a/src/app/api/public/status/route.ts
+++ b/src/app/api/public/status/route.ts
@@ -10,6 +10,7 @@ import { enrollmentStatusLabels, statusNotFoundMessage } from "@/lib/enrollment/
 import { clientIpFrom, publicEnrollmentLookupLimiter } from "@/lib/rateLimit";
 import { computePlatformFee } from "@/server/payments/platformFee";
 import { orderAmounts, type OrderPriceRow } from "@/server/payments/orderAmounts";
+import { promoAvailable } from "@/server/promo/promoAvailable";
 
 // The answer is about one buyer's order, so no shared cache may keep a copy.
 const NO_STORE = { "Cache-Control": "no-store" };
@@ -67,7 +68,7 @@ const PAYMENT_STATUS_LABELS: Record<PaymentStatus, { en: string; mm: string }> =
 // ─── Joined row types ─────────────────────────────────────────────────────────
 
 interface EnrollmentWithClass extends Enrollment {
-  classes: Pick<Class, "id" | "level" | "fee_amount" | "image_url" | "pack_size"> & {
+  classes: Pick<Class, "id" | "intake_id" | "level" | "fee_amount" | "image_url" | "pack_size"> & {
     intakes: Pick<Intake, "name" | "year" | "slug"> | null;
   } | null;
 }
@@ -132,7 +133,7 @@ export async function GET(request: NextRequest) {
   // ── Fetch enrollment with class info ─────────────────────────────
   const { data: enrollment, error: enrollmentError } = await supabase
     .from("enrollments")
-    .select("*, classes(id, level, fee_amount, image_url, pack_size, intakes(name, year, slug)), promo_redemptions(code, discount_amount)")
+    .select("*, classes(id, intake_id, level, fee_amount, image_url, pack_size, intakes(name, year, slug)), promo_redemptions(code, discount_amount)")
     .eq("enrollment_ref", ref)
     .eq("tenant_id", tenantId)
     .single() as EnrollmentResult;
@@ -174,17 +175,19 @@ export async function GET(request: NextRequest) {
   // payment page's per_ticket fee preview counts this, as the routes do.
   let ticketCount = (enrollment.quantity ?? 1) * Math.max(1, enrollment.classes?.pack_size ?? 1);
   let cartIntakeInfo: Pick<Intake, "name" | "year" | "slug"> | null = null;
+  const intakeIds: (string | null | undefined)[] = [enrollment.classes?.intake_id];
 
   if (enrollment.class_id === null) {
     const { data: items } = await supabase
       .from("enrollment_items")
-      .select("quantity, fee_amount, classes(level, image_url, pack_size, intakes(name, year, slug))")
+      .select("quantity, fee_amount, classes(intake_id, level, image_url, pack_size, intakes(name, year, slug))")
       .eq("enrollment_id", enrollment.id) as {
-      data: { quantity: number; fee_amount: number; classes: { level: string; image_url: string | null; pack_size: number | null; intakes: Pick<Intake, "name" | "year" | "slug"> | null } | null }[] | null;
+      data: { quantity: number; fee_amount: number; classes: { intake_id: string; level: string; image_url: string | null; pack_size: number | null; intakes: Pick<Intake, "name" | "year" | "slug"> | null } | null }[] | null;
       error: unknown;
     };
 
     if (items && items.length > 0) {
+      intakeIds.push(...items.map((i) => i.classes?.intake_id));
       ticketCount = items.reduce((n, i) => n + i.quantity * Math.max(1, i.classes?.pack_size ?? 1), 0);
       cartItems = items.map((i) => ({
         class_level: i.classes?.level ?? "Unknown",
@@ -273,6 +276,14 @@ export async function GET(request: NextRequest) {
   const displayUnitFee =
     unitFeeAmount !== null && amounts.locked ? amounts.ticketSubtotal / (enrollment.quantity || 1) : unitFeeAmount;
 
+  const showPromoBox = await promoAvailable(supabase, {
+    tenantId,
+    status: enrollment.status,
+    enrolledAt: enrollment.enrolled_at,
+    paymentStarted: amounts.locked || payment !== null,
+    intakeIds,
+  });
+
   const enrollmentLabel = enrollmentStatusLabels(tenantInfo?.org_type)[enrollment.status];
 
   // Bots live in tenant_bots (moved in migration 071). Buyers link to the
@@ -301,6 +312,7 @@ export async function GET(request: NextRequest) {
     discount_amount:  amounts.discount,
     promo_code:       amounts.promoCode,
     price_locked:     amounts.locked,
+    promo_available:  showPromoBox,
     platform_fee:     amounts.platformFee,
     total_amount:     amounts.total,
     fee_formatted:    displayFee != null ? formatCurrency(displayFee, tenantInfo?.currency || "MMK") : null,
```

- [ ] **Step 4: Run the test again, with the existing tests of both routes**

```bash
npx vitest run --config vitest.db.config.ts src/__tests__/db/promo-code-box.db.test.ts
npx vitest run src/__tests__/api/public src/__tests__/payments src/__tests__/enrollment
```

Expected: 12 database tests pass, and everything else passes.

- [ ] **Step 5: Commit**

```bash
git add "src/app/api/public/enrollment/[ref]/route.ts" src/app/api/public/status/route.ts src/__tests__/db/promo-code-box.db.test.ts
git commit -m "feat(promo): tell the checkout pages when a code could work"
```

---

### Task 4: The box on both pages

**Files:**

- Create: `src/lib/promo/promoRequest.ts`
- Create: `src/components/payments/PromoCodeBox.tsx`
- Modify: `src/app/(public)/enroll/[slug]/checkout/page.tsx`
- Modify: `src/app/(public)/enroll/payment/[ref]/page.tsx`
- Test: `src/__tests__/promo/promoCodeBox.test.tsx`

Things to keep:

- **Checkout page:** never replace `summary` after the first load. The details form reloads from it, and the buyer would lose what they typed. The new price goes into `latest`.
- **Both pages:** the box stays mounted and decides for itself whether to draw anything. If the page removed it once payment started, the buyer would never see why a change was refused.
- **Payment page:** `refreshOrder` used to show whatever came back, even an error reply. It now keeps the order on screen when the read fails.
- **Total sent when paying:** it still comes from the order on screen. If a code change and a payment overlap, the server compares the totals and refuses.

- [ ] **Step 1: Write the failing test**

`src/__tests__/promo/promoCodeBox.test.tsx`:

```tsx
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
```

- [ ] **Step 2: Run it to see it fail**

Run: `npx vitest run src/__tests__/promo/promoCodeBox.test.tsx`
Expected: FAIL, `@/components/payments/PromoCodeBox` not found.

- [ ] **Step 3: Write the request and the box**

`src/lib/promo/promoRequest.ts`:

```ts
import { PROMO_REFUSALS, type PromoMessage } from "@/lib/promo/promoOutcome";

/**
 * Applies a code to an order, or removes the one it holds when `code` is null.
 * Null on success, otherwise what to tell the buyer. Never works out a price:
 * the page reads the new total from the server afterwards.
 */
export async function changePromoCode(orderRef: string, code: string | null): Promise<PromoMessage | null> {
  try {
    const res = await fetch(`/api/public/enrollment/${encodeURIComponent(orderRef)}/promo`, {
      method: code === null ? "DELETE" : "POST",
      ...(code === null
        ? {}
        : { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) }),
    });
    if (res.ok) return null;
    const body = (await res.json().catch(() => null)) as Partial<PromoMessage> | null;
    return body?.message
      ? { message: body.message, message_mm: body.message_mm ?? "" }
      : PROMO_REFUSALS.unavailable;
  } catch {
    return PROMO_REFUSALS.unavailable;
  }
}
```

`src/components/payments/PromoCodeBox.tsx`:

```tsx
"use client";

import { useState, type FormEvent } from "react";
import type { PromoMessage } from "@/lib/promo/promoOutcome";
import { changePromoCode } from "@/lib/promo/promoRequest";

const RELOAD_FAILED: PromoMessage = {
  message: "The total could not be updated. Please check your connection and reload this page.",
  message_mm: "စုစုပေါင်း ပမာဏကို ပြန်လည်တွက်ချက်၍ မရပါ။ အင်တာနက်ကို စစ်ဆေးပြီး စာမျက်နှာကို ပြန်ဖွင့်ပါ။",
};

/**
 * The buyer's promo code box. Keep it mounted for the whole life of the order:
 * it draws nothing when there is nothing to do, but it must still be there to
 * explain why a change was refused after payment started.
 */
export default function PromoCodeBox({
  orderRef,
  available,
  code,
  locked,
  disabled = false,
  onChanged,
  className = "mt-3 border-t border-gray-200 pt-3",
}: {
  orderRef: string;
  /** promo_available: a code could work on this order. */
  available: boolean | undefined;
  /** promo_code: the one the order holds. */
  code: string | null | undefined;
  /** price_locked: payment has started. The order summary still shows the code. */
  locked: boolean | undefined;
  /** The page is busy starting a payment. */
  disabled?: boolean;
  /** Reads the order again. Rejects if it can't. */
  onChanged: () => Promise<void>;
  className?: string;
}) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<PromoMessage | null>(null);

  // A held code can always be removed, even one that has since stopped working:
  // otherwise it could block the payment (price_changed).
  const canRemove = Boolean(code) && !locked;
  const canApply = Boolean(available) && !locked;
  if (!canRemove && !canApply && !problem) return null;

  async function change(next: string | null) {
    if (busy || disabled) return;
    setBusy(true);
    setProblem(null);
    const refused = await changePromoCode(orderRef, next);
    // Read the order again even when refused: the reason may be that it changed.
    let reloaded = true;
    try {
      await onChanged();
    } catch {
      reloaded = false;
    }
    if (!refused) setTyped("");
    setProblem(refused ?? (reloaded ? null : RELOAD_FAILED));
    setBusy(false);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (typed.trim()) void change(typed);
  }

  const off = busy || disabled;
  return (
    <div className={className}>
      {canRemove && (
        <div className="flex items-center justify-between gap-3 text-sm text-gray-700">
          <span className="min-w-0">
            <strong className="break-all">{code}</strong> applied
            <span className="font-myanmar block text-xs text-gray-500">အသုံးပြုထားသည်</span>
          </span>
          <button
            type="button"
            onClick={() => void change(null)}
            disabled={off}
            aria-label={`Remove promo code ${code}`}
            className="shrink-0 py-2 text-sm font-medium text-red-700 underline disabled:opacity-50"
          >
            Remove
          </button>
        </div>
      )}
      {canApply && (
        <form onSubmit={submit} className={canRemove ? "mt-2" : ""}>
          <label htmlFor="promo-code" className="mb-1 block text-xs font-semibold text-gray-600">
            Promo code / <span className="font-myanmar">ပရိုမိုကုဒ်</span>
          </label>
          <div className="flex gap-2">
            <input
              id="promo-code"
              type="text"
              value={typed}
              onChange={(e) => {
                setTyped(e.target.value);
                setProblem(null);
              }}
              maxLength={40}
              autoCapitalize="characters"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              disabled={off}
              aria-describedby={problem ? "promo-code-problem" : undefined}
              className="h-11 min-w-0 flex-1 rounded-lg border border-gray-300 bg-white px-3 text-base uppercase text-gray-900 outline-none focus:border-gray-900 disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={off || !typed.trim()}
              className="h-11 shrink-0 rounded-lg bg-gray-900 px-4 text-sm font-semibold text-white disabled:opacity-50"
            >
              {busy ? "Please wait..." : "Apply"}
            </button>
          </div>
        </form>
      )}
      {problem && (
        <p id="promo-code-problem" role="alert" className="mt-2 text-sm text-red-700">
          {problem.message}
          {problem.message_mm && <span className="font-myanmar mt-0.5 block text-xs">{problem.message_mm}</span>}
        </p>
      )}
    </div>
  );
}
```

- [ ] **Step 4: Put it on both pages**

`src/app/(public)/enroll/[slug]/checkout/page.tsx`:

```diff
diff --git a/src/app/(public)/enroll/[slug]/checkout/page.tsx b/src/app/(public)/enroll/[slug]/checkout/page.tsx
index f9d0018c..2ad2727a 100644
--- a/src/app/(public)/enroll/[slug]/checkout/page.tsx
+++ b/src/app/(public)/enroll/[slug]/checkout/page.tsx
@@ -18,8 +18,9 @@ import {
   resolveProtectedGate,
   type GateState,
 } from "@/lib/enrollment/protectedGate";
-import { changedAmounts, type ChangedAmounts } from "@/lib/payments/amountChanged";
+import { changedAmounts } from "@/lib/payments/amountChanged";
 import DiscountRow from "@/components/payments/DiscountRow";
+import PromoCodeBox from "@/components/payments/PromoCodeBox";
 
 // ─── Types ────────────────────────────────────────────────────────────────────
 
@@ -28,6 +29,8 @@ interface EnrollmentSummary {
   status: string;
   discount_amount: number;
   promo_code: string | null;
+  promo_available?: boolean;
+  price_locked?: boolean;
   platform_fee: number;
   total_amount: number;
   items: { class_id: string | null; level: string; quantity: number; fee_amount: number; pack_size?: number }[];
@@ -289,8 +292,9 @@ function CheckoutForm() {
   const ref = searchParams.get("ref") ?? "";
 
   const [summary, setSummary] = useState<EnrollmentSummary | null>(null);
-  // Kept apart from `summary`: replacing that would reload the form and clear it.
-  const [newAmounts, setNewAmounts] = useState<ChangedAmounts | null>(null);
+  // The order as last read, once its price has changed. Kept apart from
+  // `summary`: replacing that would reload the form and clear it.
+  const [latest, setLatest] = useState<EnrollmentSummary | null>(null);
   const [fields, setFields] = useState<FormField[]>([]);
   const [loadError, setLoadError] = useState<string | null>(null);
 
@@ -321,6 +325,12 @@ function CheckoutForm() {
       .catch((e: Error) => setLoadError(e.message));
   }, [ref]);
 
+  async function reloadPrice() {
+    const res = await fetch(`/api/public/enrollment/${ref}`);
+    if (!res.ok) throw new Error("Order could not be read.");
+    setLatest((await res.json()) as EnrollmentSummary);
+  }
+
   useEffect(() => {
     if (!summary) return;
 
@@ -486,13 +496,21 @@ function CheckoutForm() {
         headers: { "Content-Type": "application/json" },
         body: JSON.stringify({
           enrollmentRef: ref,
-          expected_total: newAmounts?.amount_due ?? summary?.total_amount,
+          expected_total: (latest ?? summary)?.total_amount,
         }),
       });
       if (!intentRes.ok) {
         const d = await intentRes.json();
         const changed = changedAmounts(d);
-        if (changed) setNewAmounts(changed);
+        if (changed) {
+          // The new total at once, then the rest of the order.
+          const { discount_amount, platform_fee, amount_due: total_amount } = changed;
+          setLatest((prev) => {
+            const before = prev ?? summary;
+            return before && { ...before, discount_amount, platform_fee, total_amount };
+          });
+          await reloadPrice().catch(() => {});
+        }
         throw new Error(d.message ?? "Payment setup failed. Please try again.");
       }
       const intentData = await intentRes.json();
@@ -560,36 +578,47 @@ function CheckoutForm() {
     );
   }
 
-  const amounts = newAmounts ?? summary;
+  const order = latest ?? summary;
 
   return (
     <TrustedOfficialShell orgName={summary.event_name} logoUrl={summary.logo_url} brandColor={summary.brand_color} step={1}>
       {/* Order summary card */}
       <div className="rounded-[10px] p-4 mb-5" style={{ background: "#fbf8ee", border: "1px solid rgba(212,175,90,.33)" }}>
-        {summary.items.map((item, i) => (
+        {order.items.map((item, i) => (
           <div key={i} className="flex justify-between text-[12.5px] font-bold" style={{ color: "#0f1f42" }}>
             <span>{item.quantity} × {item.level}</span>
             <span>{(item.fee_amount * item.quantity).toLocaleString()}</span>
           </div>
         ))}
         <DiscountRow
-          amount={amounts.discount_amount}
-          code={summary.promo_code}
+          amount={order.discount_amount}
+          code={order.promo_code}
           className="mt-1 flex justify-between text-[11.5px] text-gray-500"
         />
-        {amounts.platform_fee > 0 && (
+        {order.platform_fee > 0 && (
           <div className="mt-1 flex justify-between text-[11.5px] text-gray-500">
             <span>Online Platform Fee / <span className="font-myanmar">အွန်လိုင်း ဝန်ဆောင်ခ</span></span>
-            <span>{amounts.platform_fee.toLocaleString()}</span>
+            <span>{order.platform_fee.toLocaleString()}</span>
           </div>
         )}
-        {(newAmounts || amounts.discount_amount > 0 || amounts.platform_fee > 0) && (
+        {(latest || order.discount_amount > 0 || order.platform_fee > 0) && (
           <div className="mt-1 flex justify-between text-[12.5px] font-bold" style={{ color: "#0f1f42" }}>
             <span>Total</span>
-            <span>{amounts.total_amount.toLocaleString()}</span>
+            <span>{order.total_amount.toLocaleString()}</span>
           </div>
         )}
         <p className="text-[10px] mt-1" style={{ color: "#9a9484" }}>{summary.event_name}</p>
+        <PromoCodeBox
+          orderRef={ref}
+          available={order.promo_available}
+          code={order.promo_code}
+          locked={order.price_locked || order.status !== "pending_payment"}
+          disabled={submitting}
+          onChanged={() => {
+            setFormError(null); // it may have asked for the code again
+            return reloadPrice();
+          }}
+        />
       </div>
 
       {/* Attendee details form */}
```

`src/app/(public)/enroll/payment/[ref]/page.tsx`:

```diff
diff --git a/src/app/(public)/enroll/payment/[ref]/page.tsx b/src/app/(public)/enroll/payment/[ref]/page.tsx
index df1c8aac..4172b652 100644
--- a/src/app/(public)/enroll/payment/[ref]/page.tsx
+++ b/src/app/(public)/enroll/payment/[ref]/page.tsx
@@ -26,6 +26,7 @@ import { normaliseMmqrProvider, type MmqrProvider } from "@/lib/mmqrProvider";
 import { jsPDF } from "jspdf";
 import { changedAmounts } from "@/lib/payments/amountChanged";
 import DiscountRow from "@/components/payments/DiscountRow";
+import PromoCodeBox from "@/components/payments/PromoCodeBox";
 // ─── Types ────────────────────────────────────────────────────────────────────
 
 interface CartItem {
@@ -67,6 +68,8 @@ interface EnrollmentInfo {
   // Worked out by the server, from the saved price once payment has started.
   discount_amount: number;
   promo_code: string | null;
+  promo_available?: boolean;
+  price_locked?: boolean;
   platform_fee: number;
   total_amount: number;
   class_image_url?: string | null;
@@ -1361,6 +1364,7 @@ export default function PaymentInstructionsPage() {
 
       const dataUrl = await QRCode.toDataURL(data.qrCode as string, { width: 360, margin: 2 });
       setHitpayQrImage(dataUrl);
+      refreshOrder(); // payment has started, so the promo code is now fixed
       setHitpayPolling(true);
     } catch (err) {
       setHitpayError(err instanceof Error ? err.message : "Something went wrong.");
@@ -1485,14 +1489,15 @@ export default function PaymentInstructionsPage() {
     };
   }, [ticketFetch]);
 
-  const refreshOrder = useCallback(() => {
-    fetch(`/api/public/status?ref=${encodeURIComponent(params.ref)}`)
-      .then((res) => res.json())
-      .then((data: EnrollmentInfo) => {
-        setEnrollment(data);
-      })
-      .catch(() => {});
+  const reloadOrder = useCallback(async () => {
+    const res = await fetch(`/api/public/status?ref=${encodeURIComponent(params.ref)}`);
+    // An error body is not an order. Keep showing the one we have.
+    if (!res.ok) throw new Error("Order could not be read.");
+    setEnrollment((await res.json()) as EnrollmentInfo);
   }, [params.ref]);
+  const refreshOrder = useCallback(() => {
+    reloadOrder().catch(() => {});
+  }, [reloadOrder]);
 
   // ── Smart poll: 5s for 2min → 15s until 10min → stop ──────
   const pagePollRef = useRef<ReturnType<typeof setInterval> | null>(null);
@@ -1900,6 +1905,19 @@ export default function PaymentInstructionsPage() {
                 <span>{formatCurrencySimple(grandTotal, currency)}</span>
               </div>
             </div>
+            <PromoCodeBox
+              orderRef={enrollment.enrollment_ref}
+              available={enrollment.promo_available}
+              code={enrollment.promo_code}
+              locked={enrollment.price_locked || enrollment.status !== "pending_payment"}
+              disabled={timerExpired || stripeLoading || hitpayLoading}
+              onChanged={() => {
+                // These may have asked for the code again.
+                setStripeError(null);
+                setHitpayError(null);
+                return reloadOrder();
+              }}
+            />
           </div>
 
           {/* ── Pay via Stripe ─────────────────────────────────────── */}
@@ -2276,7 +2294,10 @@ export default function PaymentInstructionsPage() {
             setShowQRModal(false);
             refreshOrder();
           }}
-          onClose={() => setShowQRModal(false)}
+          onClose={() => {
+            setShowQRModal(false);
+            refreshOrder(); // payment has started, so the promo code is now fixed
+          }}
         />
       )}
 
```

- [ ] **Step 5: Run the tests again**

Run: `npx vitest run src/__tests__/promo src/__tests__/payments`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/lib/promo/promoRequest.ts src/components/payments/PromoCodeBox.tsx "src/app/(public)/enroll" src/__tests__/promo/promoCodeBox.test.tsx
git commit -m "feat(promo): promo code box on both checkout pages"
```

---

### Task 5: Check everything and open the PR

- [ ] **Step 1: Run every check. Judge each by its exit code.**

```bash
npm test
npm run test:db
npx tsc --noEmit
npx eslint --no-eslintrc -c .eslintrc.json --resolve-plugins-relative-to . src --ext .ts,.tsx
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321 NEXT_PUBLIC_SUPABASE_ANON_KEY=placeholder npm run build
```

- [ ] **Step 2: Check it in a browser on the local stack**

Turn promo codes on in the **local** database only, with made-up orders. At phone and desktop width, on both pages: apply, a refused code, replace, remove, a price change after applying, and an organiser with no codes. Remove the made-up data and turn the switch off again.

- [ ] **Step 3: Open the PR into `dev`**

```bash
git push -u origin feat/promo-codes-buyer
gh pr create --base dev --title "feat(promo): promo code box at checkout (3 of 4)"
```

The PR must say what was not tested, and that the Burmese needs review. The owner reviews and merges it.

## After the merge

1. **No database step on dev.** Both migrations are already there.
2. **The box stays hidden on dev** until someone turns promo codes on there. Dev and staging share one database, so turning it on affects both. It also starts fixing the price of ordinary orders when payment starts, so ask the owner first.
3. **Before production:** apply both promo migrations before the code, have the Burmese reviewed, and ship all four PRs. Then turn promo codes on by following section 10 of the design.
