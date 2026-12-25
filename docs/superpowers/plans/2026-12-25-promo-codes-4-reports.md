# Promo Codes PR 4: Sales Analytics and GA4 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sales Analytics and the item prices sent to GA4 show what buyers really paid after a promo discount.

**Architecture:** The two Sales Analytics database functions take each ticket line's saved discount off before adding up. The GA4 sender reads the same saved discount and price, and one small function turns them into items. Nothing works a discount out again.

**Tech Stack:** Next.js 14 App Router, TypeScript, Supabase Postgres, Vitest.

**Spec:** [Promo codes: design](../specs/2026-12-24-promo-codes-design.md), approved 2026-12-24. This plan covers section 8.

---

## Scope

This is the last of four PRs. It needs PRs 1 to 3 (#538, #540, #542), all merged into `dev`.

**What people see after this PR:** nothing new until promo codes are turned on. Then "Confirmed revenue" is after discounts, with a line below it such as "After 7,000 MMK in promo discounts".

**Not in this PR:** turning promo codes on. That is a separate step with the owner's approval (section 10 of the design).

**No change needed:** dashboard revenue, `/api/admin/analytics`, `sales_payment_wallets`, and the purchase value sent to Meta, TikTok and GA4. They add up payments, so they are already after discounts.

## Decisions made while planning

The owner can change any of them when reviewing this plan.

| # | Decision | Why |
|---|---|---|
| D1 | A second small change in the same migration: the read rules on the two promo tables are checked once per query, not once per row. They let in exactly the same people. | With 15,000 discounted orders the report took 9.6 seconds. The database stops a signed-in user's query at 8 seconds, so the page would have failed. With this change it takes 1.5 seconds, the same as with no discounts. |
| D2 | A rejected order that held a code but never started payment uses the price its code was applied to. | No price is saved for such an order. If the ticket price later fell below the discount, today's price would give a negative value. |
| D3 | "Discounts" counts confirmed orders only, like revenue. | Revenue plus discounts is then the full ticket price of what was sold. |
| D4 | The discount line appears only when there is a discount. | Tenants that don't use codes see the page as it is today. |
| D5 | If the saved price or discount can't be read, the GA4 event waits and is tried again. | This is what already happens when the tickets can't be read. A wrong price can't be corrected in GA4 afterwards. |
| D6 | If an order holds two lines of one ticket type, the discount comes off once. GA4 and the list of rejected orders join such lines. | Checkout merges them today, but the database allows two, and the discount is saved once per type. Found by Codex in review. |

## How this plan was checked

The code below was built and run on `dev` at `26b8074f` on 2026-12-25.

| Check | Result |
|---|---|
| Full test suite | 276 files, 5,019 tests, all pass |
| Database tests on the local Supabase stack | 26 files, 531 tests, all pass. 13 are new; the reports run as signed-in staff, and GA4 through the real sender with only Google's address faked. |
| The new tests against the old code | They fail for the expected reason |
| Migration, rollback, migration again | No errors. The rollback restores both functions and the read rules exactly. |
| 20,000 made-up orders with no codes, old report against new | Identical, apart from the new `discounts` figure. About 1.5 seconds each. The list of rejected orders is identical too. |
| The same orders, 15,000 with a code | Report 1.7 seconds, list of rejected orders 2.7 seconds |
| Type-check, lint, `next build` | Exit 0 |

**Not proven yet:**

- How the page looks. Task 4 covers it.
- A real order with a code reaching GA4.
- The dev and production databases.

## Before you start

- [ ] **Work in a new worktree from `origin/dev`:**

```bash
git fetch origin
git log origin/dev --oneline | grep 542
git worktree add .claude/worktrees/promo-codes-4 -b feat/promo-codes-reports origin/dev
cd .claude/worktrees/promo-codes-4
git config user.email   # must be the personal address
npm ci
```

- `npm ci` changes `public/mockServiceWorker.js`. Never commit that change.
- Copy `.env.test.local` from the main checkout for the database tests. It must point at the local stack, never at dev or production.
- The local stack needs both earlier promo migrations (`20261225120000` and `20261226120000`).
- Before each commit, run `git status` and `git diff --staged`.
- **Applying a `diff` block:** save it outside the repo and run `git apply --ignore-whitespace <file>`. If it doesn't apply, make the same edit by hand.

## File structure

| File | Responsibility |
|---|---|
| `src/lib/conversions/ga4Items.ts` | Turn ticket lines and discounts into GA4 items |
| `src/server/conversions/sendPendingConversions.ts` | Read the saved price and discount |
| `supabase/migrations/20261227120000_sales_analytics_net.sql` | Both reports after discounts, and faster read rules |
| `supabase/rollbacks/20261227120000_sales_analytics_net.down.sql` | Undo it |
| `src/lib/analytics/sales.ts`, `src/app/admin/analytics/page.tsx` | Show the discount total |

---

### Task 1: GA4 item prices

**Files:**

- Create: `src/lib/conversions/ga4Items.ts`
- Modify: `src/server/conversions/sendPendingConversions.ts`
- Test: `src/__tests__/conversions/ga4Items.test.ts`, `src/__tests__/conversions/sendPendingConversions.test.ts`

GA4 gets no rounded prices. If a line can't be divided evenly by its quantity, it goes as one item named, for example, "GA × 3".

- [ ] **Step 1: Write the failing tests**

`src/__tests__/conversions/ga4Items.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { ga4Items } from "@/lib/conversions/ga4Items";

const vip = { id: "vip", name: "VIP", quantity: 2, total: 60_000 };
const ga = { id: "ga", name: "GA", quantity: 3, total: 60_000 };
const sum = (items: { price: number; quantity: number }[]) => items.reduce((n, i) => n + i.price * i.quantity, 0);

describe("ga4Items", () => {
  it("keeps the ticket price when there is no discount", () => {
    expect(ga4Items([vip, ga], new Map())).toEqual([
      { id: "vip", name: "VIP", price: 30_000, quantity: 2 },
      { id: "ga", name: "GA", price: 20_000, quantity: 3 },
    ]);
  });

  it("takes each line's own discount off its unit price", () => {
    expect(ga4Items([vip, ga], new Map([["vip", 6_000]]))).toEqual([
      { id: "vip", name: "VIP", price: 27_000, quantity: 2 },
      { id: "ga", name: "GA", price: 20_000, quantity: 3 },
    ]);
  });

  it("joins two lines of one ticket type, and takes the discount off once", () => {
    expect(ga4Items([ga, { ...ga, quantity: 1, total: 20_000 }], new Map([["ga", 8_000]]))).toEqual([
      { id: "ga", name: "GA", price: 18_000, quantity: 4 },
    ]);
  });

  it("sends a line that can't be divided evenly as one item, still exact", () => {
    const items = ga4Items([vip, ga], new Map([["ga", 5_000]]));
    expect(items[1]).toEqual({ id: "ga", name: "GA × 3", price: 55_000, quantity: 1 });
    expect(sum(items)).toBe(115_000);
  });
});
```

`src/__tests__/conversions/sendPendingConversions.test.ts`:

```diff
diff --git a/src/__tests__/conversions/sendPendingConversions.test.ts b/src/__tests__/conversions/sendPendingConversions.test.ts
index bdab9ee1..9c6f694c 100644
--- a/src/__tests__/conversions/sendPendingConversions.test.ts
+++ b/src/__tests__/conversions/sendPendingConversions.test.ts
@@ -282,6 +282,40 @@ describe("GA4 purchase", () => {
     ]);
   });
 
+  it("takes a promo discount off the tickets, so they add up to the value", async () => {
+    db.conversion_events = [queueRow("ga4", { value: 144000, currency: "MMK" })];
+    db.enrollments[0].promo_redemptions = {
+      ticket_subtotal: 160000,
+      promo_redemption_lines: [{ class_id: "class-1", discount_amount: 16000 }],
+    };
+    await sendPendingConversions(ENROLLMENT);
+
+    expect(ga4Body().events[0].params).toMatchObject({
+      value: 144000,
+      items: [{ item_id: "class-1", item_name: "All Day", price: 72000, quantity: 2 }],
+    });
+  });
+
+  it("uses a single-ticket order's saved price after the ticket price changes", async () => {
+    db.enrollment_items = [];
+    Object.assign(db.enrollments[0], { class_id: "class-9", quantity: 3, locked_ticket_subtotal: 135000 });
+    db.classes = [{ id: "class-9", level: "Day 1", fee_amount: 60000, intakes: null }];
+    await sendPendingConversions(ENROLLMENT);
+
+    expect(ga4Body().events[0].params.items).toEqual([
+      { item_id: "class-9", item_name: "Day 1", price: 45000, quantity: 3 },
+    ]);
+  });
+
+  it("leaves the row pending, unclaimed, when the discount can't be read", async () => {
+    let reads = 0;
+    fail = (table) => (table === "enrollments" && ++reads === 2 ? { code: "XX000", message: "down" } : undefined);
+    await sendPendingConversions(ENROLLMENT);
+
+    expect(ga4Call()).toBeUndefined();
+    expect(ga4Row()).toMatchObject({ status: "pending", attempts: 0 });
+  });
+
   it("still sends when the buyer has no ad data, using the fallback ID", async () => {
     db.enrollment_ad_context = [];
     await sendPendingConversions(ENROLLMENT);
```

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run src/__tests__/conversions`
Expected: FAIL. `ga4Items.test.ts` can't find `@/lib/conversions/ga4Items`, and the 3 new sender tests fail.

- [ ] **Step 3: Write the code**

`src/lib/conversions/ga4Items.ts`:

```ts
/** One ticket type in an order. `total` is the whole line, before any discount. */
export interface Ga4Line {
  id: string;
  name: string;
  quantity: number;
  total: number;
}

export type Ga4Item = { id: string; name: string; price: number; quantity: number };

/**
 * The items GA4 is sent, after each ticket type's promo discount. They always add
 * up to what the tickets cost. The discount is saved once per type, so lines of
 * one type are joined first. A line that can't be divided evenly by its quantity
 * goes as one item, with the quantity in its name, so no unit price is rounded.
 */
export function ga4Items(lines: Ga4Line[], discounts: Map<string, number>): Ga4Item[] {
  const byType = new Map<string, Ga4Line>();
  for (const line of lines) {
    const seen = byType.get(line.id);
    byType.set(line.id, seen
      ? { ...seen, quantity: seen.quantity + line.quantity, total: seen.total + line.total }
      : line);
  }
  return Array.from(byType.values()).map(({ id, name, quantity, total }) => {
    const net = total - (discounts.get(id) ?? 0);
    return net % quantity === 0
      ? { id, name, price: net / quantity, quantity }
      : { id, name: `${name} × ${quantity}`, price: net, quantity: 1 };
  });
}
```

`src/server/conversions/sendPendingConversions.ts`:

```diff
diff --git a/src/server/conversions/sendPendingConversions.ts b/src/server/conversions/sendPendingConversions.ts
index aeb849bc..5487c83c 100644
--- a/src/server/conversions/sendPendingConversions.ts
+++ b/src/server/conversions/sendPendingConversions.ts
@@ -12,6 +12,7 @@ import {
   type PlatformRequest,
   type SendOutcome,
 } from "@/lib/conversions/payloads";
+import { ga4Items, type Ga4Item } from "@/lib/conversions/ga4Items";
 import { resolveSendMode } from "@/server/conversions/config";
 
 // See docs/superpowers/specs/2026-11-02-purchase-conversion-design.md, section 5.
@@ -87,34 +88,57 @@ async function post(request: PlatformRequest, platform: ConversionPlatform): Pro
 }
 
 type Ga4Order = {
-  items: { id: string; name: string; price: number; quantity: number }[];
+  items: Ga4Item[];
   festivalName: string | null;
   eventSlug: string | null;
 };
 type ClassInfo = { level: string; intakes: { name: string | null; slug: string | null } | null } | null;
+type HeldDiscount = {
+  ticket_subtotal: number;
+  promo_redemption_lines: { class_id: string; discount_amount: number }[];
+};
 
 /**
- * The tickets, as the same IDs, names and prices the event page reports in
- * view_item and begin_checkout. A cart order has item rows; a single-ticket order
- * may only have class_id. Null when a read failed, so the row stays pending.
+ * The tickets, with the IDs and names the event page reports in view_item and
+ * begin_checkout, at the price paid after any promo discount. A cart order has
+ * item rows, which keep their price. A single-ticket order may only have class_id,
+ * so it uses the order's saved price: the ticket's price can change before a
+ * retry. Null when a read failed, so the row stays pending.
  */
 async function readGa4Order(
   supabase: ReturnType<typeof createAdminClient>,
   enrollmentId: string,
   enrollment: { class_id?: string | null; quantity?: number | null } | null,
 ): Promise<Ga4Order | null> {
-  const { data: rows, error } = (await supabase
-    .from("enrollment_items")
-    .select("class_id, quantity, fee_amount, classes(level, intakes(name, slug))")
-    .eq("enrollment_id", enrollmentId)) as unknown as {
-    data: { class_id: string; quantity: number; fee_amount: number; classes: ClassInfo }[] | null;
-    error: DbError;
-  };
-  if (error) return null;
+  const [{ data: rows, error }, { data: order, error: orderError }] = (await Promise.all([
+    supabase
+      .from("enrollment_items")
+      .select("class_id, quantity, fee_amount, classes(level, intakes(name, slug))")
+      .eq("enrollment_id", enrollmentId),
+    supabase
+      .from("enrollments")
+      .select(
+        "locked_ticket_subtotal, promo_redemptions(ticket_subtotal, promo_redemption_lines(class_id, discount_amount))",
+      )
+      .eq("id", enrollmentId)
+      .maybeSingle(),
+  ])) as unknown as [
+    {
+      data: { class_id: string; quantity: number; fee_amount: number; classes: ClassInfo }[] | null;
+      error: DbError;
+    },
+    {
+      // PostgREST may embed one row or a list.
+      data: { locked_ticket_subtotal: number | null; promo_redemptions: HeldDiscount | HeldDiscount[] | null } | null;
+      error: DbError;
+    },
+  ];
+  if (error || orderError) return null;
+  const held = [order?.promo_redemptions ?? []].flat()[0] ?? null;
 
   let lines = (rows ?? []).map((r) => ({
     id: r.class_id,
-    price: r.fee_amount,
+    total: r.fee_amount * r.quantity,
     quantity: r.quantity,
     info: r.classes,
   }));
@@ -129,12 +153,17 @@ async function readGa4Order(
     };
     if (clsError) return null;
     if (cls) {
-      lines = [{ id: cls.id, price: cls.fee_amount, quantity: enrollment.quantity ?? 1, info: cls }];
+      const quantity = enrollment.quantity ?? 1;
+      const total = order?.locked_ticket_subtotal ?? held?.ticket_subtotal ?? cls.fee_amount * quantity;
+      lines = [{ id: cls.id, total, quantity, info: cls }];
     }
   }
 
   return {
-    items: lines.map((l) => ({ id: l.id, name: l.info?.level ?? l.id, price: l.price, quantity: l.quantity })),
+    items: ga4Items(
+      lines.map((l) => ({ id: l.id, name: l.info?.level ?? l.id, quantity: l.quantity, total: l.total })),
+      new Map((held?.promo_redemption_lines ?? []).map((d) => [d.class_id, d.discount_amount])),
+    ),
     festivalName: lines[0]?.info?.intakes?.name ?? null,
     eventSlug: lines[0]?.info?.intakes?.slug ?? null,
   };
```

- [ ] **Step 4: Run the tests again**

Run: `npx vitest run src/__tests__/conversions`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/conversions/ga4Items.ts src/server/conversions/sendPendingConversions.ts src/__tests__/conversions
git commit -m "feat(promo): send GA4 the ticket prices after a discount"
```

---

### Task 2: Reports after discounts

**Files:**

- Create: `supabase/migrations/20261227120000_sales_analytics_net.sql`
- Create: `supabase/rollbacks/20261227120000_sales_analytics_net.down.sql`
- Test: `src/__tests__/db/promo-reports.db.test.ts`

- [ ] **Step 1: Write the failing test**

`src/__tests__/db/promo-reports.db.test.ts`:

```ts
import { randomUUID } from "crypto";
import { createClient } from "@supabase/supabase-js";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// ─── Sales Analytics and GA4 after promo discounts, against the REAL database ─
//
// The reports run as a signed-in staff member, so row-level security on the
// promo tables applies. If it hid a discount, revenue would be overstated and
// nothing would fail. Design: docs/superpowers/specs/2026-12-24-promo-codes-design.md

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () =>
    createClient(process.env.SUPABASE_TEST_URL!, process.env.SUPABASE_TEST_SERVICE_KEY!, { auth: { persistSession: false } }),
}));

import { sendPendingConversions } from "@/server/conversions/sendPendingConversions";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await pool.query(text, params)).rows as T[];
const one = async (text: string, params: unknown[]) => (await sql<{ id: string }>(`${text} RETURNING id`, params))[0].id;

type World = { tenant: string; intake: string; vip: string; ga: string; other: string; otherIntake: string };
type Line = [classId: string, fee: number, qty: number];
let tenants: string[] = [];
let users: string[] = [];
let enabledBefore: Date | null = null;

/** Event A sells VIP (30,000) and GA (20,000). Event B sells B (10,000). */
async function makeWorld(): Promise<World> {
  const tenant = await one(`INSERT INTO tenants (name, subdomain, org_type) VALUES ($1, $1, 'event')`, [`rep${randomUUID().slice(0, 8)}`]);
  tenants.push(tenant);
  const intake = (name: string) => one(`INSERT INTO intakes (tenant_id, name, year) VALUES ($1, $2, 2027)`, [tenant, name]);
  const cls = (intakeId: string, level: string, fee: number) =>
    one(
      `INSERT INTO classes (tenant_id, intake_id, level, fee_amount, seat_total, seat_remaining, status)
       VALUES ($1, $2, $3, $4, 50, 50, 'open')`, [tenant, intakeId, level, fee]);
  const [a, b] = [await intake("A"), await intake("B")];
  return {
    tenant, intake: a, otherIntake: b,
    vip: await cls(a, "VIP", 30_000), ga: await cls(a, "GA", 20_000), other: await cls(b, "B", 10_000),
  };
}

async function makeCart(w: World, lines: Line[]) {
  const id = await one(
    `INSERT INTO enrollments (enrollment_ref, tenant_id, student_name_en, phone, quantity, status)
     VALUES ('', $1, 'Report Test', $2, 1, 'pending_payment')`, [w.tenant, randomUUID()]);
  for (const [classId, fee, qty] of lines) {
    await sql(`INSERT INTO enrollment_items (enrollment_id, class_id, tenant_id, quantity, fee_amount) VALUES ($1,$2,$3,$4,$5)`,
      [id, classId, w.tenant, qty, fee]);
  }
  return id;
}

const makeSingle = (w: World, classId: string, qty: number) =>
  one(
    `INSERT INTO enrollments (enrollment_ref, tenant_id, student_name_en, phone, class_id, quantity, status)
     VALUES ('', $1, 'Report Test', $2, $3, $4, 'pending_payment')`, [w.tenant, randomUUID(), classId, qty]);

const makeCode = (w: World, code: string, type: "percent" | "fixed", value: number, intake: string | null = null) =>
  sql(`INSERT INTO promo_codes (tenant_id, code, discount_type, discount_value, intake_id) VALUES ($1,$2,$3,$4,$5)`,
    [w.tenant, code, type, value, intake]);
const apply = async (w: World, order: string, code: string) => {
  const [r] = await sql<{ outcome: string }>(`SELECT * FROM apply_promo_code($1,$2,$3)`, [order, w.tenant, code]);
  expect(r.outcome).toBe("applied");
};
const lock = async (w: World, order: string, subtotal: number, discount: number) => {
  const [r] = await sql<{ outcome: string }>(`SELECT * FROM lock_order_price($1,$2,$3,$4,0)`, [order, w.tenant, subtotal, discount]);
  expect(r.outcome).toBe("locked");
};
const setStatus = (order: string, status: string) =>
  sql(`UPDATE enrollments SET status = $2::enrollment_status WHERE id = $1`, [order, status]);
const setPrice = (classId: string, fee: number) => sql(`UPDATE classes SET fee_amount = $2 WHERE id = $1`, [classId, fee]);

/** Runs a report as a signed-in user of the tenant. */
async function as<T>(w: World, role: string, text: string, params: unknown[]): Promise<T[]> {
  const user = randomUUID();
  await sql(`INSERT INTO auth.users (id, email) VALUES ($1, $2)`, [user, `${user}@example.test`]);
  await sql(`INSERT INTO users (id, tenant_id, email, role) VALUES ($1, $2, $3, $4::user_role)`, [user, w.tenant, `${user}@example.test`, role]);
  users.push(user);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SELECT set_config('request.jwt.claims', $1, true)`, [
      JSON.stringify({ sub: user, role: "authenticated", amr: [{ method: "password", timestamp: 1 }] })]);
    await client.query("SET LOCAL ROLE authenticated");
    return (await client.query(text, params)).rows as T[];
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    client.release();
  }
}

type Report = {
  kpis: { revenue: number; discounts: number; tickets: number; rejected_value: number };
  daily: { types: { type: string; tickets: number; revenue: number }[] }[];
  mix: { type: string; tickets: number; revenue: number }[];
  price_tiers: { type: string; unit_price: number; tickets: number }[];
};
const report = async (w: World, opts: { role?: string; intake?: string; cls?: string } = {}) =>
  (await as<{ r: Report }>(w, opts.role ?? "staff", `SELECT sales_analytics($1, NULL, NULL, $2) AS r`,
    [opts.intake ?? w.intake, opts.cls ?? null]))[0].r;

beforeAll(async () => {
  enabledBefore = (await sql<{ enabled_at: Date | null }>(`SELECT enabled_at FROM promo_settings`))[0].enabled_at;
});
beforeEach(async () => {
  await sql(`UPDATE promo_settings SET enabled_at = now() - interval '1 hour'`);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await sql(`DELETE FROM payments WHERE tenant_id = ANY($1)`, [tenants]);
  await sql(`DELETE FROM enrollments WHERE tenant_id = ANY($1)`, [tenants]);
  await sql(`DELETE FROM users WHERE id = ANY($1)`, [users]);
  await sql(`DELETE FROM tenants WHERE id = ANY($1)`, [tenants]);
  await sql(`DELETE FROM auth.users WHERE id = ANY($1)`, [users]);
  tenants = [];
  users = [];
});
afterAll(async () => {
  await sql(`UPDATE promo_settings SET enabled_at = $1::timestamptz`, [enabledBefore?.toISOString() ?? null]);
  await pool.end();
});

describe("sales_analytics", () => {
  it.each(["owner", "staff", "superadmin"])("gives %s revenue after discounts, split by ticket type", async (role) => {
    const w = await makeWorld();
    await makeCode(w, "SKY10", "percent", 10);
    const cart = await makeCart(w, [[w.vip, 30_000, 1], [w.ga, 20_000, 2]]);
    await apply(w, cart, "SKY10");
    await setStatus(cart, "confirmed");
    await setStatus(await makeCart(w, [[w.ga, 20_000, 1]]), "confirmed"); // no code

    const r = await report(w, { role });
    expect(r.kpis).toMatchObject({ revenue: 83_000, discounts: 7_000, tickets: 4 });
    expect(r.mix).toEqual([
      { type: "GA", tickets: 3, revenue: 56_000 },
      { type: "VIP", tickets: 1, revenue: 27_000 },
    ]);
    expect(r.daily.flatMap((d) => d.types).reduce((n, t) => n + t.revenue, 0)).toBe(83_000);
    // Still two prices: a discount is not a price tier.
    expect(r.price_tiers).toMatchObject([
      { type: "GA", unit_price: 20_000, tickets: 3 },
      { type: "VIP", unit_price: 30_000, tickets: 1 },
    ]);
  });

  it("counts only the discount of the chosen ticket type", async () => {
    const w = await makeWorld();
    await makeCode(w, "SKY10", "percent", 10);
    const cart = await makeCart(w, [[w.vip, 30_000, 1], [w.ga, 20_000, 1]]);
    await apply(w, cart, "SKY10");
    await setStatus(cart, "confirmed");
    expect((await report(w, { cls: w.vip })).kpis).toMatchObject({ revenue: 27_000, discounts: 3_000 });
  });

  it("keeps a one-event code out of the other event's figures", async () => {
    const w = await makeWorld();
    await makeCode(w, "ONLYA", "fixed", 5_000, w.intake);
    const cart = await makeCart(w, [[w.ga, 20_000, 1], [w.other, 10_000, 1]]);
    await apply(w, cart, "ONLYA");
    await setStatus(cart, "confirmed");
    expect((await report(w)).kpis).toMatchObject({ revenue: 15_000, discounts: 5_000 });
    expect((await report(w, { intake: w.otherIntake })).kpis).toMatchObject({ revenue: 10_000, discounts: 0 });
  });

  it("keeps a single-type order's saved price after the ticket price changes", async () => {
    const w = await makeWorld();
    await makeCode(w, "FLAT", "fixed", 5_000);
    const [held, plain, old] = [await makeSingle(w, w.ga, 2), await makeSingle(w, w.ga, 1), await makeSingle(w, w.ga, 1)];
    await apply(w, held, "FLAT");
    await lock(w, held, 40_000, 5_000);
    await lock(w, plain, 20_000, 0);
    for (const id of [held, plain, old]) await setStatus(id, "confirmed");
    await setPrice(w.ga, 99_000);

    const r = await report(w);
    // 35,000 and 20,000 are saved. The third has no saved price, so it still
    // follows today's price, as it did before promo codes.
    expect(r.kpis).toMatchObject({ revenue: 154_000, discounts: 5_000 });
    expect(r.price_tiers).toMatchObject([{ unit_price: 20_000, tickets: 3 }, { unit_price: 99_000, tickets: 1 }]);
  });

  it("shows rejected orders after discounts, without counting them as discounts given", async () => {
    const w = await makeWorld();
    await makeCode(w, "FLAT", "fixed", 5_000);
    const order = await makeSingle(w, w.ga, 1); // never started paying, so nothing is saved
    await apply(w, order, "FLAT");
    await setStatus(order, "rejected");
    await setPrice(w.ga, 1_000); // now below the discount
    expect((await report(w)).kpis).toMatchObject({ revenue: 0, discounts: 0, rejected_value: 15_000 });

    const rows = await as<{ fee: string; qty: number }>(w, "staff", `SELECT * FROM sales_not_converted($1)`, [w.intake]);
    expect(rows.map((r) => Number(r.fee))).toEqual([15_000]);
  });
});

// Checkout merges repeated ticket types into one line, but the database allows
// two, and the discount is saved once per type.
describe("an order with two lines of one ticket type", () => {
  const twice = (w: World): Line[] => [[w.ga, 20_000, 1], [w.ga, 20_000, 1]];

  it("takes the discount off once", async () => {
    const w = await makeWorld();
    await makeCode(w, "FLAT", "fixed", 4_000);
    const order = await makeCart(w, twice(w));
    await apply(w, order, "FLAT");
    await setStatus(order, "confirmed");
    const r = await report(w);
    expect(r.kpis).toMatchObject({ revenue: 36_000, discounts: 4_000, tickets: 2 });
    expect(r.mix).toEqual([{ type: "GA", tickets: 2, revenue: 36_000 }]);
    expect(r.price_tiers).toMatchObject([{ unit_price: 20_000, tickets: 2 }]);
  });

  it("lists it once when rejected, even if the discount is more than one line", async () => {
    const w = await makeWorld();
    await makeCode(w, "BIG", "fixed", 30_000);
    const order = await makeCart(w, twice(w));
    await apply(w, order, "BIG");
    await setStatus(order, "rejected");
    expect((await report(w)).kpis).toMatchObject({ rejected_value: 10_000 });
    const rows = await as<{ fee: string; qty: number }>(w, "staff", `SELECT * FROM sales_not_converted($1)`, [w.intake]);
    expect(rows.map((r) => [r.qty, Number(r.fee)])).toEqual([[2, 10_000]]);
  });
});

describe("who can read discounts", () => {
  it("shows them to the tenant's staff, and to no other tenant", async () => {
    const [w, other] = [await makeWorld(), await makeWorld()];
    await makeCode(w, "SKY10", "percent", 10);
    await apply(w, await makeCart(w, [[w.vip, 30_000, 1], [w.ga, 20_000, 1]]), "SKY10");
    const seen = (as_: World, role: string) =>
      as<{ held: number; lines: number }>(as_, role,
        `SELECT (SELECT count(*)::int FROM promo_redemptions) AS held, (SELECT count(*)::int FROM promo_redemption_lines) AS lines`, []);
    expect(await seen(w, "staff")).toEqual([{ held: 1, lines: 2 }]);
    expect(await seen(other, "owner")).toEqual([{ held: 0, lines: 0 }]);
    expect((await report(other, { role: "owner", intake: w.intake })).kpis).toMatchObject({ revenue: 0, discounts: 0 });
  });
});

describe("GA4 purchase", () => {
  it.each<[string, (w: World) => Promise<string>, number, object[]]>([
    [
      "a cart",
      (w) => makeCart(w, [[w.vip, 30_000, 1], [w.ga, 20_000, 2]]),
      70_000,
      [
        { item_name: "GA", price: 18_000, quantity: 2 },
        { item_name: "VIP", price: 27_000, quantity: 1 },
      ],
    ],
    [
      "a cart with one ticket type on two lines",
      (w) => makeCart(w, [[w.ga, 20_000, 1], [w.ga, 20_000, 2]]),
      60_000,
      [{ item_name: "GA", price: 18_000, quantity: 3 }],
    ],
    ["a single-type order", (w) => makeSingle(w, w.ga, 2), 40_000, [{ item_name: "GA", price: 18_000, quantity: 2 }]],
  ])("sends %s at the price paid, even after the ticket price changes", async (_kind, make, subtotal, items) => {
    const w = await makeWorld();
    const config = `REP${randomUUID().slice(0, 6).toUpperCase()}`;
    await sql(
      `INSERT INTO tenant_conversion_settings (tenant_id, config_id, ga4_measurement_id, report_currency, report_rate, enabled)
       VALUES ($1, $2, 'G-TESTID123', 'USD', 0.0005, true)`, [w.tenant, config]);
    vi.stubEnv(`CONVERSIONS_${config}_GA4_TOKEN`, "test-only");
    await makeCode(w, "SKY10", "percent", 10);
    const order = await make(w);
    await apply(w, order, "SKY10");
    await lock(w, order, subtotal, subtotal / 10);
    await setStatus(order, "confirmed");
    // Paid: the trigger queues the GA4 row.
    await sql(
      `INSERT INTO payments (enrollment_id, tenant_id, amount, platform_fee, status) VALUES ($1,$2,$3,0,'awaiting_payment')`,
      [order, w.tenant, subtotal * 0.9]);
    await sql(`UPDATE payments SET status = 'verified' WHERE enrollment_id = $1`, [order]);
    await setPrice(w.ga, 99_000);

    // Only Google's address is faked. The database is read for real.
    const realFetch = globalThis.fetch;
    const sent: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).startsWith("https://www.google-analytics.com/")) return realFetch(input, init);
      sent.push(String(init?.body));
      return Response.json({ validationMessages: [] });
    });
    await sendPendingConversions(order);

    expect(sent).toHaveLength(1);
    const { value, items: got } = JSON.parse(sent[0]).events[0].params as {
      value: number; items: { item_name: string; price: number; quantity: number }[];
    };
    expect(value).toBe(subtotal * 0.9);
    expect(got.sort((a, b) => a.item_name.localeCompare(b.item_name))).toMatchObject(items);
    expect(got.reduce((n, i) => n + i.price * i.quantity, 0)).toBe(value);
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Start Docker Desktop and the local stack first.

Run: `npx vitest run --config vitest.db.config.ts src/__tests__/db/promo-reports.db.test.ts`
Expected: 10 fail, because the reports ignore discounts. The 3 GA4 tests pass, from Task 1.

- [ ] **Step 3: Write the migration and its rollback**

`supabase/migrations/20261227120000_sales_analytics_net.sql`:

```sql
-- Sales Analytics after promo discounts.
-- Design: docs/superpowers/specs/2026-12-24-promo-codes-design.md, section 8
--
-- Replaces sales_analytics and sales_not_converted from 20261119144828. Only
-- the money changes:
--   gross     a line before its discount. A single-type order uses its saved
--             price, then the price its code was applied to, then today's price.
--             Cart lines already carry their own price.
--   discount  the ticket type's share, from promo_redemption_lines. It is saved
--             once per type, so if an order holds two lines of one type, only the
--             first carries it. Lines are always added up by type or more.
--   fee       gross - discount. Every revenue figure adds this up.
-- 'price_tiers' groups by gross, so a discount never makes a new price tier.
-- 'discounts' is new. An order with no code and no saved price is unchanged,
-- except that sales_not_converted lists a ticket type once per order.
--
-- SECURITY INVOKER, as before: row-level security on the promo tables applies
-- too. Access is unchanged; CREATE OR REPLACE keeps the grants.
--
-- The read rules on the two promo tables let in exactly the same people, but are
-- now checked once per query instead of once per row. With 15,000 discounted
-- orders the report took 9.6 s, over the 8 s limit for a signed-in user. Now 1.5.
--
-- Needs 20261225120000_promo_codes. Safe before or after its code: the page
-- reads a missing 'discounts' as 0. Must be on a database before promo codes
-- are turned on there, or revenue is overstated.
-- Rollback: supabase/rollbacks/20261227120000_sales_analytics_net.down.sql

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER POLICY promo_redemptions_select ON public.promo_redemptions
  USING (tenant_id = (SELECT public.get_my_tenant_id())
         AND (SELECT public.get_my_role()) IN ('owner', 'admin', 'staff', 'superadmin'));
ALTER POLICY promo_redemption_lines_select ON public.promo_redemption_lines
  USING (redemption_id IN (SELECT r.id FROM public.promo_redemptions r));

CREATE OR REPLACE FUNCTION public.sales_analytics(
  p_intake_id uuid,
  p_from      date DEFAULT NULL,   -- MMT date, inclusive
  p_to        date DEFAULT NULL,   -- MMT date, inclusive
  p_class_id  uuid DEFAULT NULL    -- ticket type
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
WITH
-- Every confirmed/rejected line of the event, before date and type filters.
event_lines AS (
  SELECT
    e.id                                                     AS enrollment_id,
    e.enrollment_ref                                         AS ref,
    e.status::text                                           AS status,
    (e.enrolled_at AT TIME ZONE 'Asia/Yangon')::date         AS d,
    extract(hour FROM e.enrolled_at AT TIME ZONE 'Asia/Yangon')::int AS h,
    NULLIF(lower(trim(coalesce(e.email, ''))) || coalesce(e.phone, ''), '') AS buyer,
    c.id                                                     AS class_id,
    c.level                                                  AS ticket_type,
    CASE WHEN ei.id IS NOT NULL THEN ei.quantity
         ELSE coalesce(e.quantity, 1) END                    AS qty,
    CASE WHEN ei.id IS NOT NULL THEN ei.fee_amount::bigint * ei.quantity
         ELSE coalesce(e.locked_ticket_subtotal, pr.ticket_subtotal,
                       c.fee_amount::bigint * coalesce(e.quantity, 1)) END AS gross,
    CASE WHEN row_number() OVER (PARTITION BY e.id, c.id ORDER BY ei.id) = 1
         THEN coalesce(pl.discount_amount, 0) ELSE 0 END::bigint AS discount
  FROM public.enrollments e
  JOIN public.intakes i ON i.id = p_intake_id
  LEFT JOIN public.enrollment_items ei
         ON e.class_id IS NULL AND ei.enrollment_id = e.id
  JOIN public.classes c ON c.id = coalesce(e.class_id, ei.class_id)
  LEFT JOIN public.promo_redemptions pr ON pr.enrollment_id = e.id
  LEFT JOIN public.promo_redemption_lines pl ON pl.redemption_id = pr.id AND pl.class_id = c.id
  WHERE c.intake_id = p_intake_id
    AND e.tenant_id = i.tenant_id
    AND e.internal_test_at IS NULL
    AND e.status IN ('confirmed', 'rejected')
),
lines AS (
  SELECT *, gross - discount AS fee FROM event_lines
  WHERE (p_from IS NULL OR d >= p_from)
    AND (p_to   IS NULL OR d <= p_to)
    AND (p_class_id IS NULL OR class_id = p_class_id)
),
conf AS (SELECT * FROM lines WHERE status = 'confirmed'),
rej  AS (SELECT * FROM lines WHERE status = 'rejected'),
today AS (SELECT (now() AT TIME ZONE 'Asia/Yangon')::date AS t),
-- Launch = first MMT day with a confirmed sale for the event (filters ignored).
launch AS (SELECT min(d) AS l FROM event_lines WHERE status = 'confirmed'),
anchor AS (
  SELECT least(coalesce(p_to, (SELECT t FROM today)), (SELECT t FROM today)) AS a
),
-- The two 7-day windows, minus days before launch+2 (launch days and the
-- quiet days before sales opened are not "normal" days).
win AS (
  SELECT g::date AS d,
         CASE WHEN g::date > (SELECT a FROM anchor) - 7 THEN 'last' ELSE 'prev' END AS w
  FROM generate_series((SELECT a FROM anchor) - 13, (SELECT a FROM anchor), interval '1 day') g
  WHERE (SELECT l FROM launch) IS NOT NULL
    AND g::date >= (SELECT l FROM launch) + 2
),
win_stats AS (
  SELECT w,
         count(*)                                                    AS days,
         coalesce(sum((SELECT sum(qty) FROM conf c WHERE c.d = win.d)), 0) AS tickets
  FROM win GROUP BY w
),
days AS (
  SELECT g::date AS d
  FROM generate_series(
         coalesce(p_from, (SELECT min(d) FROM lines)),
         coalesce(p_to,   (SELECT max(d) FROM lines)),
         interval '1 day') g
  WHERE (SELECT count(*) FROM lines) > 0
),
order_sizes AS (
  SELECT ref, sum(qty) AS n FROM conf GROUP BY ref
),
rej_buyers  AS (SELECT DISTINCT buyer FROM rej  WHERE buyer IS NOT NULL),
conf_buyers AS (SELECT DISTINCT buyer FROM conf WHERE buyer IS NOT NULL)
SELECT jsonb_build_object(
  'kpis', jsonb_build_object(
    'revenue',          (SELECT coalesce(sum(fee), 0) FROM conf),
    'discounts',        (SELECT coalesce(sum(discount), 0) FROM conf),
    'tickets',          (SELECT coalesce(sum(qty), 0) FROM conf),
    'confirmed_orders', (SELECT count(DISTINCT ref) FROM conf),
    'unique_buyers',    (SELECT count(DISTINCT buyer) FROM conf),
    'rejected_orders',  (SELECT count(DISTINCT ref) FROM rej),
    'rejected_value',   (SELECT coalesce(sum(fee), 0) FROM rej),
    'last7', jsonb_build_object(
      'anchor',        (SELECT a FROM anchor),
      'launch',        (SELECT l FROM launch),
      'last_days',     (SELECT days    FROM win_stats WHERE w = 'last'),
      'last_tickets',  (SELECT tickets FROM win_stats WHERE w = 'last'),
      'prev_days',     (SELECT days    FROM win_stats WHERE w = 'prev'),
      'prev_tickets',  (SELECT tickets FROM win_stats WHERE w = 'prev')
    )
  ),
  'daily', coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'date', days.d,
             'types', coalesce((
               SELECT jsonb_agg(jsonb_build_object(
                        'type', ticket_type, 'tickets', t, 'revenue', r)
                        ORDER BY ticket_type)
               FROM (SELECT ticket_type, sum(qty) AS t, sum(fee) AS r
                     FROM conf WHERE conf.d = days.d GROUP BY ticket_type) x
             ), '[]'::jsonb),
             'confirmed_orders', (SELECT count(DISTINCT ref) FROM conf WHERE conf.d = days.d),
             'rejected_orders',  (SELECT count(DISTINCT ref) FROM rej  WHERE rej.d  = days.d)
           ) ORDER BY days.d)
    FROM days
  ), '[]'::jsonb),
  'mix', coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'type', ticket_type, 'tickets', t, 'revenue', r) ORDER BY r DESC, ticket_type)
    FROM (SELECT ticket_type, sum(qty) AS t, sum(fee) AS r FROM conf GROUP BY ticket_type) x
  ), '[]'::jsonb),
  'price_tiers', coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'type', ticket_type, 'unit_price', unit_price, 'tickets', t,
             'first_date', f, 'last_date', l) ORDER BY ticket_type, unit_price)
    FROM (SELECT ticket_type, gross / qty AS unit_price, sum(qty) AS t, min(d) AS f, max(d) AS l
          FROM conf GROUP BY ticket_type, gross / qty) x
  ), '[]'::jsonb),
  'by_hour', (
    SELECT jsonb_agg(jsonb_build_object(
             'hour', hr, 'tickets', coalesce((SELECT sum(qty) FROM conf WHERE conf.h = hr), 0))
             ORDER BY hr)
    FROM generate_series(0, 23) hr
  ),
  'order_sizes', (
    SELECT jsonb_agg(jsonb_build_object(
             'bucket', CASE WHEN b = 10 THEN '10+' ELSE b::text END,
             'orders', (SELECT count(*) FROM order_sizes
                        WHERE CASE WHEN b = 10 THEN n >= 10 ELSE n = b END))
             ORDER BY b)
    FROM generate_series(1, 10) b
  ),
  'recovery', jsonb_build_object(
    'rejected_buyers',  (SELECT count(*) FROM rej_buyers),
    'recovered_buyers', (SELECT count(*) FROM rej_buyers r JOIN conf_buyers c USING (buyer))
  )
);
$$;

CREATE OR REPLACE FUNCTION public.sales_not_converted(
  p_intake_id uuid,
  p_from      date DEFAULT NULL,
  p_to        date DEFAULT NULL,
  p_class_id  uuid DEFAULT NULL
)
RETURNS TABLE (
  ref         text,
  name        text,
  email       text,
  phone       text,
  ticket_type text,
  qty         int,
  fee         bigint,
  enrolled_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
WITH event_orders AS (
  SELECT DISTINCT
    e.id, e.status::text AS status,
    NULLIF(lower(trim(coalesce(e.email, ''))) || coalesce(e.phone, ''), '') AS buyer
  FROM public.enrollments e
  JOIN public.intakes i ON i.id = p_intake_id
  LEFT JOIN public.enrollment_items ei
         ON e.class_id IS NULL AND ei.enrollment_id = e.id
  JOIN public.classes c ON c.id = coalesce(e.class_id, ei.class_id)
  WHERE c.intake_id = p_intake_id
    AND e.tenant_id = i.tenant_id
    AND e.internal_test_at IS NULL
),
lost AS (
  SELECT buyer FROM event_orders WHERE buyer IS NOT NULL
  GROUP BY buyer
  HAVING bool_and(status = 'rejected')
)
SELECT
  e.enrollment_ref::text,
  e.student_name_en::text,
  e.email::text,
  e.phone::text,
  c.level,
  sum(CASE WHEN ei.id IS NOT NULL THEN ei.quantity ELSE coalesce(e.quantity, 1) END)::int,
  (sum(CASE WHEN ei.id IS NOT NULL THEN ei.fee_amount::bigint * ei.quantity
            ELSE coalesce(e.locked_ticket_subtotal, pr.ticket_subtotal,
                          c.fee_amount::bigint * coalesce(e.quantity, 1)) END)
    - coalesce(max(pl.discount_amount), 0))::bigint,
  e.enrolled_at
FROM public.enrollments e
JOIN public.intakes i ON i.id = p_intake_id
LEFT JOIN public.enrollment_items ei
       ON e.class_id IS NULL AND ei.enrollment_id = e.id
JOIN public.classes c ON c.id = coalesce(e.class_id, ei.class_id)
LEFT JOIN public.promo_redemptions pr ON pr.enrollment_id = e.id
LEFT JOIN public.promo_redemption_lines pl ON pl.redemption_id = pr.id AND pl.class_id = c.id
JOIN lost l
  ON l.buyer = NULLIF(lower(trim(coalesce(e.email, ''))) || coalesce(e.phone, ''), '')
WHERE c.intake_id = p_intake_id
  AND e.tenant_id = i.tenant_id
  AND e.internal_test_at IS NULL
  AND e.status = 'rejected'
  AND (p_from IS NULL OR (e.enrolled_at AT TIME ZONE 'Asia/Yangon')::date >= p_from)
  AND (p_to   IS NULL OR (e.enrolled_at AT TIME ZONE 'Asia/Yangon')::date <= p_to)
  AND (p_class_id IS NULL OR c.id = p_class_id)
GROUP BY e.id, c.id
ORDER BY e.enrolled_at DESC, e.enrollment_ref, c.level;
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
```

`supabase/rollbacks/20261227120000_sales_analytics_net.down.sql`:

```sql
-- Undo 20261227120000_sales_analytics_net: the two functions exactly as in
-- 20261119144828, and the read rules as in 20261225120000. Only while no order holds a discount, or revenue is
-- overstated. No data is lost.
BEGIN;

ALTER POLICY promo_redemptions_select ON public.promo_redemptions
  USING (tenant_id = public.get_my_tenant_id()
         AND public.get_my_role() IN ('owner', 'admin', 'staff', 'superadmin'));
ALTER POLICY promo_redemption_lines_select ON public.promo_redemption_lines
  USING (EXISTS (SELECT 1 FROM public.promo_redemptions r WHERE r.id = redemption_id));

CREATE OR REPLACE FUNCTION public.sales_analytics(
  p_intake_id uuid,
  p_from      date DEFAULT NULL,   -- MMT date, inclusive
  p_to        date DEFAULT NULL,   -- MMT date, inclusive
  p_class_id  uuid DEFAULT NULL    -- ticket type
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
WITH
-- Every confirmed/rejected line of the event, before date and type filters.
event_lines AS (
  SELECT
    e.id                                                     AS enrollment_id,
    e.enrollment_ref                                         AS ref,
    e.status::text                                           AS status,
    (e.enrolled_at AT TIME ZONE 'Asia/Yangon')::date         AS d,
    extract(hour FROM e.enrolled_at AT TIME ZONE 'Asia/Yangon')::int AS h,
    NULLIF(lower(trim(coalesce(e.email, ''))) || coalesce(e.phone, ''), '') AS buyer,
    c.id                                                     AS class_id,
    c.level                                                  AS ticket_type,
    CASE WHEN ei.id IS NOT NULL THEN ei.quantity
         ELSE coalesce(e.quantity, 1) END                    AS qty,
    CASE WHEN ei.id IS NOT NULL THEN ei.fee_amount::bigint * ei.quantity
         ELSE c.fee_amount::bigint * coalesce(e.quantity, 1) END AS fee
  FROM public.enrollments e
  JOIN public.intakes i ON i.id = p_intake_id
  LEFT JOIN public.enrollment_items ei
         ON e.class_id IS NULL AND ei.enrollment_id = e.id
  JOIN public.classes c ON c.id = coalesce(e.class_id, ei.class_id)
  WHERE c.intake_id = p_intake_id
    AND e.tenant_id = i.tenant_id
    AND e.internal_test_at IS NULL
    AND e.status IN ('confirmed', 'rejected')
),
lines AS (
  SELECT * FROM event_lines
  WHERE (p_from IS NULL OR d >= p_from)
    AND (p_to   IS NULL OR d <= p_to)
    AND (p_class_id IS NULL OR class_id = p_class_id)
),
conf AS (SELECT * FROM lines WHERE status = 'confirmed'),
rej  AS (SELECT * FROM lines WHERE status = 'rejected'),
today AS (SELECT (now() AT TIME ZONE 'Asia/Yangon')::date AS t),
-- Launch = first MMT day with a confirmed sale for the event (filters ignored).
launch AS (SELECT min(d) AS l FROM event_lines WHERE status = 'confirmed'),
anchor AS (
  SELECT least(coalesce(p_to, (SELECT t FROM today)), (SELECT t FROM today)) AS a
),
-- The two 7-day windows, minus days before launch+2 (launch days and the
-- quiet days before sales opened are not "normal" days).
win AS (
  SELECT g::date AS d,
         CASE WHEN g::date > (SELECT a FROM anchor) - 7 THEN 'last' ELSE 'prev' END AS w
  FROM generate_series((SELECT a FROM anchor) - 13, (SELECT a FROM anchor), interval '1 day') g
  WHERE (SELECT l FROM launch) IS NOT NULL
    AND g::date >= (SELECT l FROM launch) + 2
),
win_stats AS (
  SELECT w,
         count(*)                                                    AS days,
         coalesce(sum((SELECT sum(qty) FROM conf c WHERE c.d = win.d)), 0) AS tickets
  FROM win GROUP BY w
),
days AS (
  SELECT g::date AS d
  FROM generate_series(
         coalesce(p_from, (SELECT min(d) FROM lines)),
         coalesce(p_to,   (SELECT max(d) FROM lines)),
         interval '1 day') g
  WHERE (SELECT count(*) FROM lines) > 0
),
order_sizes AS (
  SELECT ref, sum(qty) AS n FROM conf GROUP BY ref
),
rej_buyers  AS (SELECT DISTINCT buyer FROM rej  WHERE buyer IS NOT NULL),
conf_buyers AS (SELECT DISTINCT buyer FROM conf WHERE buyer IS NOT NULL)
SELECT jsonb_build_object(
  'kpis', jsonb_build_object(
    'revenue',          (SELECT coalesce(sum(fee), 0) FROM conf),
    'tickets',          (SELECT coalesce(sum(qty), 0) FROM conf),
    'confirmed_orders', (SELECT count(DISTINCT ref) FROM conf),
    'unique_buyers',    (SELECT count(DISTINCT buyer) FROM conf),
    'rejected_orders',  (SELECT count(DISTINCT ref) FROM rej),
    'rejected_value',   (SELECT coalesce(sum(fee), 0) FROM rej),
    'last7', jsonb_build_object(
      'anchor',        (SELECT a FROM anchor),
      'launch',        (SELECT l FROM launch),
      'last_days',     (SELECT days    FROM win_stats WHERE w = 'last'),
      'last_tickets',  (SELECT tickets FROM win_stats WHERE w = 'last'),
      'prev_days',     (SELECT days    FROM win_stats WHERE w = 'prev'),
      'prev_tickets',  (SELECT tickets FROM win_stats WHERE w = 'prev')
    )
  ),
  'daily', coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'date', days.d,
             'types', coalesce((
               SELECT jsonb_agg(jsonb_build_object(
                        'type', ticket_type, 'tickets', t, 'revenue', r)
                        ORDER BY ticket_type)
               FROM (SELECT ticket_type, sum(qty) AS t, sum(fee) AS r
                     FROM conf WHERE conf.d = days.d GROUP BY ticket_type) x
             ), '[]'::jsonb),
             'confirmed_orders', (SELECT count(DISTINCT ref) FROM conf WHERE conf.d = days.d),
             'rejected_orders',  (SELECT count(DISTINCT ref) FROM rej  WHERE rej.d  = days.d)
           ) ORDER BY days.d)
    FROM days
  ), '[]'::jsonb),
  'mix', coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'type', ticket_type, 'tickets', t, 'revenue', r) ORDER BY r DESC, ticket_type)
    FROM (SELECT ticket_type, sum(qty) AS t, sum(fee) AS r FROM conf GROUP BY ticket_type) x
  ), '[]'::jsonb),
  'price_tiers', coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'type', ticket_type, 'unit_price', unit_price, 'tickets', t,
             'first_date', f, 'last_date', l) ORDER BY ticket_type, unit_price)
    FROM (SELECT ticket_type, fee / qty AS unit_price, sum(qty) AS t, min(d) AS f, max(d) AS l
          FROM conf GROUP BY ticket_type, fee / qty) x
  ), '[]'::jsonb),
  'by_hour', (
    SELECT jsonb_agg(jsonb_build_object(
             'hour', hr, 'tickets', coalesce((SELECT sum(qty) FROM conf WHERE conf.h = hr), 0))
             ORDER BY hr)
    FROM generate_series(0, 23) hr
  ),
  'order_sizes', (
    SELECT jsonb_agg(jsonb_build_object(
             'bucket', CASE WHEN b = 10 THEN '10+' ELSE b::text END,
             'orders', (SELECT count(*) FROM order_sizes
                        WHERE CASE WHEN b = 10 THEN n >= 10 ELSE n = b END))
             ORDER BY b)
    FROM generate_series(1, 10) b
  ),
  'recovery', jsonb_build_object(
    'rejected_buyers',  (SELECT count(*) FROM rej_buyers),
    'recovered_buyers', (SELECT count(*) FROM rej_buyers r JOIN conf_buyers c USING (buyer))
  )
);
$$;

CREATE OR REPLACE FUNCTION public.sales_not_converted(
  p_intake_id uuid,
  p_from      date DEFAULT NULL,
  p_to        date DEFAULT NULL,
  p_class_id  uuid DEFAULT NULL
)
RETURNS TABLE (
  ref         text,
  name        text,
  email       text,
  phone       text,
  ticket_type text,
  qty         int,
  fee         bigint,
  enrolled_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
WITH event_orders AS (
  SELECT DISTINCT
    e.id, e.status::text AS status,
    NULLIF(lower(trim(coalesce(e.email, ''))) || coalesce(e.phone, ''), '') AS buyer
  FROM public.enrollments e
  JOIN public.intakes i ON i.id = p_intake_id
  LEFT JOIN public.enrollment_items ei
         ON e.class_id IS NULL AND ei.enrollment_id = e.id
  JOIN public.classes c ON c.id = coalesce(e.class_id, ei.class_id)
  WHERE c.intake_id = p_intake_id
    AND e.tenant_id = i.tenant_id
    AND e.internal_test_at IS NULL
),
lost AS (
  SELECT buyer FROM event_orders WHERE buyer IS NOT NULL
  GROUP BY buyer
  HAVING bool_and(status = 'rejected')
)
SELECT
  e.enrollment_ref::text,
  e.student_name_en::text,
  e.email::text,
  e.phone::text,
  c.level,
  (CASE WHEN ei.id IS NOT NULL THEN ei.quantity ELSE coalesce(e.quantity, 1) END)::int,
  CASE WHEN ei.id IS NOT NULL THEN ei.fee_amount::bigint * ei.quantity
       ELSE c.fee_amount::bigint * coalesce(e.quantity, 1) END,
  e.enrolled_at
FROM public.enrollments e
JOIN public.intakes i ON i.id = p_intake_id
LEFT JOIN public.enrollment_items ei
       ON e.class_id IS NULL AND ei.enrollment_id = e.id
JOIN public.classes c ON c.id = coalesce(e.class_id, ei.class_id)
JOIN lost l
  ON l.buyer = NULLIF(lower(trim(coalesce(e.email, ''))) || coalesce(e.phone, ''), '')
WHERE c.intake_id = p_intake_id
  AND e.tenant_id = i.tenant_id
  AND e.internal_test_at IS NULL
  AND e.status = 'rejected'
  AND (p_from IS NULL OR (e.enrolled_at AT TIME ZONE 'Asia/Yangon')::date >= p_from)
  AND (p_to   IS NULL OR (e.enrolled_at AT TIME ZONE 'Asia/Yangon')::date <= p_to)
  AND (p_class_id IS NULL OR c.id = p_class_id)
ORDER BY e.enrolled_at DESC, e.enrollment_ref, c.level;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
```

- [ ] **Step 4: Apply it to the LOCAL database, with the rollback in between**

```bash
P="docker exec -i supabase_db_EduEnroll psql -U postgres -v ON_ERROR_STOP=1 -q"
$P < supabase/migrations/20261227120000_sales_analytics_net.sql
$P < supabase/rollbacks/20261227120000_sales_analytics_net.down.sql
$P < supabase/migrations/20261227120000_sales_analytics_net.sql
```

Expected: no errors.

- [ ] **Step 5: Run the test again**

Run: `npx vitest run --config vitest.db.config.ts src/__tests__/db/promo-reports.db.test.ts`
Expected: PASS, 13 tests.

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/20261227120000_sales_analytics_net.sql supabase/rollbacks/20261227120000_sales_analytics_net.down.sql src/__tests__/db/promo-reports.db.test.ts
git commit -m "feat(promo): sales reports after promo discounts"
```

---

### Task 3: The page

**Files:**

- Modify: `src/lib/analytics/sales.ts`
- Modify: `src/app/admin/analytics/page.tsx`
- Test: `src/__tests__/lib/salesAnalytics.test.ts`

- [ ] **Step 1: Write the failing test**

`src/__tests__/lib/salesAnalytics.test.ts`:

```diff
diff --git a/src/__tests__/lib/salesAnalytics.test.ts b/src/__tests__/lib/salesAnalytics.test.ts
index c0895a45..dfcedf2d 100644
--- a/src/__tests__/lib/salesAnalytics.test.ts
+++ b/src/__tests__/lib/salesAnalytics.test.ts
@@ -49,6 +49,11 @@ describe("deriveSalesMetrics", () => {
     expect(m.recovery.rate).toBeCloseTo(5 / 13);
   });
 
+  it("carries the promo discounts, and reads 0 from a database without the figure", () => {
+    expect(deriveSalesMetrics(raw({ kpis: { ...raw().kpis, discounts: 12_000 } })).kpis.discounts).toBe(12_000);
+    expect(m.kpis.discounts).toBe(0);
+  });
+
   it("averages the last-7 window over its eligible days and has no change without a prior window", () => {
     expect(m.kpis.last7.lastAvg).toBeCloseTo(23 / 5);
     expect(m.kpis.last7.prevAvg).toBeNull();
```

- [ ] **Step 2: Run it to see it fail**

Run: `npx vitest run src/__tests__/lib/salesAnalytics.test.ts`
Expected: FAIL, `expected undefined to be 12000`.

- [ ] **Step 3: Write the code**

`src/lib/analytics/sales.ts`:

```diff
diff --git a/src/lib/analytics/sales.ts b/src/lib/analytics/sales.ts
index 5e2c7589..5d839ae9 100644
--- a/src/lib/analytics/sales.ts
+++ b/src/lib/analytics/sales.ts
@@ -60,7 +60,8 @@ export function pickDefaultIntake<T extends { id: string; name: string }>(
 // ─── Raw shape returned by public.sales_analytics ───────────────────────────
 export interface RawSalesAnalytics {
   kpis: {
-    revenue: number;
+    revenue: number; // after promo discounts
+    discounts?: number; // absent until the database has 20261227120000
     tickets: number;
     confirmed_orders: number;
     unique_buyers: number;
@@ -97,7 +98,8 @@ export interface RawSalesAnalytics {
 // ─── Shape the page renders ─────────────────────────────────────────────────
 export interface SalesMetrics {
   kpis: {
-    revenue: number;
+    revenue: number; // after promo discounts
+    discounts: number;
     tickets: number;
     confirmedOrders: number;
     avgOrderValue: number | null;
@@ -263,6 +265,7 @@ export function deriveSalesMetrics(raw: RawSalesAnalytics, wallets: RawWalletRow
   return {
     kpis: {
       revenue,
+      discounts: n(k.discounts),
       tickets: n(k.tickets),
       confirmedOrders,
       avgOrderValue: ratio(revenue, confirmedOrders),
```

`src/app/admin/analytics/page.tsx`:

```diff
diff --git a/src/app/admin/analytics/page.tsx b/src/app/admin/analytics/page.tsx
index d59856ef..a24ccaed 100644
--- a/src/app/admin/analytics/page.tsx
+++ b/src/app/admin/analytics/page.tsx
@@ -310,7 +310,11 @@ function KpiRow({ m }: { m: SalesMetrics }) {
   const change = l7.changePct;
   return (
     <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
-      <Kpi label="Confirmed revenue" value={formatMMK(k.revenue)} />
+      <Kpi
+        label="Confirmed revenue"
+        value={formatMMK(k.revenue)}
+        sub={k.discounts > 0 ? `After ${formatMMK(k.discounts)} in promo discounts` : undefined}
+      />
       <Kpi label="Tickets sold" value={num(k.tickets)} />
       <Kpi
         label="Confirmed orders"
@@ -462,7 +466,7 @@ function MixTable({ m, colorOf }: { m: SalesMetrics; colorOf: (t: string) => str
 // ─── 4. Price tiers ─────────────────────────────────────────────────────────
 function PriceTierTable({ m }: { m: SalesMetrics }) {
   return (
-    <Card title="Price tiers" sub="Unit price = line fee ÷ qty. Dates in MMT.">
+    <Card title="Price tiers" sub="Ticket price before any promo discount. Dates in MMT.">
       {m.priceTiers.length === 0 ? (
         <EmptyNote>No confirmed tickets.</EmptyNote>
       ) : (
```

- [ ] **Step 4: Run the tests again**

Run: `npx vitest run src/__tests__/lib/salesAnalytics.test.ts src/__tests__/api/admin/sales-analytics.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/analytics/sales.ts src/app/admin/analytics/page.tsx src/__tests__/lib/salesAnalytics.test.ts
git commit -m "feat(promo): show promo discounts in Sales Analytics"
```

---

### Task 4: Check everything and open the PR

- [ ] **Step 1: Run every check. Judge each by its exit code.**

```bash
npm test
npm run test:db
npx tsc --noEmit
npx eslint --no-eslintrc -c .eslintrc.json --resolve-plugins-relative-to . src --ext .ts,.tsx
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321 NEXT_PUBLIC_SUPABASE_ANON_KEY=placeholder npm run build
```

- [ ] **Step 2: Look at the page in a browser on the local stack**

With made-up orders in the **local** database, at phone and desktop width: an event with discounts, one ticket type chosen, and an event with none. Remove the made-up data afterwards.

- [ ] **Step 3: Open the PR into `dev`**

```bash
git push -u origin feat/promo-codes-reports
gh pr create --base dev --title "feat(promo): Sales Analytics and GA4 after discounts (4 of 4)"
```

The PR must say what was not tested. The owner reviews and merges it.

## After the merge

1. **Apply the migration to the dev database**, with the owner's yes. Show the SQL first. It is safe before or after the code: until it is there, the page shows no discount line. Dev and staging share this database.
2. **It must be on a database before promo codes are turned on there.** Otherwise revenue is overstated.
3. **Production:** the owner applies all three promo migrations, in order, before the code. The Burmese wording from PRs 1 to 3 needs a native speaker's review first.
4. **Then turn promo codes on**, following section 10 of the design: `dev` and `staging` first, with one discounted order through each active payment method, then production.

**Moving a sold ticket to another type by hand:** if the order holds a promo code, the same script must also move its row in `promo_redemption_lines` to the new `class_id`. Otherwise the reports miss that discount.
