# Promo Codes PR 1: Payment Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every order has one saved price (tickets − discount + fee) that all nine payment routes charge and every screen, email and message shows. Promo codes stay switched off.

**Architecture:** One migration adds the promo tables, the price columns on `enrollments`, and three database functions. `priceForPayment` is the only way a payment route gets an amount: it works out the price, saves it with `lock_order_price`, then returns what to charge. `orderAmounts` is the only way anything else gets an amount to show.

**Tech Stack:** Next.js 14 App Router, TypeScript, Supabase Postgres (RLS, `SECURITY DEFINER` functions called by `service_role`), Vitest.

**Spec:** [Promo codes: design](../specs/2026-12-24-promo-codes-design.md), approved 2026-12-24. Section numbers below refer to it.

---

## Scope

This is PR 1 of the four in section 10. After it merges, nobody can create or enter a code, and `promo_settings.enabled_at` is empty, so no order's price is saved.

| Later PR | What waits for it |
|---|---|
| 2. Admin page and API | Creating codes, the sidebar item |
| 3. Buyer code box and API | `/api/public/enrollment/[ref]/promo`, the `promo_available` field, the refusal messages for codes |
| 4. Reports | `sales_analytics`, `sales_not_converted`, GA4 item prices |

**What people can notice after this PR, with codes off:**

- `/enroll/[slug]/checkout` shows the platform fee and total when the tenant charges a fee. The page now tells the server which total the buyer saw, so it has to show it.
- The Messenger status reply shows the order's ticket total. It showed the price of one ticket, whatever the quantity.

## How this plan was checked

The code below was built and run in a scratch copy of `dev` at `31a66fd1` on 2026-12-24, one commit per task. Type-check passed after every task.

| Check | Result |
|---|---|
| Each task's new tests, run on the previous task's code | Fail, as they should (Task 1's were not tried this way) |
| Full suite after Task 6 | 269 test files, 4,875 tests, all pass |
| Lint and `next build` | Exit 0 |
| All 150 existing migrations, then this one, then its rollback and this one again | No errors, on an embedded Postgres (PGlite) with stand-ins for Supabase's own schemas |
| Database tests | 31 pass, on the same embedded Postgres |

**Not proven yet; Task 7 covers these:**

- Two buyers at exactly the same moment. PGlite runs one session at a time.
- Table grants, and PostgREST reading `promo_redemptions` inside an order query. If that fails, the student list, status page and checkout fail with it.
- Real payment providers, and how the pages look.

## Before you start

- [ ] **Work in a worktree** on a new branch from `origin/dev`:

```bash
git fetch origin
git worktree add .claude/worktrees/promo-codes-1 -b feat/promo-codes-payment-foundation origin/dev
cd .claude/worktrees/promo-codes-1
git config user.email   # must be the personal address
npm ci
```

- `npm ci` changes `public/mockServiceWorker.js`. Never commit that change.
- Don't link `node_modules` from the main checkout. Removing the worktree later would delete the real one.
- `next build` inside a worktree skips lint, so run `npm run lint` separately.
- On Windows the working files have CRLF endings and git stores LF. Leave `core.autocrlf` as it is.
- **Applying a `diff` block:** save it to a file outside the repo and run `git apply --ignore-whitespace <file>`. If `dev` has moved and it doesn't apply, make the same edit by hand.
- Before each commit, run `git status` and `git diff --staged`.

## File structure

| File | Responsibility |
|---|---|
| `supabase/migrations/20261225120000_promo_codes.sql` | Tables, access rules, triggers, `apply_promo_code`, `remove_promo_code`, `lock_order_price` |
| `supabase/rollbacks/20261225120000_promo_codes.down.sql` | Undo, which refuses once any discount or saved price exists |
| `src/server/payments/platformFee.ts` | The arithmetic: subtotal − discount + fee |
| `src/server/payments/orderAmounts.ts` | Pure: an order row → the amounts to show, and the lines a gateway is sent |
| `src/server/payments/orderPrice.ts` | Database side: work out, save and return the price to charge; read amounts for messages |
| `src/lib/payments/amountChanged.ts` | Browser side: read the "total has changed" answer |
| `src/components/payments/DiscountRow.tsx` | The discount line on buyer pages |

---

### Task 1: Migration and database functions

**Files:**

- Create: `supabase/migrations/20261225120000_promo_codes.sql`
- Create: `supabase/rollbacks/20261225120000_promo_codes.down.sql`
- Create: `src/__tests__/db/promo-codes.db.test.ts`

The database tests need the local Supabase stack (Docker Desktop running, `.env.test.local` pointing at it). They must never point at dev or production.

- [ ] **Step 1: Write the failing test**

Create `src/__tests__/db/promo-codes.db.test.ts`:

````ts
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll } from "vitest";
import { Pool, type PoolClient } from "pg";
import { randomUUID } from "crypto";

// ─── Promo code functions, against the REAL database ────────────────────────
//
// The guarantees here are row locks, triggers, RLS and composite foreign keys,
// none of which a mock has. Design: docs/superpowers/specs/2026-12-24-promo-codes-design.md
//
// setup.ts grants every table privilege locally, so a missing GRANT cannot be
// seen here. These tests rely on policies, triggers and function privileges.

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await pool.query(text, params)).rows as T[];

type World = { tenant: string; intake: string; otherIntake: string; classes: string[]; otherClass: string };
type Applied = { outcome: string; code: string | null; ticket_subtotal: number | null; discount_amount: number | null };
type Locked = { outcome: string; ticket_subtotal: number | null; discount: number | null; platform_fee: number | null };

let tenants: string[] = [];
let users: string[] = [];
let enabledBefore: Date | null = null;
let seq = 0;

/** A tenant with event A (two ticket types: 30,000 and 20,000) and event B (10,000). */
async function makeWorld(): Promise<World> {
  const slug = `promo${Date.now().toString(36)}${seq++}`;
  const [t] = await sql<{ id: string }>(
    `INSERT INTO tenants (name, subdomain, org_type) VALUES ($1, $1, 'event') RETURNING id`, [slug]);
  tenants.push(t.id);
  const intake = async (name: string) =>
    (await sql<{ id: string }>(
      `INSERT INTO intakes (tenant_id, name, year) VALUES ($1, $2, 2027) RETURNING id`, [t.id, name]))[0].id;
  const cls = async (intakeId: string, level: string, fee: number) =>
    (await sql<{ id: string }>(
      `INSERT INTO classes (tenant_id, intake_id, level, fee_amount, seat_total, seat_remaining, status)
       VALUES ($1, $2, $3, $4, 50, 50, 'open') RETURNING id`, [t.id, intakeId, level, fee]))[0].id;
  const a = await intake("A");
  const b = await intake("B");
  return {
    tenant: t.id, intake: a, otherIntake: b,
    classes: [await cls(a, "VIP", 30_000), await cls(a, "GA", 20_000)],
    otherClass: await cls(b, "B", 10_000),
  };
}

/** A cart order. Default: one VIP and one GA, 50,000 in all. */
async function makeOrder(
  w: World,
  lines: [classId: string, fee: number, qty: number][] = [[w.classes[0], 30_000, 1], [w.classes[1], 20_000, 1]],
  opts: { status?: string; enrolledAt?: string } = {},
) {
  const [e] = await sql<{ id: string }>(
    `INSERT INTO enrollments (enrollment_ref, tenant_id, student_name_en, phone, quantity, status, enrolled_at)
     VALUES ('', $1, 'Promo Test', '09000000000', 1, $2::enrollment_status, coalesce($3::timestamptz, now())) RETURNING id`,
    [w.tenant, opts.status ?? "pending_payment", opts.enrolledAt ?? null]);
  for (const [classId, fee, qty] of lines) {
    await sql(
      `INSERT INTO enrollment_items (enrollment_id, class_id, tenant_id, quantity, fee_amount) VALUES ($1,$2,$3,$4,$5)`,
      [e.id, classId, w.tenant, qty, fee]);
  }
  return e.id;
}

async function makeCode(w: World, code: string, over: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = { tenant_id: w.tenant, code, discount_type: "percent", discount_value: 10, ...over };
  const cols = Object.keys(row);
  const [c] = await sql<{ id: string }>(
    `INSERT INTO promo_codes (${cols.join(",")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`,
    Object.values(row));
  return c.id;
}

const apply = async (order: string, tenant: string, code: string) =>
  (await sql<Applied>(`SELECT * FROM apply_promo_code($1,$2,$3)`, [order, tenant, code]))[0];
const remove = async (order: string, tenant: string) =>
  (await sql<{ r: string }>(`SELECT remove_promo_code($1,$2) AS r`, [order, tenant]))[0].r;
const lock = async (order: string, tenant: string, s: number | null, d: number | null, f: number | null, expected: number | null = null) =>
  (await sql<Locked>(`SELECT * FROM lock_order_price($1,$2,$3,$4,$5,$6)`, [order, tenant, s, d, f, expected]))[0];
const pay = (order: string, tenant: string) =>
  sql(`INSERT INTO payments (enrollment_id, tenant_id, amount, status) VALUES ($1,$2,1000,'awaiting_payment')`, [order, tenant]);
const enable = (at: string | null) => sql(`UPDATE promo_settings SET enabled_at = $1::timestamptz`, [at]);
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

beforeAll(async () => {
  enabledBefore = (await sql<{ enabled_at: Date | null }>(`SELECT enabled_at FROM promo_settings`))[0].enabled_at;
});
beforeEach(async () => { await enable(ago(60)); });
afterEach(async () => {
  for (const t of tenants) {
    await sql(`DELETE FROM payments WHERE tenant_id = $1`, [t]);
    await sql(`DELETE FROM enrollments WHERE tenant_id = $1`, [t]);
  }
  for (const u of users) await sql(`DELETE FROM users WHERE id = $1`, [u]);
  for (const t of tenants) await sql(`DELETE FROM tenants WHERE id = $1`, [t]);
  for (const u of users) await sql(`DELETE FROM auth.users WHERE id = $1`, [u]);
  tenants = [];
  users = [];
});
afterAll(async () => {
  await enable(enabledBefore?.toISOString() ?? null);
  await pool.end();
});

describe("apply_promo_code", () => {
  it("takes a percentage off and splits it across the ticket types", async () => {
    const w = await makeWorld();
    const order = await makeOrder(w);
    await makeCode(w, "SKY10");
    expect(await apply(order, w.tenant, " sky10 ")).toEqual({
      outcome: "applied", code: "SKY10", ticket_subtotal: 50_000, discount_amount: 5_000,
    });
    const lines = await sql<{ class_id: string; discount_amount: number }>(
      `SELECT l.class_id, l.discount_amount FROM promo_redemption_lines l
         JOIN promo_redemptions r ON r.id = l.redemption_id WHERE r.enrollment_id = $1`, [order]);
    expect(Object.fromEntries(lines.map((l) => [l.class_id, l.discount_amount])))
      .toEqual({ [w.classes[0]]: 3_000, [w.classes[1]]: 2_000 });
  });

  it("rounds a percentage down, and the split still adds up", async () => {
    const w = await makeWorld();
    const order = await makeOrder(w, [[w.classes[0], 333, 1], [w.classes[1], 334, 1]]);
    await makeCode(w, "SEVEN", { discount_value: 7 });
    expect((await apply(order, w.tenant, "SEVEN")).discount_amount).toBe(46); // 46.69
    const [{ total }] = await sql<{ total: number }>(
      `SELECT sum(l.discount_amount)::int total FROM promo_redemption_lines l
         JOIN promo_redemptions r ON r.id = l.redemption_id WHERE r.enrollment_id = $1`, [order]);
    expect(total).toBe(46);
  });

  it("prices a single-type order from the ticket type", async () => {
    const w = await makeWorld();
    const [e] = await sql<{ id: string }>(
      `INSERT INTO enrollments (enrollment_ref, tenant_id, student_name_en, phone, class_id, quantity, status)
       VALUES ('', $1, 'Promo Test', '09000000000', $2, 2, 'pending_payment') RETURNING id`, [w.tenant, w.classes[1]]);
    await makeCode(w, "FLAT", { discount_type: "fixed", discount_value: 5_000 });
    expect(await apply(e.id, w.tenant, "FLAT")).toMatchObject({ outcome: "applied", ticket_subtotal: 40_000, discount_amount: 5_000 });
  });

  it("discounts only the event the code belongs to", async () => {
    const w = await makeWorld();
    const order = await makeOrder(w, [[w.classes[1], 20_000, 1], [w.otherClass, 10_000, 1]]);
    await makeCode(w, "ONLYB", { discount_value: 50, intake_id: w.otherIntake });
    expect(await apply(order, w.tenant, "ONLYB")).toMatchObject({ ticket_subtotal: 30_000, discount_amount: 5_000 });
  });

  it("never applies another tenant's code or touches another tenant's order", async () => {
    const [a, b] = [await makeWorld(), await makeWorld()];
    await makeCode(b, "THEIRS");
    const order = await makeOrder(a);
    expect((await apply(order, a.tenant, "THEIRS")).outcome).toBe("invalid");
    expect((await apply(order, b.tenant, "THEIRS")).outcome).toBe("not_found");
  });

  it.each([
    ["unknown", null, "invalid"],
    ["switched off", { is_active: false }, "invalid"],
    ["not started", { starts_at: new Date(Date.now() + 3_600_000).toISOString() }, "invalid"],
    ["over", { ends_at: ago(1) }, "ended"],
    ["worth the whole order", { discount_type: "fixed", discount_value: 50_000 }, "not_applicable"],
  ])("refuses a code that is %s", async (_label, over, outcome) => {
    const w = await makeWorld();
    const order = await makeOrder(w);
    if (over) await makeCode(w, "NOPE", over);
    expect((await apply(order, w.tenant, "NOPE")).outcome).toBe(outcome);
    expect(await sql(`SELECT 1 FROM promo_redemptions WHERE enrollment_id = $1`, [order])).toHaveLength(0);
  });

  it("refuses a code for another event", async () => {
    const w = await makeWorld();
    await makeCode(w, "ONLYB", { intake_id: w.otherIntake });
    expect((await apply(await makeOrder(w), w.tenant, "ONLYB")).outcome).toBe("invalid");
  });

  it("replaces the code an order already holds", async () => {
    const w = await makeWorld();
    const order = await makeOrder(w);
    await makeCode(w, "TEN");
    await makeCode(w, "TWENTY", { discount_value: 20 });
    await apply(order, w.tenant, "TEN");
    expect((await apply(order, w.tenant, "TWENTY")).discount_amount).toBe(10_000);
    expect(await sql(`SELECT code FROM promo_redemptions WHERE enrollment_id = $1`, [order])).toEqual([{ code: "TWENTY" }]);
  });

  it("counts uses, and gives one back when an order is rejected", async () => {
    const w = await makeWorld();
    await makeCode(w, "ONCE", { max_uses: 1 });
    const [first, second] = [await makeOrder(w), await makeOrder(w)];
    expect((await apply(first, w.tenant, "ONCE")).outcome).toBe("applied");
    expect((await apply(first, w.tenant, "ONCE")).outcome).toBe("applied"); // its own use does not count
    expect((await apply(second, w.tenant, "ONCE")).outcome).toBe("used_up");
    await sql(`UPDATE enrollments SET status = 'rejected' WHERE id = $1`, [first]);
    expect((await apply(second, w.tenant, "ONCE")).outcome).toBe("applied");
  });

  it("gives the last use to only one of two buyers at once", async () => {
    const w = await makeWorld();
    await makeCode(w, "LAST", { max_uses: 1 });
    const orders = [await makeOrder(w), await makeOrder(w)];
    const outcomes = (await Promise.all(orders.map((o) => apply(o, w.tenant, "LAST")))).map((r) => r.outcome);
    expect(outcomes.sort()).toEqual(["applied", "used_up"]);
  });

  it("refuses while promo codes are off, and for an order older than the switch", async () => {
    const w = await makeWorld();
    await makeCode(w, "SKY10");
    const old = await makeOrder(w, undefined, { enrolledAt: ago(120) });
    expect((await apply(old, w.tenant, "SKY10")).outcome).toBe("disabled");
    await enable(null);
    expect((await apply(await makeOrder(w), w.tenant, "SKY10")).outcome).toBe("disabled");
  });

  it("refuses once payment has started, and on an order that is not waiting", async () => {
    const w = await makeWorld();
    await makeCode(w, "SKY10");
    const locked = await makeOrder(w);
    await lock(locked, w.tenant, 50_000, 0, 0);
    expect((await apply(locked, w.tenant, "SKY10")).outcome).toBe("locked");
    const paying = await makeOrder(w);
    await pay(paying, w.tenant);
    expect((await apply(paying, w.tenant, "SKY10")).outcome).toBe("locked");
    expect((await apply(await makeOrder(w, undefined, { status: "confirmed" }), w.tenant, "SKY10")).outcome).toBe("not_payable");
  });
});

describe("remove_promo_code", () => {
  it("removes the discount, even with promo codes off, but not after the lock", async () => {
    const w = await makeWorld();
    await makeCode(w, "SKY10");
    const order = await makeOrder(w);
    await apply(order, w.tenant, "SKY10");
    await enable(null);
    expect(await remove(order, w.tenant)).toBe("removed");
    expect(await remove(order, w.tenant)).toBe("removed");
    expect(await sql(`SELECT 1 FROM promo_redemptions WHERE enrollment_id = $1`, [order])).toHaveLength(0);
    await enable(ago(60));
    await lock(order, w.tenant, 50_000, 0, 0);
    expect(await remove(order, w.tenant)).toBe("locked");
  });
});

describe("lock_order_price", () => {
  it("saves the price once and returns it to every later attempt", async () => {
    const w = await makeWorld();
    await makeCode(w, "SKY10");
    const order = await makeOrder(w);
    await apply(order, w.tenant, "SKY10");
    const saved = { ticket_subtotal: 50_000, discount: 5_000, platform_fee: 1_000 };
    expect(await lock(order, w.tenant, 50_000, 5_000, 1_000, 46_000)).toEqual({ outcome: "locked", ...saved });
    expect(await lock(order, w.tenant, 99_000, 0, 7_000)).toEqual({ outcome: "already_locked", ...saved });
    expect(await lock(order, w.tenant, null, null, null)).toEqual({ outcome: "already_locked", ...saved });
  });

  it("never saves a price that disagrees with the discount, whichever of the two calls wins", async () => {
    const w = await makeWorld();
    await makeCode(w, "SKY10");
    for (let i = 0; i < 10; i++) {
      const order = await makeOrder(w);
      const startApply = () => apply(order, w.tenant, "SKY10");
      const startLock = () => lock(order, w.tenant, 50_000, 0, 1_000, 51_000);
      // Each goes first half the time, so both outcomes are seen.
      let applied: Applied, locked: Locked;
      if (i % 2) [applied, locked] = await Promise.all([startApply(), startLock()]);
      else [locked, applied] = await Promise.all([startLock(), startApply()]);
      const [row] = await sql<{ locked: number | null; held: number }>(
        `SELECT e.locked_discount AS locked, coalesce(r.discount_amount, 0) AS held
           FROM enrollments e LEFT JOIN promo_redemptions r ON r.enrollment_id = e.id WHERE e.id = $1`, [order]);
      if (locked.outcome === "locked") {
        expect(applied.outcome).toBe("locked");
        expect(row).toEqual({ locked: 0, held: 0 });
      } else {
        expect([applied.outcome, locked.outcome]).toEqual(["applied", "quote_changed"]);
        expect(row).toEqual({ locked: null, held: 5_000 });
      }
    }
  });

  it("leaves an order alone while promo codes are off, or when it is older than the switch", async () => {
    const w = await makeWorld();
    const old = await makeOrder(w, undefined, { enrolledAt: ago(120) });
    await pay(old, w.tenant);
    expect((await lock(old, w.tenant, 50_000, 0, 0, 1)).outcome).toBe("not_covered");
    await enable(null);
    expect((await lock(await makeOrder(w), w.tenant, 50_000, 0, null)).outcome).toBe("not_covered");
    expect(await sql(`SELECT 1 FROM enrollments WHERE tenant_id = $1 AND price_locked_at IS NOT NULL`, [w.tenant])).toHaveLength(0);
  });

  it("still locks an order that holds a code after promo codes are turned off", async () => {
    const w = await makeWorld();
    await makeCode(w, "SKY10");
    const order = await makeOrder(w);
    await apply(order, w.tenant, "SKY10");
    await enable(null);
    expect(await lock(order, w.tenant, 50_000, 5_000, 0)).toMatchObject({ outcome: "locked", discount: 5_000 });
  });

  it("saves nothing when the total is not the one the buyer saw", async () => {
    const w = await makeWorld();
    const order = await makeOrder(w);
    expect(await lock(order, w.tenant, 50_000, 0, 1_000, 46_000))
      .toEqual({ outcome: "quote_changed", ticket_subtotal: 50_000, discount: 0, platform_fee: 1_000 });
    expect((await lock(order, w.tenant, 50_000, 5_000, 1_000)).outcome).toBe("quote_changed"); // code since removed
    expect((await lock(order, w.tenant, 50_000, 0, 1_000, 51_000)).outcome).toBe("locked");
  });

  it("asks for the code again when the ticket price moved after it was applied", async () => {
    const w = await makeWorld();
    await makeCode(w, "SKY10");
    const order = await makeOrder(w);
    await apply(order, w.tenant, "SKY10");
    expect((await lock(order, w.tenant, 60_000, 5_000, 0)).outcome).toBe("price_changed");
  });

  it("refuses an unread quote, an order with an unsaved price and a payment, and a finished order", async () => {
    const w = await makeWorld();
    const order = await makeOrder(w);
    expect((await lock(order, w.tenant, 50_000, null, 0)).outcome).toBe("quote_unavailable");
    expect((await lock(order, w.tenant, 50_000, 0, null)).outcome).toBe("quote_unavailable");
    await pay(order, w.tenant);
    expect((await lock(order, w.tenant, 50_000, 0, 0)).outcome).toBe("missing_snapshot");
    expect((await lock(await makeOrder(w, undefined, { status: "confirmed" }), w.tenant, 50_000, 0, 0)).outcome).toBe("not_payable");
    expect((await lock(order, (await makeWorld()).tenant, 50_000, 0, 0)).outcome).toBe("not_found");
  });
});

describe("guards", () => {
  it("never changes a saved price", async () => {
    const w = await makeWorld();
    const order = await makeOrder(w);
    await lock(order, w.tenant, 50_000, 0, 0);
    await expect(sql(`UPDATE enrollments SET locked_platform_fee = 5 WHERE id = $1`, [order])).rejects.toThrow(/cannot be changed/);
    await sql(`UPDATE enrollments SET status = 'confirmed' WHERE id = $1`, [order]);
  });

  it("freezes a used code's value and keeps it, even after its only order dropped it", async () => {
    const w = await makeWorld();
    const id = await makeCode(w, "SKY10");
    await sql(`UPDATE promo_codes SET discount_value = 15 WHERE id = $1`, [id]);
    const order = await makeOrder(w);
    await apply(order, w.tenant, "SKY10");
    await remove(order, w.tenant);
    await expect(sql(`UPDATE promo_codes SET discount_value = 20 WHERE id = $1`, [id])).rejects.toThrow(/promo_code_locked/);
    await expect(sql(`DELETE FROM promo_codes WHERE id = $1`, [id])).rejects.toThrow(/promo_code_used/);
    await sql(`UPDATE promo_codes SET is_active = false, max_uses = 5, ends_at = now() WHERE id = $1`, [id]);
    await sql(`DELETE FROM promo_codes WHERE id = $1`, [await makeCode(w, "UNUSED")]);
  });

  it("keeps a code to its own tenant's events, and removes it with the event", async () => {
    const [a, b] = [await makeWorld(), await makeWorld()];
    await expect(makeCode(a, "CROSS", { intake_id: b.intake })).rejects.toThrow(/promo_codes_intake_fk/);
    await makeCode(a, "GONE", { intake_id: a.otherIntake });
    await sql(`DELETE FROM classes WHERE id = $1`, [a.otherClass]);
    await sql(`DELETE FROM intakes WHERE id = $1`, [a.otherIntake]);
    expect(await sql(`SELECT 1 FROM promo_codes WHERE tenant_id = $1`, [a.tenant])).toHaveLength(0);
  });

  it("refuses a discount row that joins two tenants", async () => {
    const [a, b] = [await makeWorld(), await makeWorld()];
    const code = await makeCode(b, "THEIRS");
    const order = await makeOrder(a);
    await expect(sql(
      `INSERT INTO promo_redemptions (tenant_id, enrollment_id, promo_code_id, code, discount_type, discount_value, ticket_subtotal, discount_amount)
       VALUES ($1,$2,$3,'THEIRS','percent',10,50000,5000)`, [a.tenant, order, code])).rejects.toThrow(/promo_redemptions_code_fk/);
  });
});

describe("access", () => {
  async function makeUser(tenant: string, role: string) {
    const id = randomUUID();
    await sql(`INSERT INTO auth.users (id, email) VALUES ($1, $2)`, [id, `${id}@example.test`]);
    await sql(`INSERT INTO users (id, tenant_id, email, role) VALUES ($1, $2, $3, $4::user_role)`, [id, tenant, `${id}@example.test`, role]);
    users.push(id);
    return id;
  }

  async function as<T>(userId: string, run: (c: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SELECT set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: userId, role: "authenticated", amr: [{ method: "password", timestamp: 1 }] })]);
      await client.query("SET LOCAL ROLE authenticated");
      return await run(client);
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
    }
  }
  const INSERT = `INSERT INTO promo_codes (tenant_id, code, discount_type, discount_value) VALUES ($1,'NEW10','percent',10)`;

  it("lets an owner write only their own tenant's codes", async () => {
    const [a, b] = [await makeWorld(), await makeWorld()];
    await makeCode(b, "THEIRS");
    const owner = await makeUser(a.tenant, "owner");
    await as(owner, (c) => c.query(INSERT, [a.tenant]));
    await expect(as(owner, (c) => c.query(INSERT, [b.tenant]))).rejects.toThrow(/row-level security/);
    expect((await as(owner, (c) => c.query(`SELECT 1 FROM promo_codes`))).rows).toHaveLength(0);
    expect((await as(owner, (c) => c.query(`UPDATE promo_codes SET is_active = false`))).rowCount).toBe(0);
  });

  it("lets admins and staff read but not write", async () => {
    const w = await makeWorld();
    await makeCode(w, "SKY10");
    for (const role of ["admin", "staff"]) {
      const user = await makeUser(w.tenant, role);
      expect((await as(user, (c) => c.query(`SELECT code FROM promo_codes`))).rows).toEqual([{ code: "SKY10" }]);
      await expect(as(user, (c) => c.query(INSERT, [w.tenant]))).rejects.toThrow(/row-level security/);
      expect((await as(user, (c) => c.query(`UPDATE promo_codes SET discount_value = 99`))).rowCount).toBe(0);
    }
  });

  it("keeps the platform's columns and functions from an owner", async () => {
    const w = await makeWorld();
    const owner = await makeUser(w.tenant, "owner");
    const code = await makeCode(w, "SKY10");
    const order = await makeOrder(w);
    await expect(as(owner, (c) => c.query(`UPDATE promo_codes SET first_applied_at = now() WHERE id = $1`, [code])))
      .rejects.toThrow(/first_applied_at/);
    await expect(as(owner, (c) => c.query(
      `UPDATE enrollments SET price_locked_at = now(), locked_ticket_subtotal = 1, locked_discount = 0, locked_platform_fee = 0 WHERE id = $1`, [order])))
      .rejects.toThrow(/only be saved by the platform/);
    for (const call of [`apply_promo_code($1,$2,'SKY10')`, `remove_promo_code($1,$2)`, `lock_order_price($1,$2,1,0,0)`]) {
      await expect(as(owner, (c) => c.query(`SELECT * FROM ${call}`, [order, w.tenant]))).rejects.toThrow(/permission denied for function/);
    }
  });
});
````


- [ ] **Step 2: Run it and see it fail**

Run: `npm run test:db -- promo-codes`

Expected: FAIL with `relation "promo_settings" does not exist`

- [ ] **Step 3: Write the migration and its rollback**

If `supabase/migrations` on `dev` already has a later timestamp than this one, rename both files to a newer one.

Create `supabase/migrations/20261225120000_promo_codes.sql`:

````sql
-- Promo codes, discounts held by orders, and the saved order price.
-- Design: docs/superpowers/specs/2026-12-24-promo-codes-design.md
--
-- Additive. Everything starts switched off: promo_settings.enabled_at is null,
-- so no code can be applied and no ordinary order has its price saved.
--
-- DEPLOY ORDER: apply BEFORE the code. Every payment route calls
-- lock_order_price; without it no payment can start.
-- Rollback: supabase/rollbacks/20261225120000_promo_codes.down.sql. Only while
-- no order holds a discount or a saved price.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ── 1. Tenant-safe key on orders ────────────────────────────────────────────
ALTER TABLE public.enrollments
  ADD CONSTRAINT enrollments_id_tenant_uniq UNIQUE (id, tenant_id);

-- ── 2. The saved price ──────────────────────────────────────────────────────
ALTER TABLE public.enrollments
  ADD COLUMN price_locked_at        timestamptz,
  ADD COLUMN locked_ticket_subtotal integer,
  ADD COLUMN locked_discount        integer,
  ADD COLUMN locked_platform_fee    integer;

ALTER TABLE public.enrollments
  ADD CONSTRAINT enrollments_price_lock_complete CHECK (
    (price_locked_at IS NULL AND locked_ticket_subtotal IS NULL
       AND locked_discount IS NULL AND locked_platform_fee IS NULL)
    OR
    (price_locked_at IS NOT NULL AND locked_ticket_subtotal IS NOT NULL
       AND locked_discount IS NOT NULL AND locked_platform_fee IS NOT NULL
       AND locked_ticket_subtotal >= 0 AND locked_platform_fee >= 0
       AND locked_discount >= 0
       AND (locked_discount = 0 OR locked_discount < locked_ticket_subtotal))
  );

COMMENT ON COLUMN public.enrollments.price_locked_at IS
  'When payment first started. Null: the price is not saved. Set once, by lock_order_price.';

-- Staff can UPDATE their tenant's enrollments through RLS, so a policy cannot
-- protect these columns. Same pattern as guard_enrollment_collected.
CREATE FUNCTION public.guard_enrollment_price_lock()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.price_locked_at IS NULL AND NEW.locked_ticket_subtotal IS NULL
       AND NEW.locked_discount IS NULL AND NEW.locked_platform_fee IS NULL THEN
      RETURN NEW;
    END IF;
  ELSE
    IF NEW.price_locked_at IS NOT DISTINCT FROM OLD.price_locked_at
       AND NEW.locked_ticket_subtotal IS NOT DISTINCT FROM OLD.locked_ticket_subtotal
       AND NEW.locked_discount IS NOT DISTINCT FROM OLD.locked_discount
       AND NEW.locked_platform_fee IS NOT DISTINCT FROM OLD.locked_platform_fee THEN
      RETURN NEW;
    END IF;
    IF OLD.price_locked_at IS NOT NULL THEN
      RAISE EXCEPTION 'the saved order price cannot be changed' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF coalesce(auth.role(), '') = 'service_role'
     OR (coalesce(auth.role(), '') = '' AND current_user IN ('postgres', 'supabase_admin')) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'the order price can only be saved by the platform' USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_enrollments_guard_price_lock
  BEFORE INSERT OR UPDATE OF price_locked_at, locked_ticket_subtotal, locked_discount, locked_platform_fee
  ON public.enrollments
  FOR EACH ROW EXECUTE FUNCTION public.guard_enrollment_price_lock();

-- ── 3. The switch ───────────────────────────────────────────────────────────
CREATE TABLE public.promo_settings (
  id         boolean PRIMARY KEY DEFAULT true CHECK (id),
  enabled_at timestamptz
);
INSERT INTO public.promo_settings DEFAULT VALUES;
ALTER TABLE public.promo_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.promo_settings FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, UPDATE ON public.promo_settings TO service_role;
COMMENT ON COLUMN public.promo_settings.enabled_at IS
  'Null: promo codes and price saving are off. Set only to now(), 15 minutes after the new code is live (design section 10).';

-- ── 4. Codes ────────────────────────────────────────────────────────────────
CREATE TABLE public.promo_codes (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  code             text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{3,30}$'),
  discount_type    text NOT NULL CHECK (discount_type IN ('percent', 'fixed')),
  discount_value   integer NOT NULL CHECK (discount_value > 0),
  intake_id        uuid,   -- null = every event of the tenant
  starts_at        timestamptz,
  ends_at          timestamptz,
  max_uses         integer CHECK (max_uses >= 1),
  is_active        boolean NOT NULL DEFAULT true,
  first_applied_at timestamptz,
  created_by       uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT promo_codes_id_tenant_uniq UNIQUE (id, tenant_id),
  CONSTRAINT promo_codes_tenant_code_uniq UNIQUE (tenant_id, code),
  CONSTRAINT promo_codes_percent_range CHECK (discount_type <> 'percent' OR discount_value <= 99),
  CONSTRAINT promo_codes_dates CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at),
  -- CASCADE, never SET NULL: that would turn a one-event code into an
  -- every-event code.
  CONSTRAINT promo_codes_intake_fk FOREIGN KEY (intake_id, tenant_id)
    REFERENCES public.intakes (id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX promo_codes_intake_idx ON public.promo_codes (intake_id);

CREATE FUNCTION public.guard_promo_code()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_platform boolean := coalesce(auth.role(), '') = 'service_role'
    OR (coalesce(auth.role(), '') = '' AND session_user IN ('postgres', 'supabase_admin'));
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Allow the cascade when the whole tenant or event is being deleted: the
    -- parent row is already gone by then. Orders still holding the code are
    -- protected by promo_redemptions_code_fk.
    IF OLD.first_applied_at IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.tenants WHERE id = OLD.tenant_id)
       AND (OLD.intake_id IS NULL OR EXISTS (SELECT 1 FROM public.intakes WHERE id = OLD.intake_id)) THEN
      RAISE EXCEPTION 'promo_code_used' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.first_applied_at IS NOT NULL AND NOT v_platform THEN
      RAISE EXCEPTION 'first_applied_at is set by the platform' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'a promo code cannot change tenant' USING ERRCODE = '42501';
  END IF;
  IF NEW.first_applied_at IS DISTINCT FROM OLD.first_applied_at
     AND (OLD.first_applied_at IS NOT NULL OR NOT v_platform) THEN
    RAISE EXCEPTION 'first_applied_at is set once, by the platform' USING ERRCODE = '42501';
  END IF;
  IF OLD.first_applied_at IS NOT NULL
     AND (NEW.code, NEW.discount_type, NEW.discount_value, NEW.intake_id, NEW.starts_at)
         IS DISTINCT FROM
         (OLD.code, OLD.discount_type, OLD.discount_value, OLD.intake_id, OLD.starts_at) THEN
    RAISE EXCEPTION 'promo_code_locked' USING ERRCODE = 'P0001';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_promo_codes_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.promo_codes
  FOR EACH ROW EXECUTE FUNCTION public.guard_promo_code();

-- ── 5. Discounts held by orders ─────────────────────────────────────────────
CREATE TABLE public.promo_redemptions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL,
  enrollment_id   uuid NOT NULL,
  promo_code_id   uuid NOT NULL,
  code            text NOT NULL,
  discount_type   text NOT NULL CHECK (discount_type IN ('percent', 'fixed')),
  discount_value  integer NOT NULL,
  ticket_subtotal integer NOT NULL,
  discount_amount integer NOT NULL,
  applied_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT promo_redemptions_one_per_order UNIQUE (enrollment_id),
  CONSTRAINT promo_redemptions_amount CHECK (discount_amount > 0 AND discount_amount < ticket_subtotal),
  -- Both composite: one tenant's code can never be joined to another's order.
  CONSTRAINT promo_redemptions_order_fk FOREIGN KEY (enrollment_id, tenant_id)
    REFERENCES public.enrollments (id, tenant_id) ON DELETE CASCADE,
  CONSTRAINT promo_redemptions_code_fk FOREIGN KEY (promo_code_id, tenant_id)
    REFERENCES public.promo_codes (id, tenant_id)
);
CREATE INDEX promo_redemptions_code_idx ON public.promo_redemptions (promo_code_id);
CREATE INDEX promo_redemptions_tenant_idx ON public.promo_redemptions (tenant_id);

CREATE TABLE public.promo_redemption_lines (
  redemption_id   uuid NOT NULL REFERENCES public.promo_redemptions(id) ON DELETE CASCADE,
  class_id        uuid NOT NULL REFERENCES public.classes(id),
  discount_amount integer NOT NULL CHECK (discount_amount >= 0),
  PRIMARY KEY (redemption_id, class_id)
);
CREATE INDEX promo_redemption_lines_class_idx ON public.promo_redemption_lines (class_id);

-- ── 6. Access ───────────────────────────────────────────────────────────────
ALTER TABLE public.promo_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.promo_redemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.promo_redemption_lines ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.promo_codes, public.promo_redemptions, public.promo_redemption_lines
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.promo_codes TO authenticated, service_role;
GRANT SELECT ON public.promo_redemptions, public.promo_redemption_lines TO authenticated, service_role;

CREATE POLICY promo_codes_select ON public.promo_codes FOR SELECT TO authenticated
  USING (tenant_id = public.get_my_tenant_id()
         AND public.get_my_role() IN ('owner', 'admin', 'staff', 'superadmin'));
CREATE POLICY promo_codes_insert ON public.promo_codes FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_my_tenant_id() AND public.get_my_role() = 'owner');
CREATE POLICY promo_codes_update ON public.promo_codes FOR UPDATE TO authenticated
  USING (tenant_id = public.get_my_tenant_id() AND public.get_my_role() = 'owner')
  WITH CHECK (tenant_id = public.get_my_tenant_id() AND public.get_my_role() = 'owner');
CREATE POLICY promo_codes_delete ON public.promo_codes FOR DELETE TO authenticated
  USING (tenant_id = public.get_my_tenant_id() AND public.get_my_role() = 'owner');

CREATE POLICY promo_redemptions_select ON public.promo_redemptions FOR SELECT TO authenticated
  USING (tenant_id = public.get_my_tenant_id()
         AND public.get_my_role() IN ('owner', 'admin', 'staff', 'superadmin'));
CREATE POLICY promo_redemption_lines_select ON public.promo_redemption_lines FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.promo_redemptions r WHERE r.id = redemption_id));

-- ── 7. apply_promo_code ─────────────────────────────────────────────────────
-- Lock order everywhere: the order row, then the code row.
-- outcome: applied | not_found | not_payable | locked | disabled | invalid |
--          ended | used_up | not_applicable
CREATE FUNCTION public.apply_promo_code(p_enrollment_id uuid, p_tenant_id uuid, p_code text)
RETURNS TABLE (outcome text, code text, ticket_subtotal integer, discount_amount integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order      public.enrollments%ROWTYPE;
  v_code       public.promo_codes%ROWTYPE;
  v_enabled_at timestamptz;
  v_subtotal   bigint;
  v_eligible   bigint;
  v_lines      integer;
  v_discount   bigint;
  v_id         uuid;
BEGIN
  SELECT * INTO v_order FROM public.enrollments e
   WHERE e.id = p_enrollment_id AND e.tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::integer, NULL::integer; RETURN;
  END IF;
  IF v_order.price_locked_at IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.payments p WHERE p.enrollment_id = p_enrollment_id) THEN
    RETURN QUERY SELECT 'locked'::text, NULL::text, NULL::integer, NULL::integer; RETURN;
  END IF;
  IF v_order.status::text <> 'pending_payment' THEN
    RETURN QUERY SELECT 'not_payable'::text, NULL::text, NULL::integer, NULL::integer; RETURN;
  END IF;

  SELECT s.enabled_at INTO v_enabled_at FROM public.promo_settings s;
  IF v_enabled_at IS NULL OR v_order.enrolled_at < v_enabled_at THEN
    RETURN QUERY SELECT 'disabled'::text, NULL::text, NULL::integer, NULL::integer; RETURN;
  END IF;

  SELECT * INTO v_code FROM public.promo_codes c
   WHERE c.tenant_id = p_tenant_id AND c.code = upper(btrim(p_code)) FOR UPDATE;
  IF NOT FOUND OR NOT v_code.is_active
     OR (v_code.starts_at IS NOT NULL AND now() < v_code.starts_at) THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::text, NULL::integer, NULL::integer; RETURN;
  END IF;

  -- The order's lines, as the app prices them: cart lines carry their own
  -- price, a single-type order reads the ticket type.
  WITH lines AS (
    SELECT i.class_id, i.fee_amount::bigint * i.quantity AS amount
      FROM public.enrollment_items i WHERE i.enrollment_id = p_enrollment_id
    UNION ALL
    SELECT c.id, c.fee_amount::bigint * coalesce(v_order.quantity, 1)
      FROM public.classes c
     WHERE c.id = v_order.class_id
       AND NOT EXISTS (SELECT 1 FROM public.enrollment_items i WHERE i.enrollment_id = p_enrollment_id)
  )
  SELECT coalesce(sum(l.amount), 0),
         coalesce(sum(l.amount) FILTER (WHERE v_code.intake_id IS NULL OR c.intake_id = v_code.intake_id), 0),
         count(*) FILTER (WHERE v_code.intake_id IS NULL OR c.intake_id = v_code.intake_id)
    INTO v_subtotal, v_eligible, v_lines
    FROM lines l JOIN public.classes c ON c.id = l.class_id;

  IF v_lines = 0 THEN   -- a code for another event
    RETURN QUERY SELECT 'invalid'::text, NULL::text, NULL::integer, NULL::integer; RETURN;
  END IF;
  IF v_code.ends_at IS NOT NULL AND now() >= v_code.ends_at THEN
    RETURN QUERY SELECT 'ended'::text, NULL::text, NULL::integer, NULL::integer; RETURN;
  END IF;

  -- Counted after the code row is locked, so two buyers cannot both take the
  -- last use. Rejected (which includes expired) and archived orders do not count.
  IF v_code.max_uses IS NOT NULL AND (
       SELECT count(*) FROM public.promo_redemptions r
         JOIN public.enrollments e ON e.id = r.enrollment_id
        WHERE r.promo_code_id = v_code.id
          AND r.enrollment_id <> p_enrollment_id
          AND e.status::text <> 'rejected'
          AND e.internal_test_at IS NULL) >= v_code.max_uses THEN
    RETURN QUERY SELECT 'used_up'::text, NULL::text, NULL::integer, NULL::integer; RETURN;
  END IF;

  v_discount := CASE v_code.discount_type
    WHEN 'percent' THEN (v_eligible * v_code.discount_value) / 100   -- rounds down
    ELSE v_code.discount_value END;
  IF v_discount <= 0 OR v_discount >= v_eligible THEN
    RETURN QUERY SELECT 'not_applicable'::text, NULL::text, NULL::integer, NULL::integer; RETURN;
  END IF;

  DELETE FROM public.promo_redemptions r WHERE r.enrollment_id = p_enrollment_id;
  INSERT INTO public.promo_redemptions
    (tenant_id, enrollment_id, promo_code_id, code, discount_type, discount_value, ticket_subtotal, discount_amount)
  VALUES (p_tenant_id, p_enrollment_id, v_code.id, v_code.code, v_code.discount_type, v_code.discount_value,
          v_subtotal::integer, v_discount::integer)
  RETURNING id INTO v_id;

  -- Split in proportion to price; leftover units go to the largest remainders,
  -- then by class_id.
  INSERT INTO public.promo_redemption_lines (redemption_id, class_id, discount_amount)
  WITH lines AS (
    SELECT i.class_id, i.fee_amount::bigint * i.quantity AS amount
      FROM public.enrollment_items i WHERE i.enrollment_id = p_enrollment_id
    UNION ALL
    SELECT c.id, c.fee_amount::bigint * coalesce(v_order.quantity, 1)
      FROM public.classes c
     WHERE c.id = v_order.class_id
       AND NOT EXISTS (SELECT 1 FROM public.enrollment_items i WHERE i.enrollment_id = p_enrollment_id)
  ), eligible AS (
    SELECT l.class_id, sum(l.amount)::bigint AS amount
      FROM lines l JOIN public.classes c ON c.id = l.class_id
     WHERE v_code.intake_id IS NULL OR c.intake_id = v_code.intake_id
     GROUP BY l.class_id
  ), shares AS (
    SELECT e.class_id, (v_discount * e.amount) / v_eligible AS base,
           row_number() OVER (ORDER BY (v_discount * e.amount) % v_eligible DESC, e.class_id) AS rank
      FROM eligible e
  )
  SELECT v_id, s.class_id,
         (s.base + CASE WHEN s.rank <= v_discount - (SELECT sum(x.base) FROM shares x) THEN 1 ELSE 0 END)::integer
    FROM shares s;

  UPDATE public.promo_codes c SET first_applied_at = now()
   WHERE c.id = v_code.id AND c.first_applied_at IS NULL;

  RETURN QUERY SELECT 'applied'::text, v_code.code, v_subtotal::integer, v_discount::integer;
END;
$$;

-- ── 8. remove_promo_code ────────────────────────────────────────────────────
-- outcome: removed | not_found | not_payable | locked. Works with promo codes
-- off, and is 'removed' when there was nothing to remove.
CREATE FUNCTION public.remove_promo_code(p_enrollment_id uuid, p_tenant_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.enrollments%ROWTYPE;
BEGIN
  SELECT * INTO v_order FROM public.enrollments e
   WHERE e.id = p_enrollment_id AND e.tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF v_order.price_locked_at IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.payments p WHERE p.enrollment_id = p_enrollment_id) THEN
    RETURN 'locked';
  END IF;
  IF v_order.status::text <> 'pending_payment' THEN RETURN 'not_payable'; END IF;
  DELETE FROM public.promo_redemptions r WHERE r.enrollment_id = p_enrollment_id;
  RETURN 'removed';
END;
$$;

-- ── 9. lock_order_price ─────────────────────────────────────────────────────
-- Called by every payment route BEFORE a provider call or a payment row.
-- outcome: locked | already_locked | not_covered | missing_snapshot |
--          quote_unavailable | quote_changed | price_changed | not_payable | not_found
-- A null p_subtotal, p_discount or p_fee means the app could not read it.
CREATE FUNCTION public.lock_order_price(
  p_enrollment_id uuid, p_tenant_id uuid,
  p_subtotal integer, p_discount integer, p_fee integer, p_expected_total integer DEFAULT NULL)
RETURNS TABLE (outcome text, ticket_subtotal integer, discount integer, platform_fee integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order      public.enrollments%ROWTYPE;
  v_held       public.promo_redemptions%ROWTYPE;
  v_has_code   boolean;
  v_enabled_at timestamptz;
  v_discount   integer;
BEGIN
  SELECT * INTO v_order FROM public.enrollments e
   WHERE e.id = p_enrollment_id AND e.tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::integer, NULL::integer, NULL::integer; RETURN;
  END IF;
  IF v_order.status::text NOT IN ('pending_payment', 'partial_payment') THEN
    RETURN QUERY SELECT 'not_payable'::text, NULL::integer, NULL::integer, NULL::integer; RETURN;
  END IF;

  IF v_order.price_locked_at IS NOT NULL THEN
    RETURN QUERY SELECT 'already_locked'::text, v_order.locked_ticket_subtotal,
                        v_order.locked_discount, v_order.locked_platform_fee;
    RETURN;
  END IF;

  SELECT * INTO v_held FROM public.promo_redemptions r WHERE r.enrollment_id = p_enrollment_id;
  v_has_code := FOUND;
  SELECT s.enabled_at INTO v_enabled_at FROM public.promo_settings s;
  IF NOT v_has_code AND (v_enabled_at IS NULL OR v_order.enrolled_at < v_enabled_at) THEN
    RETURN QUERY SELECT 'not_covered'::text, NULL::integer, NULL::integer, NULL::integer; RETURN;
  END IF;

  -- Impossible while every route locks first: a new route forgot to.
  IF EXISTS (SELECT 1 FROM public.payments p WHERE p.enrollment_id = p_enrollment_id) THEN
    RETURN QUERY SELECT 'missing_snapshot'::text, NULL::integer, NULL::integer, NULL::integer; RETURN;
  END IF;
  IF p_subtotal IS NULL OR p_discount IS NULL OR p_fee IS NULL THEN
    RETURN QUERY SELECT 'quote_unavailable'::text, NULL::integer, NULL::integer, NULL::integer; RETURN;
  END IF;

  v_discount := CASE WHEN v_has_code THEN v_held.discount_amount ELSE 0 END;
  IF p_discount <> v_discount THEN
    RETURN QUERY SELECT 'quote_changed'::text, p_subtotal, v_discount, p_fee; RETURN;
  END IF;
  IF v_has_code AND p_subtotal <> v_held.ticket_subtotal THEN
    RETURN QUERY SELECT 'price_changed'::text, p_subtotal, v_discount, p_fee; RETURN;
  END IF;
  IF p_expected_total IS NOT NULL AND p_expected_total <> p_subtotal - v_discount + p_fee THEN
    RETURN QUERY SELECT 'quote_changed'::text, p_subtotal, v_discount, p_fee; RETURN;
  END IF;

  UPDATE public.enrollments e
     SET price_locked_at = now(), locked_ticket_subtotal = p_subtotal,
         locked_discount = v_discount, locked_platform_fee = p_fee
   WHERE e.id = p_enrollment_id;
  RETURN QUERY SELECT 'locked'::text, p_subtotal, v_discount, p_fee;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_promo_code(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.remove_promo_code(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.lock_order_price(uuid, uuid, integer, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_promo_code(uuid, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.remove_promo_code(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.lock_order_price(uuid, uuid, integer, integer, integer, integer) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
````

Create `supabase/rollbacks/20261225120000_promo_codes.down.sql`:

````sql
-- Rollback of 20261225120000_promo_codes.sql.
--
-- ONLY before promo codes are first turned on, and only after the code that
-- calls lock_order_price is gone: without the function no payment can start.
-- The normal way back is the switch: promo_settings.enabled_at = null.

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.promo_redemptions)
     OR EXISTS (SELECT 1 FROM public.enrollments WHERE price_locked_at IS NOT NULL) THEN
    RAISE EXCEPTION 'orders hold discounts or saved prices; this rollback would lose them';
  END IF;
END;
$$;

DROP FUNCTION public.lock_order_price(uuid, uuid, integer, integer, integer, integer);
DROP FUNCTION public.remove_promo_code(uuid, uuid);
DROP FUNCTION public.apply_promo_code(uuid, uuid, text);
DROP TABLE public.promo_redemption_lines;
DROP TABLE public.promo_redemptions;
DROP TABLE public.promo_codes;
DROP FUNCTION public.guard_promo_code();
DROP TABLE public.promo_settings;
DROP TRIGGER trg_enrollments_guard_price_lock ON public.enrollments;
DROP FUNCTION public.guard_enrollment_price_lock();
ALTER TABLE public.enrollments
  DROP CONSTRAINT enrollments_price_lock_complete,
  DROP COLUMN price_locked_at,
  DROP COLUMN locked_ticket_subtotal,
  DROP COLUMN locked_discount,
  DROP COLUMN locked_platform_fee,
  DROP CONSTRAINT enrollments_id_tenant_uniq;

NOTIFY pgrst, 'reload schema';

COMMIT;
````


- [ ] **Step 4: Apply it to the local stack and run the tests**

```bash
npx supabase migration up --local
npm run test:db -- promo-codes
```

Expected: 31 passed

- [ ] **Step 5: Try the rollback, then apply the migration again**

Run the rollback file in `psql` against the local database, then the migration file, then the tests again.

Expected: no errors, 31 passed

- [ ] **Step 6: Commit**

```bash
git add supabase src/__tests__/db/promo-codes.db.test.ts
git commit -m "feat(promo): tables, code functions and the saved order price"
```

---

### Task 2: The discount in the shared totals

**Files:**

- Create: `src/server/payments/orderAmounts.ts`
- Modify: `src/server/payments/platformFee.ts`
- Create: `src/__tests__/payments/orderAmounts.test.ts`
- Test: `src/__tests__/payments/platformFeePacks.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `src/__tests__/payments/orderAmounts.test.ts`:

````ts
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
````

Modify `src/__tests__/payments/platformFeePacks.test.ts`:

````diff
diff --git a/src/__tests__/payments/platformFeePacks.test.ts b/src/__tests__/payments/platformFeePacks.test.ts
index 8f7c85f..ac9afe2 100644
--- a/src/__tests__/payments/platformFeePacks.test.ts
+++ b/src/__tests__/payments/platformFeePacks.test.ts
@@ -39,7 +39,7 @@ describe("admissionCount", () => {
 describe("computeOrderTotal with packs", () => {
   it("charges the per_ticket fee per admission, not per pack", () => {
     const order = computeOrderTotal([{ fee_amount: 125000, quantity: 1, pack_size: 3 }], perTicket);
-    expect(order).toEqual({ ticketSubtotal: 125000, platformFee: 3000, ticketCount: 3, total: 128000 });
+    expect(order).toEqual({ ticketSubtotal: 125000, discount: 0, platformFee: 3000, ticketCount: 3, total: 128000 });
   });
 
   it("leaves per_transaction unaffected", () => {
````


- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/__tests__/payments/orderAmounts.test.ts src/__tests__/payments/platformFeePacks.test.ts`

Expected: FAIL. `orderAmounts` can't be imported, and one total has no `discount`.

- [ ] **Step 3: Implement**

Create `src/server/payments/orderAmounts.ts`:

````ts
import {
  displayTotals,
  reconcileLineItems,
  type GatewayLineItem,
  type OrderPaymentRow,
} from "@/server/payments/platformFee";

// ─── What an order costs, once discounts and saved prices exist ─────────────
//
// Pure, so pages, routes and emails can share it. A locked order answers from
// its saved price only: later edits to ticket prices or fee settings must not
// change what the buyer already agreed to.

type Redemption = { code: string; discount_amount: number };

/** The columns every reader selects. PostgREST may embed one row or a list. */
export type OrderPriceRow = {
  price_locked_at?: string | null;
  locked_ticket_subtotal?: number | null;
  locked_discount?: number | null;
  locked_platform_fee?: number | null;
  promo_redemptions?: Redemption | Redemption[] | null;
};

export const ORDER_PRICE_COLUMNS =
  "price_locked_at, locked_ticket_subtotal, locked_discount, locked_platform_fee, promo_redemptions(code, discount_amount)";

export type OrderAmounts = {
  /** Before the discount. */
  ticketSubtotal: number;
  discount: number;
  /** Tickets after the discount, without the fee. */
  netTickets: number;
  platformFee: number;
  total: number;
  promoCode: string | null;
  locked: boolean;
};

export function heldRedemption(row: OrderPriceRow): Redemption | null {
  const held = row.promo_redemptions;
  return (Array.isArray(held) ? held[0] : held) ?? null;
}

export function orderAmounts(
  row: OrderPriceRow,
  live: { ticketSubtotal: number; feeIfUnpaid: number },
  orderPayment: OrderPaymentRow | null = null,
): OrderAmounts {
  const held = heldRedemption(row);
  const promoCode = held?.code ?? null;

  if (row.price_locked_at) {
    const ticketSubtotal = row.locked_ticket_subtotal ?? 0;
    const discount = row.locked_discount ?? 0;
    const platformFee = row.locked_platform_fee ?? 0;
    const netTickets = ticketSubtotal - discount;
    return { ticketSubtotal, discount, netTickets, platformFee, total: netTickets + platformFee, promoCode, locked: true };
  }

  const discount = Math.min(held?.discount_amount ?? 0, live.ticketSubtotal);
  const { platformFee, total } = displayTotals(live.ticketSubtotal, orderPayment, live.feeIfUnpaid, discount);
  return {
    ticketSubtotal: live.ticketSubtotal,
    discount,
    netTickets: live.ticketSubtotal - discount,
    platformFee,
    total,
    promoCode,
    locked: false,
  };
}

/** The lines a gateway is sent. They always add up to `charge`. */
export function linesForCharge(
  ticketLines: GatewayLineItem[],
  price: {
    ticketSubtotal: number;
    discount: number;
    platformFee: number;
    promoCode: string | null;
    charge: number;
    isRemainder: boolean;
  },
  balanceLabel = "Remaining balance",
): GatewayLineItem[] {
  if (price.isRemainder) return [{ name: balanceLabel, amount: price.charge, quantity: 1 }];

  const net = price.ticketSubtotal - price.discount;
  const tickets =
    price.discount > 0
      ? [{
          name: price.promoCode ? `Tickets (promo ${price.promoCode})` : "Tickets (discounted)",
          amount: net,
          quantity: 1,
        }]
      : reconcileLineItems(ticketLines, net, "Tickets");

  return price.platformFee > 0
    ? [...tickets, { name: "Online platform fee", amount: price.platformFee, quantity: 1 }]
    : tickets;
}
````

Modify `src/server/payments/platformFee.ts`:

````diff
diff --git a/src/server/payments/platformFee.ts b/src/server/payments/platformFee.ts
index fc84986..3eddd84 100644
--- a/src/server/payments/platformFee.ts
+++ b/src/server/payments/platformFee.ts
@@ -44,8 +44,10 @@ export function admissionCount(items: OrderItem[]): number {
 }
 
 export type OrderTotal = {
-  /** Tickets alone. */
+  /** Tickets alone, before any discount. */
   ticketSubtotal: number;
+  /** The promo discount, already taken off `total`. */
+  discount: number;
   /** The platform fee, already included in `total`. */
   platformFee: number;
   /** What the payer is asked for, and what the gateway is sent. */
@@ -91,11 +93,14 @@ export function computePlatformFee(
  *
  * `alreadyPaid` covers the partial-payment top-up: the fee was charged on the
  * first payment, so the remainder must not carry it a second time.
+ *
+ * `discount` never changes the fee: that is charged for the tickets sold.
  */
 export function computeOrderTotal(
   items: OrderItem[],
   tenant: PlatformFeeConfig,
   alreadyPaid = 0,
+  discount = 0,
 ): OrderTotal {
   const ticketSubtotal = items.reduce(
     (sum, item) => sum + item.fee_amount * item.quantity,
@@ -108,15 +113,16 @@ export function computeOrderTotal(
 
   return {
     ticketSubtotal,
+    discount,
     platformFee,
     ticketCount,
-    total: ticketSubtotal + platformFee - alreadyPaid,
+    total: ticketSubtotal - discount + platformFee - alreadyPaid,
   };
 }
 
 // ─── Resolving an order total from an enrollment ────────────────────────────
 
-type EnrollmentLike = {
+export type EnrollmentLike = {
   tenant_id: string;
   quantity?: number | null;
   classes?: { id?: string; fee_amount: number } | null;
@@ -142,6 +148,7 @@ export async function attachPackSizes<T extends OrderItem & { class_id?: string
   supabase: FeeQueryClient,
   items: T[],
   tenant: PlatformFeeConfig & { platform_fee_mode?: string | null },
+  onUnread?: () => void,
 ): Promise<T[]> {
   if (tenant.platform_fee_mode !== "per_ticket") return items;
   const ids = Array.from(new Set(items.map((i) => i.class_id).filter((id): id is string => !!id)));
@@ -158,6 +165,7 @@ export async function attachPackSizes<T extends OrderItem & { class_id?: string
     return items.map((i) => (i.class_id ? { ...i, pack_size: sizes.get(i.class_id) ?? 1 } : i));
   } catch (err) {
     console.error("[platform-fee] pack_size lookup failed; counting one ticket per unit:", err);
+    onUnread?.();
     return items;
   }
 }
@@ -175,7 +183,7 @@ type FeeQueryClient = { from: (table: string) => unknown };
 type TenantQuery = {
   select: (cols: string) => {
     eq: (col: string, val: string) => {
-      maybeSingle: () => PromiseLike<{ data: unknown }>;
+      maybeSingle: () => PromiseLike<{ data: unknown; error?: unknown }>;
     };
   };
 };
@@ -188,12 +196,15 @@ type TenantQuery = {
  * here is what keeps a fee from being silently omitted by whichever route the
  * tenant happens to use — an omission that surfaces as amount_mismatch after
  * the payer has been charged.
+ *
+ * `feeReadable` is false when the fee settings or pack sizes could not be
+ * read, so `platformFee` is a fallback. A price must not be SAVED from one.
  */
 export async function resolveOrderTotal(
   supabase: FeeQueryClient,
   enrollment: EnrollmentLike,
-  alreadyPaid = 0,
-): Promise<OrderTotal> {
+  opts: { discount?: number; /** Already read by the caller. */ tenant?: PlatformFeeConfig } = {},
+): Promise<OrderTotal & { feeReadable: boolean }> {
   const items: (OrderItem & { class_id?: string })[] =
     enrollment.enrollment_items && enrollment.enrollment_items.length > 0
       ? enrollment.enrollment_items.map((i) => ({
@@ -212,18 +223,22 @@ export async function resolveOrderTotal(
   // A tenant row that cannot be read must not invent a fee: charging one we
   // are unsure of is worse than charging none, and the failure would only be
   // visible as amount_mismatch after the payer had been debited.
-  let config: PlatformFeeConfig = {};
-  try {
-    const { data } = await (supabase.from("tenants") as TenantQuery)
+  let config: PlatformFeeConfig = opts.tenant ?? {};
+  let feeReadable = true;
+  if (!opts.tenant) try {
+    const { data, error } = await (supabase.from("tenants") as TenantQuery)
       .select("payment_mode, platform_fee_mode, platform_fee_amount")
       .eq("id", enrollment.tenant_id)
       .maybeSingle();
-    if (data) config = data as PlatformFeeConfig;
+    if (error || !data) throw error ?? new Error("no tenant row");
+    config = data as PlatformFeeConfig;
   } catch (err) {
+    feeReadable = false;
     console.error("[platform-fee] tenant lookup failed; charging no fee:", err);
   }
 
-  return computeOrderTotal(await attachPackSizes(supabase, items, config), config, alreadyPaid);
+  const sized = await attachPackSizes(supabase, items, config, () => { feeReadable = false; });
+  return { ...computeOrderTotal(sized, config, 0, opts.discount ?? 0), feeReadable };
 }
 
 // ─── What a completed order reports ─────────────────────────────────────────
@@ -243,10 +258,12 @@ export function displayTotals(
   ticketSubtotal: number,
   orderPayment: OrderPaymentRow | null,
   feeIfUnpaid: number,
+  discount = 0,
 ): { platformFee: number; total: number } {
   const chargedAmount = orderPayment?.amount ?? null;
+  const netTickets = ticketSubtotal - discount;
 
-  // An order total can never be less than the tickets it contains. A smaller
+  // An order total can never be less than its tickets after the discount. A smaller
   // figure is a REMAINDER, not a total — a partial-payment top-up row, whose
   // amount is the balance left over and whose platform_fee is 0 because the fee
   // stayed on the row that quoted the order.
@@ -257,10 +274,10 @@ export function displayTotals(
   // the top-up. Reporting its amount would tell a customer their 1,000 order
   // cost 600. Rejecting anything below the subtotal makes the answer
   // independent of which row is found, and of the order rows come back in.
-  const isOrderTotal = chargedAmount !== null && chargedAmount >= ticketSubtotal;
+  const isOrderTotal = chargedAmount !== null && chargedAmount >= netTickets;
 
   if (!isOrderTotal) {
-    return { platformFee: feeIfUnpaid, total: ticketSubtotal + feeIfUnpaid };
+    return { platformFee: feeIfUnpaid, total: netTickets + feeIfUnpaid };
   }
 
   const recorded = Math.max(0, Math.trunc(orderPayment?.platform_fee ?? 0));
@@ -270,7 +287,7 @@ export function displayTotals(
   // displayed lines summing to the total instead of overstating the tickets.
   // It cannot misfire on a genuinely fee-free row: there the difference is 0.
   return {
-    platformFee: recorded > 0 ? recorded : chargedAmount - ticketSubtotal,
+    platformFee: recorded > 0 ? recorded : chargedAmount - netTickets,
     total: chargedAmount,
   };
 }
````


- [ ] **Step 4: Run the payment tests and type-check**

Run: `npx vitest run src/__tests__/payments` then `npx tsc --noEmit`

Expected: both exit 0

- [ ] **Step 5: Commit**

```bash
git add src/server/payments src/__tests__/payments
git commit -m "feat(promo): take the discount off in the shared order totals"
```

---

### Task 3: One price for every payment route

**Files:**

- Create: `src/server/payments/orderPrice.ts`
- Create: `src/__tests__/helpers/orderPrice.ts`
- Create: `src/__tests__/payments/orderPrice.test.ts`

The Burmese texts here are drafts. A native speaker reviews them before release.

- [ ] **Step 1: Write the failing test and the shared mock**

Create `src/__tests__/helpers/orderPrice.ts`:

````ts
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
````

Create `src/__tests__/payments/orderPrice.test.ts`:

````ts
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
});

describe("readExpectedTotal", () => {
  it.each([[undefined, undefined], [null, undefined], [0, 0], [19_000, 19_000], ["19000", 19_000]])(
    "reads %s", (input, out) => expect(readExpectedTotal(input)).toBe(out));
  it.each([-1, 1.5, "abc", "", "1e3", {}, 3_000_000_000])("refuses %s", (input) =>
    expect((readExpectedTotal(input) as NextResponse).status).toBe(400));
});
````


- [ ] **Step 2: Run it and see it fail**

Run: `npx vitest run src/__tests__/payments/orderPrice.test.ts`

Expected: FAIL. `@/server/payments/orderPrice` can't be found.

- [ ] **Step 3: Implement**

Create `src/server/payments/orderPrice.ts`:

````ts
import { NextResponse } from "next/server";
import type { createAdminClient } from "@/lib/supabase/admin";
import {
  loadPartialPayment,
  noBalanceRemaining,
  partialHistoryUnavailable,
} from "@/server/payments/partialPayment";
import { resolveOrderTotal, type EnrollmentLike, type PlatformFeeConfig } from "@/server/payments/platformFee";
import { ORDER_PRICE_COLUMNS, orderAmounts, type OrderAmounts, type OrderPriceRow } from "@/server/payments/orderAmounts";

// ─── The price a payment route charges ──────────────────────────────────────
//
// Every payment route calls priceForPayment BEFORE it calls a provider or saves
// a payment row. It works out the price, saves it on the order through
// lock_order_price, and returns what to charge. Design section 5.

type Admin = ReturnType<typeof createAdminClient>;

export type PaymentPrice = {
  ticketSubtotal: number;
  discount: number;
  /** The whole order's fee. */
  platformFee: number;
  /** The whole order: ticketSubtotal - discount + platformFee. */
  total: number;
  promoCode: string | null;
  /** What this payment asks for: the total, or the remaining balance. */
  charge: number;
  /** The fee this payment's row records. A remaining balance records none. */
  recordedFee: number;
  isRemainder: boolean;
};

type LockRow = {
  outcome: string;
  ticket_subtotal: number | null;
  discount: number | null;
  platform_fee: number | null;
};

type Options = {
  expectedTotal?: number;
  /** Tenant fee settings the route already read; saves a second query. */
  tenant?: PlatformFeeConfig;
  /**
   * "receipt" is a bank transfer the buyer may already have made, so a missing
   * balance or history never refuses it.
   */
  mode?: "gateway" | "receipt";
  /** Refuses an amount the provider can't take. Runs before the price is saved. */
  refuse?: (charge: number) => NextResponse | null;
};

const MAX_INT = 2_147_483_647;

/** The total the buyer was shown. Undefined when the page did not send one. */
export function readExpectedTotal(value: unknown): number | undefined | NextResponse {
  if (value === undefined || value === null) return undefined;
  const n = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= MAX_INT) return n;
  return NextResponse.json(
    { error: "Bad Request", message: "expected_total must be a whole number." },
    { status: 400 },
  );
}

const retryable = () =>
  NextResponse.json(
    { error: "Service Unavailable", message: "We could not confirm the price just now. Please try again." },
    { status: 503 },
  );

const CHANGED = {
  total_changed: {
    message: "The total has changed. Please check the new amount and try again.",
    message_mm: "စုစုပေါင်း ပမာဏ ပြောင်းလဲသွားပါသည်။ ပမာဏအသစ်ကို စစ်ဆေးပြီး ထပ်မံကြိုးစားပါ။",
  },
  price_changed: {
    message: "The ticket price has changed. Please apply your promo code again.",
    message_mm: "လက်မှတ်ဈေးနှုန်း ပြောင်းလဲသွားပါသည်။ ပရိုမိုကုဒ်ကို ထပ်မံထည့်သွင်းပါ။",
  },
} as const;

function changed(code: keyof typeof CHANGED, p: { ticketSubtotal: number; discount: number; platformFee: number }, due?: number) {
  const total = p.ticketSubtotal - p.discount + p.platformFee;
  return NextResponse.json(
    {
      error: "Conflict",
      code,
      ...CHANGED[code],
      ticket_subtotal: p.ticketSubtotal,
      discount_amount: p.discount,
      platform_fee: p.platformFee,
      total_amount: total,
      amount_due: due ?? total,
    },
    { status: 409 },
  );
}

async function loadHeldCode(supabase: Admin, enrollmentId: string) {
  try {
    const { data, error } = (await supabase
      .from("promo_redemptions" as never)
      .select("code, discount_amount")
      .eq("enrollment_id", enrollmentId)
      .maybeSingle()) as unknown as {
      data: { code: string; discount_amount: number } | null;
      error: { message: string } | null;
    };
    if (error) throw new Error(error.message);
    return { readable: true, code: data?.code ?? null, discount: data?.discount_amount ?? 0 };
  } catch (err) {
    console.error(`[order-price] discount lookup failed for ${enrollmentId}:`, err instanceof Error ? err.message : err);
    return { readable: false, code: null, discount: 0 };
  }
}

export async function priceForPayment(
  supabase: Admin,
  enrollment: EnrollmentLike & { id: string; status: string },
  opts: Options = {},
): Promise<PaymentPrice | NextResponse> {
  const receipt = opts.mode === "receipt";

  if (!enrollment.classes && !enrollment.enrollment_items?.length) {
    return NextResponse.json(
      { error: "Internal Server Error", message: "Class data not found." },
      { status: 500 },
    );
  }

  // A part-paid order owes the saved balance, never a figure worked out again.
  let remaining: number | null = null;
  if (enrollment.status === "partial_payment") {
    const partial = await loadPartialPayment(supabase, enrollment.id);
    if (!partial && !receipt) return partialHistoryUnavailable();
    remaining = partial?.remaining ?? null;
    if (remaining !== null && remaining <= 0) {
      if (!receipt) return noBalanceRemaining();
      remaining = null;
    }
  }

  const held = await loadHeldCode(supabase, enrollment.id);
  const quote = await resolveOrderTotal(supabase, enrollment, { discount: held.discount, tenant: opts.tenant });

  const early = opts.refuse?.(remaining ?? quote.total);
  if (early) return early;

  const { data, error } = (await supabase.rpc("lock_order_price", {
    p_enrollment_id: enrollment.id,
    p_tenant_id: enrollment.tenant_id,
    p_subtotal: quote.ticketSubtotal,
    p_discount: held.readable ? held.discount : null,
    p_fee: quote.feeReadable ? quote.platformFee : null,
    p_expected_total: opts.expectedTotal ?? null,
    // `as never`: absent from the generated types, like the other payment RPCs.
  } as never)) as unknown as { data: LockRow[] | null; error: { message: string } | null };

  const row = data?.[0];
  if (error || !row) {
    console.error(`[order-price] lock failed for ${enrollment.id}: ${error?.message ?? "no row"}`);
    return retryable();
  }

  const figures = {
    ticketSubtotal: row.ticket_subtotal ?? quote.ticketSubtotal,
    discount: row.discount ?? 0,
    platformFee: row.platform_fee ?? 0,
  };
  let covered = true;

  switch (row.outcome) {
    case "locked":
    case "already_locked":
      break;
    case "not_covered":
      // Priced exactly as before promo codes existed. Such an order holds no code.
      covered = false;
      figures.platformFee = quote.platformFee;
      break;
    case "quote_changed":
      return changed("total_changed", figures);
    case "price_changed":
      return changed("price_changed", figures);
    case "not_payable":
      return NextResponse.json(
        { error: "Conflict", message: "This enrollment is not awaiting payment." },
        { status: 409 },
      );
    case "not_found":
      return NextResponse.json({ error: "Not Found", message: "Enrollment not found." }, { status: 404 });
    default:
      // quote_unavailable, missing_snapshot, or an outcome this code doesn't know.
      console.error(`[order-price] ${row.outcome} for ${enrollment.id}; no payment started`);
      return retryable();
  }

  const total = figures.ticketSubtotal - figures.discount + figures.platformFee;
  const charge = remaining ?? total;

  if (covered && opts.expectedTotal !== undefined && opts.expectedTotal !== charge) {
    return changed("total_changed", figures, charge);
  }
  const late = opts.refuse?.(charge);
  if (late) return late;

  return {
    ...figures,
    total,
    promoCode: held.code,
    charge,
    recordedFee: remaining === null ? figures.platformFee : 0,
    isRemainder: remaining !== null,
  };
}

/**
 * An order's ticket amounts for a message. A failed read falls back to the
 * figures the caller has: a message must not stop a payment being confirmed.
 */
export async function loadTicketAmounts(
  supabase: Admin,
  enrollmentId: string,
  liveSubtotal: number,
): Promise<OrderAmounts> {
  const live = { ticketSubtotal: liveSubtotal, feeIfUnpaid: 0 };
  try {
    const { data, error } = (await supabase
      .from("enrollments")
      .select(ORDER_PRICE_COLUMNS)
      .eq("id", enrollmentId)
      .maybeSingle()) as unknown as { data: OrderPriceRow | null; error: { message: string } | null };
    if (error) throw new Error(error.message);
    return orderAmounts(data ?? {}, live);
  } catch (err) {
    console.error(`[order-price] amounts lookup failed for ${enrollmentId}:`, err instanceof Error ? err.message : err);
    return orderAmounts({}, live);
  }
}
````


- [ ] **Step 4: Run the test and type-check**

Run: `npx vitest run src/__tests__/payments/orderPrice.test.ts` then `npx tsc --noEmit`

Expected: both exit 0

- [ ] **Step 5: Commit**

```bash
git add src/server/payments/orderPrice.ts src/__tests__
git commit -m "feat(promo): work out and save an order's price before payment"
```

---

### Task 4: The nine payment routes

**Files:**

- Modify: `src/app/api/public/payments/abank/route.ts`
- Modify: `src/app/api/public/payments/cbmmqr/route.ts`
- Modify: `src/app/api/public/payments/hitpay/route.ts`
- Modify: `src/app/api/public/payments/kbzpay/route.ts`
- Modify: `src/app/api/public/payments/mmpay/route.ts`
- Modify: `src/app/api/public/payments/paypay/route.ts`
- Modify: `src/app/api/public/payments/stripe/intent/route.ts`
- Modify: `src/app/api/public/payments/stripe/route.ts`
- Modify: `src/app/api/public/payments/upload/route.ts`
- Create: `src/__tests__/payments/lockedPrice.test.ts`
- Test: `src/__tests__/payments/callback-urls.test.ts`
- Test: `src/__tests__/payments/cbmmqr-create-route.test.ts`
- Test: `src/__tests__/payments/cbmmqr-network-failure.test.ts`
- Test: `src/__tests__/payments/hitpay-create.test.ts`
- Test: `src/__tests__/payments/hitpay-redirect.test.ts`
- Test: `src/__tests__/payments/kbzpay-create-route.test.ts`
- Test: `src/__tests__/payments/orderTotalCoverage.test.ts`
- Test: `src/__tests__/payments/partialPayment.test.ts`
- Test: `src/__tests__/payments/payment-creation-insert.test.ts`
- Test: `src/__tests__/payments/stripeCreation.test.ts`
- Test: `src/__tests__/payments/topUpCharge.test.ts`

Each route loses its own sum. `priceForPayment` runs before any provider call or payment row. The older route tests only gain a mock answer that says the order isn't covered, so they still check today's behaviour.

- [ ] **Step 1: Write the failing tests**

Create `src/__tests__/payments/lockedPrice.test.ts`:

````ts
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
````

Modify `src/__tests__/payments/callback-urls.test.ts`:

````diff
diff --git a/src/__tests__/payments/callback-urls.test.ts b/src/__tests__/payments/callback-urls.test.ts
index b672b16..f41ec5a 100644
--- a/src/__tests__/payments/callback-urls.test.ts
+++ b/src/__tests__/payments/callback-urls.test.ts
@@ -1,5 +1,6 @@
 import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
 import { NextRequest } from "next/server";
+import { withOrderPrice } from "../helpers/orderPrice";
 
 // Machine callbacks must never follow the inbound Host. On a tenant custom
 // domain that would aim settlement at a domain the client controls and could
@@ -11,7 +12,7 @@ import { NextRequest } from "next/server";
 
 const mockAdminFrom = vi.fn();
 vi.mock("@/lib/supabase/admin", () => ({
-  createAdminClient: () => ({ from: mockAdminFrom }),
+  createAdminClient: () => ({ from: mockAdminFrom, rpc: withOrderPrice() }),
 }));
 
 // Both routes call resolveTenantId() FIRST, before reading the body. Unmocked it
````

Modify `src/__tests__/payments/cbmmqr-create-route.test.ts`:

````diff
diff --git a/src/__tests__/payments/cbmmqr-create-route.test.ts b/src/__tests__/payments/cbmmqr-create-route.test.ts
index 5d08781..fe755f3 100644
--- a/src/__tests__/payments/cbmmqr-create-route.test.ts
+++ b/src/__tests__/payments/cbmmqr-create-route.test.ts
@@ -1,5 +1,6 @@
 import { describe, it, expect, vi, beforeEach } from "vitest";
 import { NextRequest } from "next/server";
+import { withOrderPrice } from "../helpers/orderPrice";
 
 // ─── POST /api/public/payments/cbmmqr ───────────────────────────────────────
 // Spec §5.1, §5.2, §8. Ordering and translation:
@@ -31,7 +32,7 @@ vi.mock("@/lib/api", () => ({ resolveTenantId: async () => "ten-1" }));
 
 const mockFrom = vi.fn();
 const mockRpc = vi.fn();
-vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: mockFrom, rpc: mockRpc }) }));
+vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: mockFrom, rpc: withOrderPrice(mockRpc) }) }));
 
 const mockCreate = vi.fn();
 vi.mock("@/lib/cbmmqr", async (importOriginal) => {
````

Modify `src/__tests__/payments/cbmmqr-network-failure.test.ts`:

````diff
diff --git a/src/__tests__/payments/cbmmqr-network-failure.test.ts b/src/__tests__/payments/cbmmqr-network-failure.test.ts
index 7442a5e..4c387ce 100644
--- a/src/__tests__/payments/cbmmqr-network-failure.test.ts
+++ b/src/__tests__/payments/cbmmqr-network-failure.test.ts
@@ -1,5 +1,6 @@
 import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
 import { NextRequest } from "next/server";
+import { withOrderPrice } from "../helpers/orderPrice";
 
 // ─── What a buyer gets when CB cannot be reached ────────────────────────────
 // The real route, client and resolver, pressed twice. Only CB's HTTP and the
@@ -113,7 +114,7 @@ const from = (table: string) => {
   }
   throw new Error(`unexpected table ${table}`);
 };
-vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from, rpc }) }));
+vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from, rpc: withOrderPrice(rpc) }) }));
 
 const { POST } = await import("@/app/api/public/payments/cbmmqr/route");
 const { __resetTokenCacheForTests } = await import("@/lib/cbmmqr");
````

Modify `src/__tests__/payments/hitpay-create.test.ts`:

````diff
diff --git a/src/__tests__/payments/hitpay-create.test.ts b/src/__tests__/payments/hitpay-create.test.ts
index 776180d..e9ceeae 100644
--- a/src/__tests__/payments/hitpay-create.test.ts
+++ b/src/__tests__/payments/hitpay-create.test.ts
@@ -1,12 +1,13 @@
 import { describe, it, expect, vi, beforeEach } from "vitest";
 import { NextRequest } from "next/server";
+import { withOrderPrice } from "../helpers/orderPrice";
 
 // ── Mocks ─────────────────────────────────────────────────────────────────
 
 const mockAdminFrom = vi.fn();
 
 vi.mock("@/lib/supabase/admin", () => ({
-  createAdminClient: () => ({ from: mockAdminFrom }),
+  createAdminClient: () => ({ from: mockAdminFrom, rpc: withOrderPrice() }),
 }));
 
 vi.mock("@/lib/api", () => ({
````

Modify `src/__tests__/payments/hitpay-redirect.test.ts`:

````diff
diff --git a/src/__tests__/payments/hitpay-redirect.test.ts b/src/__tests__/payments/hitpay-redirect.test.ts
index c60bae7..fc670ff 100644
--- a/src/__tests__/payments/hitpay-redirect.test.ts
+++ b/src/__tests__/payments/hitpay-redirect.test.ts
@@ -1,5 +1,6 @@
 import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
 import { NextRequest } from "next/server";
+import { withOrderPrice } from "../helpers/orderPrice";
 
 // Route-level wiring. redirect-allowlist.test.ts covers the decision as a pure
 // function; these prove the HANDLER consults it — that a future change cannot
@@ -8,7 +9,7 @@ import { NextRequest } from "next/server";
 
 const mockAdminFrom = vi.fn();
 vi.mock("@/lib/supabase/admin", () => ({
-  createAdminClient: () => ({ from: mockAdminFrom }),
+  createAdminClient: () => ({ from: mockAdminFrom, rpc: withOrderPrice() }),
 }));
 
 // The route calls resolveTenantId() FIRST, before reading the body. Unmocked it
````

Modify `src/__tests__/payments/kbzpay-create-route.test.ts`:

````diff
diff --git a/src/__tests__/payments/kbzpay-create-route.test.ts b/src/__tests__/payments/kbzpay-create-route.test.ts
index ae34626..7e567d3 100644
--- a/src/__tests__/payments/kbzpay-create-route.test.ts
+++ b/src/__tests__/payments/kbzpay-create-route.test.ts
@@ -1,5 +1,6 @@
 import { describe, it, expect, vi, beforeEach } from "vitest";
 import { NextRequest } from "next/server";
+import { withOrderPrice } from "../helpers/orderPrice";
 
 process.env.KBZPAY_BRAVE_APPID = "kptest0000000000000000000000000000";
 process.env.KBZPAY_BRAVE_MERCH_CODE = "70000000001";
@@ -40,7 +41,7 @@ vi.mock("@/lib/api", () => ({
 const mockFrom = vi.fn();
 const mockRpc = vi.fn();
 vi.mock("@/lib/supabase/admin", () => ({
-  createAdminClient: () => ({ from: mockFrom, rpc: mockRpc }),
+  createAdminClient: () => ({ from: mockFrom, rpc: withOrderPrice(mockRpc) }),
 }));
 
 const mockPrecreate = vi.fn();
````

Modify `src/__tests__/payments/orderTotalCoverage.test.ts`:

````diff
diff --git a/src/__tests__/payments/orderTotalCoverage.test.ts b/src/__tests__/payments/orderTotalCoverage.test.ts
index 4459adb..e95ff98 100644
--- a/src/__tests__/payments/orderTotalCoverage.test.ts
+++ b/src/__tests__/payments/orderTotalCoverage.test.ts
@@ -43,7 +43,7 @@ describe("payment route inventory", () => {
   // Guards the matcher: if it stopped finding routes, everything below would
   // pass vacuously.
   it("finds the routes that price an order", () => {
-    expect(pricingRoutes.length).toBeGreaterThanOrEqual(8);
+    expect(pricingRoutes.length).toBeGreaterThanOrEqual(9);
   });
 });
 
@@ -59,11 +59,27 @@ describe.each(pricingRoutes.map((f) => [rel(f), f] as const))("%s", (_label, fil
       return;
     }
 
-    expect(
-      src.includes("resolveOrderTotal") || src.includes("computeOrderTotal"),
-      `${rel(file)} prices an order without the shared calculator, so it can ` +
-        `disagree with what settlement expects`,
-    ).toBe(true);
+    expect(src, `${rel(file)} does not use priceForPayment, so it can disagree with settlement`)
+      .toContain("await priceForPayment(supabase, enrollment, {");
+    expect(src, `${rel(file)} multiplies fee_amount itself, which ignores the discount and the saved price`)
+      .not.toMatch(/fee_amount\s*\*|\*\s*[\w.!]*fee_amount/);
+  });
+
+  // The saved price is what makes a retry or another method ask for the same
+  // amount. A provider call or a payment row before it would not be covered.
+  it("saves the price before it starts a payment", () => {
+    if (file.includes("status")) return;
+    const locked = src.indexOf("await priceForPayment(");
+    const started = src.search(
+      /await claimSlot\(|\.insert\(|selectAttemptContext\(enrollment|\.(createOrder|createQR|createPaymentRequest)\(|mmpay\.pay/,
+    );
+    expect(started, `${rel(file)}: no payment start found; extend this pattern`).toBeGreaterThan(-1);
+    expect(locked).toBeLessThan(started);
+  });
+
+  it("passes on the total the buyer was shown", () => {
+    if (file.includes("status")) return;
+    expect(src).toMatch(/readExpectedTotal\((body\.expected_total|formData\.get\("expected_total"\))\)/);
   });
 
   // A route that records the amount but not its split does not fail loudly. It
````

Modify `src/__tests__/payments/partialPayment.test.ts`:

````diff
diff --git a/src/__tests__/payments/partialPayment.test.ts b/src/__tests__/payments/partialPayment.test.ts
index 72e8d85..58b8c64 100644
--- a/src/__tests__/payments/partialPayment.test.ts
+++ b/src/__tests__/payments/partialPayment.test.ts
@@ -53,7 +53,7 @@ describe("gateway routes", () => {
     "%s reads the whole payment history",
     (route) => {
       const source = readFileSync(join(process.cwd(), `src/app/api/public/payments/${route}/route.ts`), "utf8");
-      expect(source).toContain("loadPartialPayment(supabase, enrollment.id)");
+      expect(source).toMatch(/await priceForPayment\(supabase, enrollment, \{/);
       expect(source).not.toContain('.select("received_amount")');
     },
   );
````

Modify `src/__tests__/payments/payment-creation-insert.test.ts`:

````diff
diff --git a/src/__tests__/payments/payment-creation-insert.test.ts b/src/__tests__/payments/payment-creation-insert.test.ts
index 95c884a..72c42c5 100644
--- a/src/__tests__/payments/payment-creation-insert.test.ts
+++ b/src/__tests__/payments/payment-creation-insert.test.ts
@@ -1,5 +1,6 @@
 import { describe, it, expect, vi, beforeEach } from "vitest";
 import { NextRequest } from "next/server";
+import { withOrderPrice } from "../helpers/orderPrice";
 
 // ─── Payment creation: never hand out credentials we could not record ───────
 //
@@ -30,7 +31,7 @@ const mockAdminRpc = vi.fn(async (name: string) => {
   return { data: { id: "pay-new" }, error: null };
 });
 vi.mock("@/lib/supabase/admin", () => ({
-  createAdminClient: () => ({ from: mockAdminFrom, rpc: mockAdminRpc }),
+  createAdminClient: () => ({ from: mockAdminFrom, rpc: withOrderPrice(mockAdminRpc) }),
 }));
 
 const mockSessionsCreate = vi.fn();
````

Modify `src/__tests__/payments/stripeCreation.test.ts`:

````diff
diff --git a/src/__tests__/payments/stripeCreation.test.ts b/src/__tests__/payments/stripeCreation.test.ts
index 5c03311..2b0cdde 100644
--- a/src/__tests__/payments/stripeCreation.test.ts
+++ b/src/__tests__/payments/stripeCreation.test.ts
@@ -4,13 +4,14 @@
 // still leave a payable object behind.
 import { describe, it, expect, vi, beforeEach } from "vitest";
 import { NextRequest } from "next/server";
+import { withOrderPrice } from "../helpers/orderPrice";
 
 vi.mock("@/lib/api", () => ({ resolveTenantId: vi.fn(async () => "tenant-1") }));
 
 const mockFrom = vi.fn();
 const mockRpc = vi.fn();
 vi.mock("@/lib/supabase/admin", () => ({
-  createAdminClient: () => ({ from: mockFrom, rpc: mockRpc }),
+  createAdminClient: () => ({ from: mockFrom, rpc: withOrderPrice(mockRpc) }),
 }));
 
 const calls: string[] = []; // cross-mock invocation order
````

Modify `src/__tests__/payments/topUpCharge.test.ts`:

````diff
diff --git a/src/__tests__/payments/topUpCharge.test.ts b/src/__tests__/payments/topUpCharge.test.ts
index 712f6d4..7958d23 100644
--- a/src/__tests__/payments/topUpCharge.test.ts
+++ b/src/__tests__/payments/topUpCharge.test.ts
@@ -1,5 +1,6 @@
 import { describe, it, expect, vi, beforeEach } from "vitest";
 import { NextRequest } from "next/server";
+import { lockAnswer } from "../helpers/orderPrice";
 
 // ─── What a partial-payment top-up charges ──────────────────────────────────
 //
@@ -16,6 +17,8 @@ let enrollment: Row;
 let tenant: Row;
 let history: Row[];
 const charged: number[] = [];
+let lockResult: ReturnType<typeof lockAnswer>;
+let expectedTotal: number | undefined;
 
 // Answers by table. The first awaited payments chain is the history query;
 // Stripe's attempt lookup comes after it and must find no live attempt.
@@ -45,7 +48,8 @@ function chainFor(table: string) {
 vi.mock("@/lib/supabase/admin", () => ({
   createAdminClient: () => ({
     from: chainFor,
-    rpc: vi.fn(async (_name: string, args: Row) => {
+    rpc: vi.fn(async (name: string, args: Row) => {
+      if (name === "lock_order_price") return lockResult;
       if (typeof args?.p_amount === "number") charged.push(args.p_amount);
       return { data: null, error: { message: "stop after the claim" } };
     }),
@@ -95,7 +99,7 @@ async function charge(route: string) {
   const { POST } = await ROUTES[route]();
   const res = await POST(new NextRequest("https://t.kuunyi.com/api/public/payments/x", {
     method: "POST",
-    body: JSON.stringify({ enrollmentRef: "R", method: "paynow_online" }),
+    body: JSON.stringify({ enrollmentRef: "R", method: "paynow_online", expected_total: expectedTotal }),
   }));
   return { status: res.status, amount: charged[0] };
 }
@@ -130,6 +134,8 @@ async function statusPayment() {
 
 beforeEach(() => {
   charged.length = 0;
+  lockResult = lockAnswer("not_covered");
+  expectedTotal = undefined;
   historyServed = false;
   process.env.STRIPE_SALES_OPEN = "true";
   delete process.env.STRIPE_SMOKE_REFS;
@@ -210,3 +216,33 @@ describe("the receipt after a top-up settles", () => {
     expect(await res.json()).toMatchObject({ total_amount: 103_000, platform_fee: 3_000 });
   });
 });
+
+// The live ticket price and fee differ from the saved ones in every case below:
+// a route that worked the amount out again would charge something else.
+describe.each(Object.keys(ROUTES))("%s with a saved price", (route) => {
+  it("charges the saved, discounted total", async () => {
+    setOrder(99_000, 9_000, [], "pending_payment");
+    lockResult = lockAnswer("already_locked", 40_000, 4_000, 3_000);
+    expectedTotal = 39_000;
+    expect((await charge(route)).amount).toBe(39_000);
+  });
+
+  it("charges a part-paid order its saved balance", async () => {
+    setOrder(99_000, 9_000, [orderRow(39_000, 3_000, 9_000)]);
+    lockResult = lockAnswer("already_locked", 40_000, 4_000, 3_000);
+    expectedTotal = 30_000;
+    expect((await charge(route)).amount).toBe(30_000);
+  });
+
+  it("starts nothing when the buyer saw another total", async () => {
+    setOrder(40_000, 0, [], "pending_payment");
+    lockResult = lockAnswer("quote_changed", 40_000, 0, 0);
+    expect(await charge(route)).toEqual({ status: 409, amount: undefined });
+  });
+
+  it("starts nothing when the price could not be saved", async () => {
+    setOrder(40_000, 0, [], "pending_payment");
+    lockResult = { data: null, error: { message: "down" } } as never;
+    expect(await charge(route)).toEqual({ status: 503, amount: undefined });
+  });
+});
````


- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/__tests__/payments`

Expected: FAIL in `lockedPrice`, `orderTotalCoverage`, `partialPayment` and `topUpCharge`

- [ ] **Step 3: Change the routes**

Modify `src/app/api/public/payments/abank/route.ts`:

````diff
diff --git a/src/app/api/public/payments/abank/route.ts b/src/app/api/public/payments/abank/route.ts
index f4ad3ed..71fed3a 100644
--- a/src/app/api/public/payments/abank/route.ts
+++ b/src/app/api/public/payments/abank/route.ts
@@ -3,12 +3,7 @@ import { createAdminClient } from "@/lib/supabase/admin";
 import { resolveTenantId } from "@/lib/api";
 import { platformOrigin } from "@/lib/origin";
 import abank from "@/lib/abank";
-import { resolveOrderTotal } from "@/server/payments/platformFee";
-import {
-  loadPartialPayment,
-  noBalanceRemaining,
-  partialHistoryUnavailable,
-} from "@/server/payments/partialPayment";
+import { priceForPayment, readExpectedTotal } from "@/server/payments/orderPrice";
 
 // ─── POST /api/public/payments/abank ────────────────────────────────────────
 // Creates an ABank MMQR order and returns a QR string for the user to scan.
@@ -20,7 +15,7 @@ export async function POST(request: NextRequest) {
   if (tenantId instanceof NextResponse) return tenantId;
 
   // ── 1. Parse body ──────────────────────────────────────────
-  let body: { enrollmentRef?: string };
+  let body: { enrollmentRef?: string; expected_total?: unknown };
   try {
     body = await request.json();
   } catch {
@@ -38,6 +33,9 @@ export async function POST(request: NextRequest) {
     );
   }
 
+  const expectedTotal = readExpectedTotal(body.expected_total);
+  if (expectedTotal instanceof NextResponse) return expectedTotal;
+
   const supabase = createAdminClient();
 
   // ── 2. Look up enrollment ──────────────────────────────────
@@ -76,51 +74,12 @@ export async function POST(request: NextRequest) {
     );
   }
 
-  // ── 4. Calculate total fee ─────────────────────────────────
-  const isCart =
-    !enrollment.class_id &&
-    enrollment.enrollment_items &&
-    enrollment.enrollment_items.length > 0;
-
-  let totalFee: number;
-
-  if (isCart) {
-    totalFee = enrollment.enrollment_items!.reduce(
-      (sum, item) => sum + item.fee_amount * item.quantity,
-      0,
-    );
-  } else if (enrollment.classes) {
-    const qty = enrollment.quantity ?? 1;
-    totalFee = enrollment.classes.fee_amount * qty;
-  } else {
-    return NextResponse.json(
-      { error: "Internal Server Error", message: "Class data not found." },
-      { status: 500 },
-    );
-  }
-
-  // Online platform fee. Resolved by the shared calculator rather than worked
-  // out here, so no two payment routes can disagree about the amount — a
-  // disagreement surfaces as amount_mismatch at settlement, after the payer
-  // has already been charged.
-  const { platformFee } = await resolveOrderTotal(supabase, enrollment);
-  totalFee += platformFee;
-  // What THIS ROW records. The partial-payment branch below charges a
-  // remainder rather than the order total, and a remainder is not the row that
-  // quoted the fee — the row that did keeps it, and this one records none.
-  let recordedFee = platformFee;
-
-  // ── 5. Adjust for partial payment ──────────────────────────
-  if (enrollment.status === "partial_payment") {
-    const partial = await loadPartialPayment(supabase, enrollment.id);
-    if (!partial) return partialHistoryUnavailable();
-
-    if (partial.remaining !== null) {
-      totalFee = partial.remaining;
-      if (totalFee <= 0) return noBalanceRemaining();
-      recordedFee = 0;
-    }
-  }
+  // ── 4. Price ───────────────────────────────────────────────
+  // Saved on the order before the provider is called, so a retry, a reused QR
+  // or another method can never ask for a different amount.
+  const price = await priceForPayment(supabase, enrollment, { expectedTotal });
+  if (price instanceof NextResponse) return price;
+  const { charge: totalFee, recordedFee } = price;
 
   // ── 6. Build orderId (≤ 20 chars) ─────────────────────────
   // Format: AB-{short-enrollment-id}-{timestamp-suffix}
````

Modify `src/app/api/public/payments/cbmmqr/route.ts`:

````diff
diff --git a/src/app/api/public/payments/cbmmqr/route.ts b/src/app/api/public/payments/cbmmqr/route.ts
index 351dcbe..225cf41 100644
--- a/src/app/api/public/payments/cbmmqr/route.ts
+++ b/src/app/api/public/payments/cbmmqr/route.ts
@@ -18,12 +18,7 @@ import {
   preCheck,
   provisionalExpiry,
 } from "@/server/payments/cbmmqrOrderWindow";
-import { attachPackSizes, computeOrderTotal } from "@/server/payments/platformFee";
-import {
-  loadPartialPayment,
-  noBalanceRemaining,
-  partialHistoryUnavailable,
-} from "@/server/payments/partialPayment";
+import { priceForPayment, readExpectedTotal } from "@/server/payments/orderPrice";
 
 // Same 10s Vercel cap as the KBZPay route; declared so it is visible.
 export const maxDuration = 10;
@@ -148,7 +143,7 @@ export async function POST(request: NextRequest) {
   if (tenantId instanceof NextResponse) return tenantId;
 
   // ── 1. Parse ───────────────────────────────────────────────
-  let body: { enrollmentRef?: string };
+  let body: { enrollmentRef?: string; expected_total?: unknown };
   try {
     body = await request.json();
   } catch {
@@ -159,6 +154,9 @@ export async function POST(request: NextRequest) {
     return fail(400, "enrollmentRef is required.", "Bad Request");
   }
 
+  const expectedTotal = readExpectedTotal(body.expected_total);
+  if (expectedTotal instanceof NextResponse) return expectedTotal;
+
   const supabase = createAdminClient();
 
   // ── 2. Enrollment ──────────────────────────────────────────
@@ -221,35 +219,18 @@ export async function POST(request: NextRequest) {
   }
   if (pre === "too_close") return deadlineConflict();
 
-  // ── 5. Total, exactly as the KBZPay route ──────────────────
-  const isCart =
-    !enrollment.class_id && enrollment.enrollment_items && enrollment.enrollment_items.length > 0;
-  const orderItems = isCart
-    ? enrollment.enrollment_items!.map((i) => ({ class_id: i.class_id, fee_amount: i.fee_amount, quantity: i.quantity }))
-    : enrollment.classes
-      ? [{ class_id: enrollment.classes.id, fee_amount: enrollment.classes.fee_amount, quantity: enrollment.quantity ?? 1 }]
-      : null;
-  if (!orderItems) return fail(500, "Class data not found.", "Internal Server Error");
-
-  const order = computeOrderTotal(await attachPackSizes(supabase, orderItems, tenant), tenant);
-  let totalFee = order.total;
-  let recordedFee = order.platformFee;
-
-  if (enrollment.status === "partial_payment") {
-    const partial = await loadPartialPayment(supabase, enrollment.id);
-    if (!partial) return partialHistoryUnavailable();
-
-    if (partial.remaining !== null) {
-      totalFee = partial.remaining;
-      if (totalFee <= 0) return noBalanceRemaining();
-      recordedFee = 0;
-    }
-  }
-
-  // ── 6. CB's minimum, before any row or call ────────────────
-  if (totalFee < CB_MIN_AMOUNT) return belowMinimum();
+  // ── 5. Price ───────────────────────────────────────────────
+  // Saved on the order before CB is called. `refuse` runs first, so an amount
+  // below CB's minimum saves nothing and creates no row.
+  const price = await priceForPayment(supabase, enrollment, {
+    expectedTotal,
+    tenant,
+    refuse: (charge) => (charge < CB_MIN_AMOUNT ? belowMinimum() : null),
+  });
+  if (price instanceof NextResponse) return price;
+  const { charge: totalFee, recordedFee } = price;
 
-  // ── 7. Claim the slot ──────────────────────────────────────
+  // ── 6. Claim the slot ──────────────────────────────────────
   const claimed = await claimSlot();
   if (claimed instanceof NextResponse) return claimed;
 
@@ -287,7 +268,7 @@ export async function POST(request: NextRequest) {
 
   let ref = claimed.ref;
 
-  // ── 8. Unresolved → ask CB, never assume (spec §5.2) ───────
+  // ── 7. Unresolved → ask CB, never assume (spec §5.2) ───────
   if (claimed.outcome === "unresolved") {
     const oldRef = claimed.ref!;
     const resolution = await resolveCbmmqrOrder({
@@ -362,7 +343,7 @@ export async function POST(request: NextRequest) {
     return gatewayError();
   }
 
-  // ── 9. Ask CB for the QR. The row already exists (R2). ─────
+  // ── 8. Ask CB for the QR. The row already exists (R2). ─────
   const created = await createDynamicQr(
     merchant,
     { referenceNo: ref, amount: totalFee, purpose: `Payment ${enrollment.enrollment_ref}` },
@@ -393,7 +374,7 @@ export async function POST(request: NextRequest) {
     return notConfigured();
   }
 
-  // ── 10. Post-check, then store through the locking RPC ─────
+  // ── 9. Post-check, then store through the locking RPC ─────
   const displayable = postCheck(deadline, created.expiresAtMs) === "ok";
   const expiresAtIso = new Date(created.expiresAtMs ?? provisionalExpiry(Date.now())).toISOString();
 
````

Modify `src/app/api/public/payments/hitpay/route.ts`:

````diff
diff --git a/src/app/api/public/payments/hitpay/route.ts b/src/app/api/public/payments/hitpay/route.ts
index 44a4c28..55bc135 100644
--- a/src/app/api/public/payments/hitpay/route.ts
+++ b/src/app/api/public/payments/hitpay/route.ts
@@ -4,12 +4,7 @@ import { resolveTenantId } from "@/lib/api";
 import hitpay from "@/lib/hitpay";
 import { tenantOrigin } from "@/lib/origin";
 import { isAllowedRedirect } from "@/lib/payments/redirect-allowlist";
-import { resolveOrderTotal } from "@/server/payments/platformFee";
-import {
-  loadPartialPayment,
-  noBalanceRemaining,
-  partialHistoryUnavailable,
-} from "@/server/payments/partialPayment";
+import { priceForPayment, readExpectedTotal } from "@/server/payments/orderPrice";
 
 // ─── POST /api/public/payments/hitpay ─────────────────────────────────────────
 // Creates a HitPay payment request for PayNow QR or Card.
@@ -23,7 +18,7 @@ export async function POST(request: NextRequest) {
   if (tenantId instanceof NextResponse) return tenantId;
 
   // ── 1. Parse body ──────────────────────────────────────────────────────────
-  let body: { enrollmentRef?: string; method?: string; redirectUrl?: string };
+  let body: { enrollmentRef?: string; method?: string; redirectUrl?: string; expected_total?: unknown };
   try {
     body = await request.json();
   } catch {
@@ -51,6 +46,9 @@ export async function POST(request: NextRequest) {
     );
   }
 
+  const expectedTotal = readExpectedTotal(body.expected_total);
+  if (expectedTotal instanceof NextResponse) return expectedTotal;
+
   const hitpayMethod = method as HitPayMethod;
   const supabase = createAdminClient();
 
@@ -96,50 +94,12 @@ export async function POST(request: NextRequest) {
     );
   }
 
-  // ── 4. Calculate total fee ─────────────────────────────────────────────────
-  const isCart =
-    !enrollment.class_id &&
-    enrollment.enrollment_items &&
-    enrollment.enrollment_items.length > 0;
-
-  let totalFee: number;
-
-  if (isCart) {
-    totalFee = enrollment.enrollment_items!.reduce(
-      (s, i) => s + i.fee_amount * i.quantity,
-      0,
-    );
-  } else if (enrollment.classes) {
-    totalFee = enrollment.classes.fee_amount * (enrollment.quantity ?? 1);
-  } else {
-    return NextResponse.json(
-      { error: "Internal Server Error", message: "Class data not found." },
-      { status: 500 },
-    );
-  }
-
-  // Online platform fee. Resolved by the shared calculator rather than worked
-  // out here, so no two payment routes can disagree about the amount — a
-  // disagreement surfaces as amount_mismatch at settlement, after the payer
-  // has already been charged.
-  const { platformFee } = await resolveOrderTotal(supabase, enrollment);
-  totalFee += platformFee;
-  // What THIS ROW records. The partial-payment branch below charges a
-  // remainder rather than the order total, and a remainder is not the row that
-  // quoted the fee — the row that did keeps it, and this one records none.
-  let recordedFee = platformFee;
-
-  // ── 5. Adjust for partial payment ──────────────────────────────────────────
-  if (enrollment.status === "partial_payment") {
-    const partial = await loadPartialPayment(supabase, enrollment.id);
-    if (!partial) return partialHistoryUnavailable();
-
-    if (partial.remaining !== null) {
-      totalFee = partial.remaining;
-      if (totalFee <= 0) return noBalanceRemaining();
-      recordedFee = 0;
-    }
-  }
+  // ── 4. Price ───────────────────────────────────────────────
+  // Saved on the order before the provider is called, so a retry, a reused QR
+  // or another method can never ask for a different amount.
+  const price = await priceForPayment(supabase, enrollment, { expectedTotal });
+  if (price instanceof NextResponse) return price;
+  const { charge: totalFee, recordedFee } = price;
 
   // ── 6. Duplicate guard (PayNow only) ──────────────────────────────────────
   // Only guard PayNow — card payments redirect away so they can't be double-tapped.
````

Modify `src/app/api/public/payments/kbzpay/route.ts`:

````diff
diff --git a/src/app/api/public/payments/kbzpay/route.ts b/src/app/api/public/payments/kbzpay/route.ts
index e21adc7..e50497f 100644
--- a/src/app/api/public/payments/kbzpay/route.ts
+++ b/src/app/api/public/payments/kbzpay/route.ts
@@ -10,12 +10,7 @@ import {
 } from "@/lib/kbzpay";
 import { resolveKbzpayOrder } from "@/server/payments/resolveKbzpayOrder";
 import { orderWindow } from "@/server/payments/kbzpayOrderWindow";
-import { attachPackSizes, computeOrderTotal } from "@/server/payments/platformFee";
-import {
-  loadPartialPayment,
-  noBalanceRemaining,
-  partialHistoryUnavailable,
-} from "@/server/payments/partialPayment";
+import { priceForPayment, readExpectedTotal } from "@/server/payments/orderPrice";
 
 // The Vercel plan caps a function at 10s and it cannot be raised, so declare
 // it rather than inherit it silently. This route can make FOUR sequential
@@ -114,7 +109,7 @@ export async function POST(request: NextRequest) {
   if (tenantId instanceof NextResponse) return tenantId;
 
   // ── 1. Parse body ──────────────────────────────────────────
-  let body: { enrollmentRef?: string };
+  let body: { enrollmentRef?: string; expected_total?: unknown };
   try {
     body = await request.json();
   } catch {
@@ -126,6 +121,9 @@ export async function POST(request: NextRequest) {
     return fail(400, "enrollmentRef is required.", "Bad Request");
   }
 
+  const expectedTotal = readExpectedTotal(body.expected_total);
+  if (expectedTotal instanceof NextResponse) return expectedTotal;
+
   const supabase = createAdminClient();
 
   // ── 2. Look up enrollment ──────────────────────────────────
@@ -203,44 +201,12 @@ export async function POST(request: NextRequest) {
   const windowMinutes = win.timeoutMinutes;
   const expiresAtIso = win.expiresAt.toISOString();
 
-  // ── 4. Total fee ───────────────────────────────────────────
-  const isCart =
-    !enrollment.class_id && enrollment.enrollment_items && enrollment.enrollment_items.length > 0;
-
-  const orderItems = isCart
-    ? enrollment.enrollment_items!.map((i) => ({ class_id: i.class_id, fee_amount: i.fee_amount, quantity: i.quantity }))
-    : enrollment.classes
-      ? [{ class_id: enrollment.classes.id, fee_amount: enrollment.classes.fee_amount, quantity: enrollment.quantity ?? 1 }]
-      : null;
-
-  if (!orderItems) return fail(500, "Class data not found.", "Internal Server Error");
-
-  // The online platform fee is added here, never as a second transaction: the
-  // gateway is sent one combined amount and settlement compares against it.
-  // computeOrderTotal is shared with every other payment route so no two can
-  // disagree about the figure — a disagreement means the payer is charged and
-  // then refused with amount_mismatch.
-  // pack_size matters only to the per_ticket fee: a 3-pack is three tickets.
-  const order = computeOrderTotal(
-    await attachPackSizes(supabase, orderItems, tenant ?? {}),
-    tenant ?? {},
-  );
-  let totalFee = order.total;
-  // What THIS ROW records. The partial-payment branch below charges a
-  // remainder rather than the order total, and a remainder is not the row that
-  // quoted the fee — the row that did keeps it, and this one records none.
-  let recordedFee = order.platformFee;
-
-  if (enrollment.status === "partial_payment") {
-    const partial = await loadPartialPayment(supabase, enrollment.id);
-    if (!partial) return partialHistoryUnavailable();
-
-    if (partial.remaining !== null) {
-      totalFee = partial.remaining;
-      if (totalFee <= 0) return noBalanceRemaining();
-      recordedFee = 0;
-    }
-  }
+  // ── 4. Price ───────────────────────────────────────────────
+  // Saved on the order before the provider is called, so a retry, a reused QR
+  // or another method can never ask for a different amount.
+  const price = await priceForPayment(supabase, enrollment, { expectedTotal, tenant: tenant ?? undefined });
+  if (price instanceof NextResponse) return price;
+  const { charge: totalFee, recordedFee } = price;
 
   // ── 5. Claim the order slot ────────────────────────────────
   const claimed = await claimSlot();
````

Modify `src/app/api/public/payments/mmpay/route.ts`:

````diff
diff --git a/src/app/api/public/payments/mmpay/route.ts b/src/app/api/public/payments/mmpay/route.ts
index aeccebc..01beeda 100644
--- a/src/app/api/public/payments/mmpay/route.ts
+++ b/src/app/api/public/payments/mmpay/route.ts
@@ -3,12 +3,8 @@ import { createAdminClient } from "@/lib/supabase/admin";
 import { resolveTenantId } from "@/lib/api";
 import { platformOrigin } from "@/lib/origin";
 import mmpay from "@/lib/mmpay";
-import { resolveOrderTotal, reconcileLineItems } from "@/server/payments/platformFee";
-import {
-  loadPartialPayment,
-  noBalanceRemaining,
-  partialHistoryUnavailable,
-} from "@/server/payments/partialPayment";
+import { linesForCharge } from "@/server/payments/orderAmounts";
+import { priceForPayment, readExpectedTotal } from "@/server/payments/orderPrice";
 
 // ─── POST /api/public/payments/mmqr ─────────────────────────────────────────
 // Creates an MMQR payment via MyanMyanPay and returns a QR code.
@@ -22,7 +18,7 @@ export async function POST(request: NextRequest) {
   if (tenantId instanceof NextResponse) return tenantId;
 
   // ── 1. Parse body ──────────────────────────────────────────
-  let body: { enrollmentRef?: string };
+  let body: { enrollmentRef?: string; expected_total?: unknown };
   try {
     body = await request.json();
   } catch {
@@ -40,6 +36,9 @@ export async function POST(request: NextRequest) {
     );
   }
 
+  const expectedTotal = readExpectedTotal(body.expected_total);
+  if (expectedTotal instanceof NextResponse) return expectedTotal;
+
   const supabase = createAdminClient();
 
   // ── 2. Look up enrollment ──────────────────────────────────
@@ -78,73 +77,30 @@ export async function POST(request: NextRequest) {
     );
   }
 
-  // ── 4. Calculate total fee ─────────────────────────────────
-  const isCart =
-    !enrollment.class_id &&
-    enrollment.enrollment_items &&
-    enrollment.enrollment_items.length > 0;
-
-  let totalFee: number;
-  let items: { name: string; amount: number; quantity: number }[];
-
-  if (isCart) {
-    totalFee = enrollment.enrollment_items!.reduce(
-      (sum, item) => sum + item.fee_amount * item.quantity,
-      0,
-    );
-    items = enrollment.enrollment_items!.map((item) => ({
-      name: `Enrollment item`,
-      amount: item.fee_amount,
-      quantity: item.quantity,
-    }));
-  } else if (enrollment.classes) {
-    const qty = enrollment.quantity ?? 1;
-    totalFee = enrollment.classes.fee_amount * qty;
-    items = [
-      {
-        name: enrollment.classes.level,
-        amount: enrollment.classes.fee_amount,
-        quantity: qty,
-      },
-    ];
-  } else {
-    return NextResponse.json(
-      { error: "Internal Server Error", message: "Class data not found." },
-      { status: 500 },
-    );
-  }
-
-  // Online platform fee, from the shared calculator. MMPay is sent line items
-  // as well as a total, so the fee needs its own line — otherwise the items do
-  // not sum to the amount and the gateway rejects the order.
-  const { platformFee } = await resolveOrderTotal(supabase, enrollment);
-  if (platformFee > 0) {
-    totalFee += platformFee;
-    items.push({ name: "Online platform fee", amount: platformFee, quantity: 1 });
-  }
-  // What THIS ROW records. The partial-payment branch below charges a
-  // remainder rather than the order total, and a remainder is not the row that
-  // quoted the fee — the row that did keeps it, and this one records none.
-  let recordedFee = platformFee;
-
-  // ── 5. Check for partial payment — reduce amount by received ──
-  if (enrollment.status === "partial_payment") {
-    const partial = await loadPartialPayment(supabase, enrollment.id);
-    if (!partial) return partialHistoryUnavailable();
-
-    if (partial.remaining !== null) {
-      totalFee = partial.remaining;
-      if (totalFee <= 0) return noBalanceRemaining();
-      recordedFee = 0;
-
-      // MMPay rejects an order whose line items do not sum to the amount. The
-      // lines describe the WHOLE order, so a remainder no longer matches them.
-      // This mismatch predates the platform fee — items were already built
-      // from the full order while the amount was reduced — but the fee adds
-      // another line to an already-inconsistent payload.
-      items = reconcileLineItems(items, totalFee);
-    }
-  }
+  // ── 4. Price ───────────────────────────────────────────────
+  // Saved on the order before the provider is called, so a retry, a reused QR
+  // or another method can never ask for a different amount.
+  const price = await priceForPayment(supabase, enrollment, { expectedTotal });
+  if (price instanceof NextResponse) return price;
+  const { charge: totalFee, recordedFee } = price;
+
+  // ── 5. Line items ──────────────────────────────────────────
+  // MMPay rejects an order whose lines do not add up to the amount.
+  const ticketLines =
+    !enrollment.class_id && enrollment.enrollment_items?.length
+      ? enrollment.enrollment_items.map((item) => ({
+          name: "Enrollment item",
+          amount: item.fee_amount,
+          quantity: item.quantity,
+        }))
+      : enrollment.classes
+        ? [{
+            name: enrollment.classes.level,
+            amount: enrollment.classes.fee_amount,
+            quantity: enrollment.quantity ?? 1,
+          }]
+        : [];
+  const items = linesForCharge(ticketLines, price);
 
   // ── 6. Generate orderId and call MyanMyanPay ───────────────
   const orderId = `KNY-${tenantId.slice(0, 8)}-${enrollment.id.slice(0, 8)}-${Date.now()}`;
````

Modify `src/app/api/public/payments/paypay/route.ts`:

````diff
diff --git a/src/app/api/public/payments/paypay/route.ts b/src/app/api/public/payments/paypay/route.ts
index 4ef832c..38dc5b2 100644
--- a/src/app/api/public/payments/paypay/route.ts
+++ b/src/app/api/public/payments/paypay/route.ts
@@ -2,12 +2,7 @@ import { NextRequest, NextResponse } from "next/server";
 import { createAdminClient } from "@/lib/supabase/admin";
 import { resolveTenantId } from "@/lib/api";
 import paypay from "@/lib/paypay";
-import { resolveOrderTotal } from "@/server/payments/platformFee";
-import {
-  loadPartialPayment,
-  noBalanceRemaining,
-  partialHistoryUnavailable,
-} from "@/server/payments/partialPayment";
+import { priceForPayment, readExpectedTotal } from "@/server/payments/orderPrice";
 
 // ─── POST /api/public/payments/paypay ───────────────────────────────────────
 // Creates a PayPay QR payment order and returns the payment URL.
@@ -19,7 +14,7 @@ export async function POST(request: NextRequest) {
   if (tenantId instanceof NextResponse) return tenantId;
 
   // ── 1. Parse body ──────────────────────────────────────────
-  let body: { enrollmentRef?: string };
+  let body: { enrollmentRef?: string; expected_total?: unknown };
   try {
     body = await request.json();
   } catch {
@@ -37,6 +32,9 @@ export async function POST(request: NextRequest) {
     );
   }
 
+  const expectedTotal = readExpectedTotal(body.expected_total);
+  if (expectedTotal instanceof NextResponse) return expectedTotal;
+
   const supabase = createAdminClient();
 
   // ── 2. Look up enrollment ──────────────────────────────────
@@ -75,51 +73,12 @@ export async function POST(request: NextRequest) {
     );
   }
 
-  // ── 4. Calculate total fee ─────────────────────────────────
-  const isCart =
-    !enrollment.class_id &&
-    enrollment.enrollment_items &&
-    enrollment.enrollment_items.length > 0;
-
-  let totalFee: number;
-
-  if (isCart) {
-    totalFee = enrollment.enrollment_items!.reduce(
-      (sum, item) => sum + item.fee_amount * item.quantity,
-      0,
-    );
-  } else if (enrollment.classes) {
-    const qty = enrollment.quantity ?? 1;
-    totalFee = enrollment.classes.fee_amount * qty;
-  } else {
-    return NextResponse.json(
-      { error: "Internal Server Error", message: "Class data not found." },
-      { status: 500 },
-    );
-  }
-
-  // Online platform fee. Resolved by the shared calculator rather than worked
-  // out here, so no two payment routes can disagree about the amount — a
-  // disagreement surfaces as amount_mismatch at settlement, after the payer
-  // has already been charged.
-  const { platformFee } = await resolveOrderTotal(supabase, enrollment);
-  totalFee += platformFee;
-  // What THIS ROW records. The partial-payment branch below charges a
-  // remainder rather than the order total, and a remainder is not the row that
-  // quoted the fee — the row that did keeps it, and this one records none.
-  let recordedFee = platformFee;
-
-  // ── 5. Adjust for partial payment ──────────────────────────
-  if (enrollment.status === "partial_payment") {
-    const partial = await loadPartialPayment(supabase, enrollment.id);
-    if (!partial) return partialHistoryUnavailable();
-
-    if (partial.remaining !== null) {
-      totalFee = partial.remaining;
-      if (totalFee <= 0) return noBalanceRemaining();
-      recordedFee = 0;
-    }
-  }
+  // ── 4. Price ───────────────────────────────────────────────
+  // Saved on the order before the provider is called, so a retry, a reused QR
+  // or another method can never ask for a different amount.
+  const price = await priceForPayment(supabase, enrollment, { expectedTotal });
+  if (price instanceof NextResponse) return price;
+  const { charge: totalFee, recordedFee } = price;
 
   // ── 6. Build merchantPaymentId (<=64 chars) ────────────────
   const ts = Date.now().toString(36);
````

Modify `src/app/api/public/payments/stripe/intent/route.ts`:

````diff
diff --git a/src/app/api/public/payments/stripe/intent/route.ts b/src/app/api/public/payments/stripe/intent/route.ts
index 3114f44..64341bb 100644
--- a/src/app/api/public/payments/stripe/intent/route.ts
+++ b/src/app/api/public/payments/stripe/intent/route.ts
@@ -12,7 +12,7 @@ import {
   finalizeStripeAttempt,
 } from "@/server/payments/stripeAttempt";
 import { settlePaidPayment } from "@/server/payments/settlePaidPayment";
-import { resolveOrderTotal } from "@/server/payments/platformFee";
+import { priceForPayment, readExpectedTotal } from "@/server/payments/orderPrice";
 
 // ─── POST /api/public/payments/stripe/intent ─────────────────────────────────
 // Direct-PaymentIntent creation (Plan v18 §3). Idempotent via predecessor-
@@ -29,7 +29,7 @@ export async function POST(request: NextRequest) {
   const tenantId = await resolveTenantId();
   if (tenantId instanceof NextResponse) return tenantId;
 
-  let body: { enrollmentRef?: string };
+  let body: { enrollmentRef?: string; expected_total?: unknown };
   try {
     body = await request.json();
   } catch {
@@ -40,6 +40,9 @@ export async function POST(request: NextRequest) {
   if (!enrollmentRef || typeof enrollmentRef !== "string") {
     return NextResponse.json({ error: "Bad Request", message: "enrollmentRef is required." }, { status: 400 });
   }
+  const expectedTotal = readExpectedTotal(body.expected_total);
+  if (expectedTotal instanceof NextResponse) return expectedTotal;
+
   const ref = enrollmentRef.trim();
 
   // ── Launch gate — BEFORE any lookup or Stripe call ──────────────────────
@@ -100,22 +103,11 @@ export async function POST(request: NextRequest) {
   }
 
   // ── Amount: whole major units, converted by the ONE helper ───────────────
-  let totalMajor: number;
-  if (enrollment.enrollment_items && enrollment.enrollment_items.length > 0) {
-    totalMajor = enrollment.enrollment_items.reduce((s, i) => s + i.fee_amount * i.quantity, 0);
-  } else if (enrollment.classes) {
-    totalMajor = enrollment.classes.fee_amount * (enrollment.quantity ?? 1);
-  } else {
-    return NextResponse.json(
-      { error: "Internal Server Error", message: "Class data not found." },
-      { status: 500 },
-    );
-  }
-
-  // platform_fee_amount is in whole major units, the same unit as totalMajor,
-  // so it is added before the minor-unit conversion rather than after.
-  const { platformFee } = await resolveOrderTotal(supabase, enrollment);
-  totalMajor += platformFee;
+  // Saved on the order before Stripe is called, so a retry, a replacement
+  // attempt or another method can never ask for a different amount.
+  const price = await priceForPayment(supabase, enrollment, { expectedTotal });
+  if (price instanceof NextResponse) return price;
+  const { charge: totalMajor, recordedFee } = price;
   let amountMinor: number;
   try {
     amountMinor = toMinorUnits(totalMajor, currency);
@@ -260,7 +252,7 @@ export async function POST(request: NextRequest) {
       sessionId: null,
       amountMajor: totalMajor,
       amountMinor,
-      platformFee,
+      platformFee: recordedFee,
       currency,
       predecessorId: ctx.predecessorId,
       source,
````

Modify `src/app/api/public/payments/stripe/route.ts`:

````diff
diff --git a/src/app/api/public/payments/stripe/route.ts b/src/app/api/public/payments/stripe/route.ts
index 50e50a1..12cda3b 100644
--- a/src/app/api/public/payments/stripe/route.ts
+++ b/src/app/api/public/payments/stripe/route.ts
@@ -13,12 +13,8 @@ import {
 } from "@/server/payments/stripeAttempt";
 import { settlePaidPayment } from "@/server/payments/settlePaidPayment";
 import { recordConflict } from "@/server/payments/settlementConflicts";
-import { resolveOrderTotal } from "@/server/payments/platformFee";
-import {
-  loadPartialPayment,
-  noBalanceRemaining,
-  partialHistoryUnavailable,
-} from "@/server/payments/partialPayment";
+import { linesForCharge } from "@/server/payments/orderAmounts";
+import { priceForPayment, readExpectedTotal } from "@/server/payments/orderPrice";
 
 // ─── POST /api/public/payments/stripe ────────────────────────────────────────
 // Hosted Checkout creation (Plan v18 §3). Discriminated results (§3c);
@@ -36,7 +32,7 @@ export async function POST(request: NextRequest) {
   const tenantId = await resolveTenantId();
   if (tenantId instanceof NextResponse) return tenantId;
 
-  let body: { enrollmentRef?: string };
+  let body: { enrollmentRef?: string; expected_total?: unknown };
   try {
     body = await request.json();
   } catch {
@@ -53,6 +49,9 @@ export async function POST(request: NextRequest) {
       { status: 400 },
     );
   }
+  const expectedTotal = readExpectedTotal(body.expected_total);
+  if (expectedTotal instanceof NextResponse) return expectedTotal;
+
   const ref = enrollmentRef.trim();
 
   // ── Launch gate — BEFORE any lookup or Stripe call ──────────────────────
@@ -128,107 +127,44 @@ export async function POST(request: NextRequest) {
     );
   }
 
-  // ── Total + line items, all conversion through the ONE helper ────────────
-  const isCart =
-    !enrollment.class_id &&
-    enrollment.enrollment_items &&
-    enrollment.enrollment_items.length > 0;
-
-  // Declared out here, alongside totalMajor, because the fee is computed
-  // inside the pricing try-block but recorded on the row far below it.
-  let recordedFee = 0;
-  let totalMajor: number;
-  let lineItems: { price_data: { currency: string; unit_amount: number; product_data: { name: string } }; quantity: number }[];
-
-  try {
-    if (isCart) {
-      lineItems = enrollment.enrollment_items!.map((item) => ({
-        price_data: {
-          currency,
-          unit_amount: toMinorUnits(item.fee_amount, currency),
-          product_data: { name: item.classes?.level ?? "Class" },
-        },
-        quantity: item.quantity,
-      }));
-      totalMajor = enrollment.enrollment_items!.reduce(
-        (sum, item) => sum + item.fee_amount * item.quantity,
-        0,
-      );
-    } else if (enrollment.classes) {
-      const qty = enrollment.quantity ?? 1;
-      totalMajor = enrollment.classes.fee_amount * qty;
-      lineItems = [
-        {
-          price_data: {
-            currency,
-            unit_amount: toMinorUnits(enrollment.classes.fee_amount, currency),
-            product_data: {
-              name: `${enrollment.classes.level}${enrollment.classes.intakes ? ` — ${enrollment.classes.intakes.name}` : ""}`,
-            },
-          },
-          quantity: qty,
-        },
-      ];
-    } else {
-      return NextResponse.json(
-        { error: "Internal Server Error", message: "Class data not found." },
-        { status: 500 },
-      );
-    }
-
-    // Online platform fee. Stripe is sent line items as well as a total, so
-    // the fee gets its own line — otherwise the lines do not sum to the amount
-    // charged. platform_fee_amount is in whole major units, the same unit as
-    // totalMajor, so the minor-unit conversion happens here as it does above.
-    const { platformFee } = await resolveOrderTotal(supabase, enrollment);
-    if (platformFee > 0) {
-      totalMajor += platformFee;
-      recordedFee = platformFee;
-      lineItems.push({
-        price_data: {
-          currency,
-          unit_amount: toMinorUnits(platformFee, currency),
-          product_data: { name: "Online platform fee" },
-        },
-        quantity: 1,
-      });
-    }
+  // ── Price ────────────────────────────────────────────────────────────────
+  // Saved on the order before Stripe is called, so a retry, a replacement
+  // attempt or another method can never ask for a different amount.
+  const price = await priceForPayment(supabase, enrollment, { expectedTotal });
+  if (price instanceof NextResponse) return price;
+  const { charge: totalMajor, recordedFee } = price;
 
-    // ── Partial payment: single remaining-balance line ──────────────────────
-    if (enrollment.status === "partial_payment") {
-      const partial = await loadPartialPayment(supabase, enrollment.id);
-      if (!partial) return partialHistoryUnavailable();
-
-      if (partial.remaining !== null) {
-        totalMajor = partial.remaining;
-        if (totalMajor <= 0) return noBalanceRemaining();
-        // A remainder is not the order total, so this row records no fee — it
-        // stays on the row that quoted the order.
-        recordedFee = 0;
-        lineItems = [
-          {
-            price_data: {
-              currency,
-              unit_amount: toMinorUnits(totalMajor, currency),
-              product_data: { name: "Remaining Balance" },
-            },
-            quantity: 1,
-          },
-        ];
-      }
-    }
-  } catch (err) {
-    // toMinorUnits throws on fractional/invalid amounts — whole-unit contract.
-    return NextResponse.json(
-      { error: "Bad Request", message: (err as Error).message },
-      { status: 400 },
-    );
-  }
+  // ── Line items, all conversion through the ONE helper ────────────────────
+  // Stripe charges what the lines add up to, so they must equal totalMajor.
+  const ticketLines =
+    !enrollment.class_id && enrollment.enrollment_items?.length
+      ? enrollment.enrollment_items.map((item) => ({
+          name: item.classes?.level ?? "Class",
+          amount: item.fee_amount,
+          quantity: item.quantity,
+        }))
+      : enrollment.classes
+        ? [{
+            name: `${enrollment.classes.level}${enrollment.classes.intakes ? ` — ${enrollment.classes.intakes.name}` : ""}`,
+            amount: enrollment.classes.fee_amount,
+            quantity: enrollment.quantity ?? 1,
+          }]
+        : [];
 
+  let lineItems: { price_data: { currency: string; unit_amount: number; product_data: { name: string } }; quantity: number }[];
   let amountMinor: number;
   try {
+    lineItems = linesForCharge(ticketLines, price, "Remaining Balance").map((line) => ({
+      price_data: {
+        currency,
+        unit_amount: toMinorUnits(line.amount, currency),
+        product_data: { name: line.name },
+      },
+      quantity: line.quantity,
+    }));
     amountMinor = toMinorUnits(totalMajor, currency);
   } catch (err) {
+    // toMinorUnits throws on fractional/invalid amounts — whole-unit contract.
     return NextResponse.json(
       { error: "Bad Request", message: (err as Error).message },
       { status: 400 },
````

Modify `src/app/api/public/payments/upload/route.ts`:

````diff
diff --git a/src/app/api/public/payments/upload/route.ts b/src/app/api/public/payments/upload/route.ts
index 6e6be05..31cc513 100644
--- a/src/app/api/public/payments/upload/route.ts
+++ b/src/app/api/public/payments/upload/route.ts
@@ -4,7 +4,7 @@ import { resolveTenantId } from "@/lib/api";
 import { formatCurrency } from "@/lib/utils";
 import { sniffImageMime } from "@/lib/images";
 import type { Enrollment, Class, Payment } from "@/types/database";
-import { resolveOrderTotal } from "@/server/payments/platformFee";
+import { priceForPayment, readExpectedTotal } from "@/server/payments/orderPrice";
 
 // ─── Constants ────────────────────────────────────────────────────────────────
 
@@ -72,6 +72,9 @@ export async function POST(request: NextRequest) {
     );
   }
 
+  const expectedTotal = readExpectedTotal(formData.get("expected_total"));
+  if (expectedTotal instanceof NextResponse) return expectedTotal;
+
   // Filter to actual File objects
   const files = proofImages.filter((f): f is File => f instanceof File && f.size > 0);
 
@@ -166,28 +169,12 @@ export async function POST(request: NextRequest) {
     .single() as { data: { currency: string } | null; error: unknown };
   const currency = tenantInfo?.currency ?? "MMK";
 
-  // Calculate total fee: from enrollment_items for cart, or from class for single
-  const isCart = !enrollment.class_id && enrollment.enrollment_items && enrollment.enrollment_items.length > 0;
-  let totalFee: number;
-
-  if (isCart) {
-    totalFee = enrollment.enrollment_items!.reduce((sum, item) => sum + item.fee_amount * item.quantity, 0);
-  } else if (enrollment.classes) {
-    totalFee = enrollment.classes.fee_amount * (enrollment.quantity ?? 1);
-  } else {
-    return NextResponse.json(
-      { error: "Internal Server Error", message: "Class data not found." },
-      { status: 500 },
-    );
-
-  }
-
-  // Bank transfer charges no online fee, so this resolves to 0 today. Routed
-  // through the shared calculator anyway so the rule lives in one place and a
-  // future payment_mode change cannot silently skip it. This route has no
-  // partial-payment branch, so the row always carries the whole fee.
-  const { platformFee: recordedFee } = await resolveOrderTotal(supabase, enrollment);
-  totalFee += recordedFee;
+  // The buyer may already have made this transfer, so a missing balance or
+  // history never refuses it ("receipt"). A re-upload adds proof to the row that
+  // exists; a new row always carries the whole order.
+  const price = await priceForPayment(supabase, enrollment, { expectedTotal, mode: "receipt" });
+  if (price instanceof NextResponse) return price;
+  const { total: totalFee, platformFee: recordedFee } = price;
 
   // ── 5. Upload all files to storage ─────────────────────────────
   const uploadedPaths: string[] = [];
````


- [ ] **Step 4: Run the payment tests and type-check**

Run: `npx vitest run src/__tests__/payments` then `npx tsc --noEmit`

Expected: both exit 0

- [ ] **Step 5: Commit**

```bash
git add src/app/api/public/payments src/__tests__/payments
git commit -m "feat(promo): charge the saved price in all nine payment routes"
```

---

### Task 5: Order APIs, emails, messages and admin APIs

**Files:**

- Modify: `src/app/api/admin/enrollments/[id]/resend-email/route.ts`
- Modify: `src/app/api/admin/payments/pending/route.ts`
- Modify: `src/app/api/admin/students/[id]/route.ts`
- Modify: `src/app/api/admin/students/route.ts`
- Modify: `src/app/api/public/enrollment/[ref]/route.ts`
- Modify: `src/app/api/public/payments/abank/status/route.ts`
- Modify: `src/app/api/public/payments/paypay/status/route.ts`
- Modify: `src/app/api/public/status/route.ts`
- Modify: `src/app/api/webhooks/abank/route.ts`
- Modify: `src/app/api/webhooks/hitpay/route.ts`
- Modify: `src/app/api/webhooks/mmpay/route.ts`
- Modify: `src/app/api/webhooks/paypay/route.ts`
- Modify: `src/lib/email.ts`
- Modify: `src/lib/messenger/responses.ts`
- Modify: `src/server/payments/notifyEnrollmentConfirmed.ts`
- Modify: `src/server/payments/verifyPayment.ts`
- Modify: `src/types/database.ts`
- Create: `src/__tests__/payments/discountMessages.test.ts`
- Test: `src/__tests__/payments/notifyEnrollmentConfirmed.test.ts`
- Test: `src/__tests__/payments/topUpCharge.test.ts`

`fee_amount` on the public status API stays the ticket price before the discount. In the admin APIs, `fee_amount` and `total_fee` become the amount after it, with `ticket_subtotal` beside them. Without a discount nothing changes.

- [ ] **Step 1: Write the failing tests**

Create `src/__tests__/payments/discountMessages.test.ts`:

````ts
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
````

Modify `src/__tests__/payments/notifyEnrollmentConfirmed.test.ts`:

````diff
diff --git a/src/__tests__/payments/notifyEnrollmentConfirmed.test.ts b/src/__tests__/payments/notifyEnrollmentConfirmed.test.ts
index e57c469..f567a17 100644
--- a/src/__tests__/payments/notifyEnrollmentConfirmed.test.ts
+++ b/src/__tests__/payments/notifyEnrollmentConfirmed.test.ts
@@ -41,10 +41,10 @@ type Payment = {
 
 type HistoryRow = { amount: number; platform_fee: number; received_amount: number | null };
 
-function setup(payments: Payment[], history: HistoryRow[] = []) {
+function setup(payments: Payment[], history: HistoryRow[] = [], price: Record<string, unknown> = {}) {
   mockFrom.mockImplementation((table: string) => {
     if (table === "enrollments") {
-      return { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), single: vi.fn().mockResolvedValue({ data: enrollment, error: null }) };
+      return { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), single: vi.fn().mockResolvedValue({ data: enrollment, error: null }), maybeSingle: vi.fn().mockResolvedValue({ data: price, error: null }) };
     }
     if (table === "classes") {
       return { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), single: vi.fn().mockResolvedValue({ data: { level: "General Access - GA", fee_amount: 1_000 }, error: null }) };
@@ -107,6 +107,30 @@ describe("notifyEnrollmentConfirmed email totals", () => {
     expect(mockSendEmail).toHaveBeenCalledOnce();
   });
 
+  it("shows the promo discount between the tickets and the fee", async () => {
+    setup(
+      [{ amount: 3_800, platform_fee: 2_000, paid_at: "2026-09-04T10:00:00Z", created_at: "2026-09-04T09:00:00Z" }],
+      [],
+      {
+        price_locked_at: "2026-09-04T09:00:00Z", locked_ticket_subtotal: 2_000, locked_discount: 200, locked_platform_fee: 2_000,
+        promo_redemptions: [{ code: "SKY10", discount_amount: 200 }],
+      },
+    );
+
+    await notifyEnrollmentConfirmed("enrollment-1");
+
+    expect(mockEnrollmentApprovedEmail).toHaveBeenCalledWith(
+      expect.objectContaining({
+        feeFormatted: "1,800 MMK",
+        ticketSubtotalFormatted: "2,000 MMK",
+        discountFormatted: "-200 MMK",
+        promoCode: "SKY10",
+        platformFeeFormatted: "2,000 MMK",
+        totalPaidFormatted: "3,800 MMK",
+      }),
+    );
+  });
+
   it("still sends the existing subtotal-only email when no settled payment row exists", async () => {
     setup([]);
 
````

Modify `src/__tests__/payments/topUpCharge.test.ts`:

````diff
diff --git a/src/__tests__/payments/topUpCharge.test.ts b/src/__tests__/payments/topUpCharge.test.ts
index 7958d23..4c7169b 100644
--- a/src/__tests__/payments/topUpCharge.test.ts
+++ b/src/__tests__/payments/topUpCharge.test.ts
@@ -246,3 +246,37 @@ describe.each(Object.keys(ROUTES))("%s with a saved price", (route) => {
     expect(await charge(route)).toEqual({ status: 503, amount: undefined });
   });
 });
+
+// The live price and fee (50,000 and 9,000) differ from the saved ones, so a
+// screen that worked the total out again would show another figure.
+describe("what a discounted order shows", () => {
+  const saved = {
+    price_locked_at: "2026-01-01T00:00:00Z", locked_ticket_subtotal: 40_000, locked_discount: 4_000, locked_platform_fee: 3_000,
+    promo_redemptions: [{ code: "SKY10", discount_amount: 4_000 }],
+  };
+  const get = async (path: "status" | "enrollment") => {
+    const req = new NextRequest("https://t.kuunyi.com/api/public/x?ref=R");
+    if (path === "status") return (await (await import("@/app/api/public/status/route")).GET(req)).json();
+    return (await (await import("@/app/api/public/enrollment/[ref]/route")).GET(req, { params: { ref: "R" } })).json();
+  };
+
+  it.each(["status", "enrollment"] as const)("%s answers from the saved price", async (path) => {
+    setOrder(50_000, 9_000, [{ ...topUpRow(39_000), platform_fee: 3_000, status: "awaiting_payment" }], "pending_payment");
+    Object.assign(enrollment, saved);
+    expect(await get(path)).toMatchObject({
+      discount_amount: 4_000, promo_code: "SKY10", price_locked: true, platform_fee: 3_000, total_amount: 39_000,
+      ...(path === "status" ? { fee_amount: 40_000, unit_fee_amount: 40_000 } : { ticket_subtotal: 40_000 }),
+    });
+  });
+
+  it.each(["status", "enrollment"] as const)("%s takes a held code off before payment starts", async (path) => {
+    setOrder(50_000, 9_000, [], "pending_payment");
+    Object.assign(enrollment, { promo_redemptions: { code: "SKY10", discount_amount: 5_000 } });
+    expect(await get(path)).toMatchObject({ discount_amount: 5_000, price_locked: false, platform_fee: 9_000, total_amount: 54_000 });
+  });
+
+  it.each(["status", "enrollment"] as const)("%s is unchanged for an order with no code", async (path) => {
+    setOrder(50_000, 9_000, [], "pending_payment");
+    expect(await get(path)).toMatchObject({ discount_amount: 0, promo_code: null, price_locked: false, platform_fee: 9_000, total_amount: 59_000 });
+  });
+});
````


- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/__tests__/payments/discountMessages.test.ts src/__tests__/payments/topUpCharge.test.ts src/__tests__/payments/notifyEnrollmentConfirmed.test.ts`

Expected: FAIL. The new fields and the discount line are missing.

- [ ] **Step 3: Implement**

Modify `src/app/api/admin/enrollments/[id]/resend-email/route.ts`:

````diff
diff --git a/src/app/api/admin/enrollments/[id]/resend-email/route.ts b/src/app/api/admin/enrollments/[id]/resend-email/route.ts
index 994c0e3..2022bf2 100644
--- a/src/app/api/admin/enrollments/[id]/resend-email/route.ts
+++ b/src/app/api/admin/enrollments/[id]/resend-email/route.ts
@@ -20,6 +20,7 @@ import {
 } from "@/server/tickets/eticketEmailAttachment";
 import { loadEventEmailTerms } from "@/server/notifications/eventEmailTerms";
 import { loadEventEmailImages } from "@/server/notifications/eventEmailImages";
+import { loadTicketAmounts } from "@/server/payments/orderPrice";
 
 type EnrollmentResult = { data: Enrollment | null; error: unknown };
 type PaymentResult = { data: Payment | null; error: unknown };
@@ -140,13 +141,14 @@ export async function POST(
     totalFee = (cls?.fee_amount ?? 0) * (enrollment.quantity ?? 1);
   }
 
+  const amounts = await loadTicketAmounts(admin, enrollment.id, totalFee);
+  totalFee = amounts.netTickets;
+
   const base = tenantLinkOrigin(tenantInfo?.subdomain);
   const statusUrl = `${base}/status?ref=${enrollment.enrollment_ref}`;
   const paymentUrl = `${base}/enroll/payment/${enrollment.enrollment_ref}`;
-  const feeFormatted =
-    totalFee > 0
-      ? `${String(totalFee).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} MMK`
-      : undefined;
+  const money = (amount: number) => `${String(amount).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} MMK`;
+  const feeFormatted = totalFee > 0 ? money(totalFee) : undefined;
 
   // ── Pick the right email template based on enrollment status ──────────────
   let emailContent: { subject: string; html: string };
@@ -169,6 +171,16 @@ export async function POST(
       classLevel,
       statusUrl,
       feeFormatted,
+      // Undiscounted orders keep the single price line this email always had.
+      ...(amounts.discount > 0
+        ? {
+            ticketSubtotalFormatted: money(amounts.ticketSubtotal),
+            discountFormatted: `-${money(amounts.discount)}`,
+            promoCode: amounts.promoCode,
+            platformFeeFormatted: amounts.platformFee > 0 ? money(amounts.platformFee) : "No fee",
+            totalPaidFormatted: money(amounts.total),
+          }
+        : {}),
       eventTerms: await loadEventEmailTerms(enrollment.id),
       runners: await loadEmailRunners(enrollment.id),
       eventImages: await loadEventEmailImages(enrollment.id),
````

Modify `src/app/api/admin/payments/pending/route.ts`:

````diff
diff --git a/src/app/api/admin/payments/pending/route.ts b/src/app/api/admin/payments/pending/route.ts
index 2aa023b..8959f31 100644
--- a/src/app/api/admin/payments/pending/route.ts
+++ b/src/app/api/admin/payments/pending/route.ts
@@ -2,6 +2,7 @@ import { NextResponse } from "next/server";
 import { requireAuth } from "@/lib/api";
 import { createAdminClient } from "@/lib/supabase/admin";
 import type { Enrollment, Payment, Class, Intake } from "@/types/database";
+import { orderAmounts, type OrderPriceRow } from "@/server/payments/orderAmounts";
 
 const SIGNED_URL_EXPIRES_IN = 3600; // 1 hour
 const PROOF_BUCKET = "payment-proofs";
@@ -22,7 +23,11 @@ type PendingRow = {
   proof_signed_url: string | null;
   proof_signed_urls: string[];
   items: CartItem[] | null;
+  /** Tickets after any promo discount. */
   total_fee: number;
+  ticket_subtotal: number;
+  discount_amount: number;
+  promo_code: string | null;
 };
 
 // ─── GET /api/admin/payments/pending ──────────────────────────────────────────
@@ -43,7 +48,8 @@ export async function GET() {
       *,
       payments ( * ),
       classes ( level, intake_id, fee_amount, intakes ( name ) ),
-      enrollment_items ( quantity, fee_amount, classes ( level, intake_id, intakes ( name ) ) )
+      enrollment_items ( quantity, fee_amount, classes ( level, intake_id, intakes ( name ) ) ),
+      promo_redemptions ( code, discount_amount )
     `,
     )
     .eq("tenant_id", tenantId)
@@ -51,7 +57,7 @@ export async function GET() {
     .eq("status", "payment_submitted")
     .order("enrolled_at", { ascending: true }) as {
     data:
-      | (Enrollment & {
+      | (Enrollment & OrderPriceRow & {
           payments: Payment[];
           classes: (Pick<Class, "level" | "intake_id" | "fee_amount"> & { intakes: Pick<Intake, "name"> | null }) | null;
           enrollment_items: { quantity: number; fee_amount: number; classes: { level: string; intake_id: string; intakes: { name: string } | null } | null }[];
@@ -94,7 +100,7 @@ export async function GET() {
 
       // Strip the joined relation arrays before sending
       /* eslint-disable-next-line @typescript-eslint/no-unused-vars */
-      const { classes, payments: _p, enrollment_items: _ei, ...enrollment } = row;
+      const { classes, payments: _p, enrollment_items: _ei, promo_redemptions: _pr, ...enrollment } = row;
 
       // Build cart items for cart enrollments (class_id is null)
       const isCart = enrollment.class_id === null && row.enrollment_items?.length > 0;
@@ -116,10 +122,12 @@ export async function GET() {
         : (classes?.level ?? "");
 
       // Total fee: from cart items or single class
-      const totalFee = isCart
+      const ticketSubtotal = isCart
         ? (cartItems ?? []).reduce((sum, i) => sum + i.subtotal, 0)
         : (classes?.fee_amount ?? 0) * (enrollment.quantity ?? 1);
 
+      const amounts = orderAmounts(row, { ticketSubtotal, feeIfUnpaid: 0 });
+
       return {
         enrollment,
         payment,
@@ -129,7 +137,10 @@ export async function GET() {
         proof_signed_url,
         proof_signed_urls,
         items: cartItems,
-        total_fee: totalFee,
+        total_fee: amounts.netTickets,
+        ticket_subtotal: amounts.ticketSubtotal,
+        discount_amount: amounts.discount,
+        promo_code: amounts.promoCode,
       };
     }),
   );
````

Modify `src/app/api/admin/students/[id]/route.ts`:

````diff
diff --git a/src/app/api/admin/students/[id]/route.ts b/src/app/api/admin/students/[id]/route.ts
index 7893ed2..1592af4 100644
--- a/src/app/api/admin/students/[id]/route.ts
+++ b/src/app/api/admin/students/[id]/route.ts
@@ -3,11 +3,12 @@ import { runnerRows } from "@/lib/enrollment/attendees";
 import { requireAuth, notFound } from "@/lib/api";
 import { createAdminClient } from "@/lib/supabase/admin";
 import type { Enrollment, Class, Intake, Payment } from "@/types/database";
+import { orderAmounts, type OrderPriceRow } from "@/server/payments/orderAmounts";
 
 const SIGNED_URL_EXPIRES_IN = 3600; // 1 hour
 const PROOF_BUCKET = "payment-proofs";
 
-type EnrollmentJoined = Enrollment & {
+type EnrollmentJoined = Enrollment & OrderPriceRow & {
   classes:
     | (Pick<Class, "level" | "fee_amount"> & {
         intakes: Pick<Intake, "name"> | null;
@@ -38,7 +39,8 @@ export async function GET(
         level,
         fee_amount,
         intakes ( name )
-      )
+      ),
+      promo_redemptions ( code, discount_amount )
     `,
     )
     .eq("id", params.id)
@@ -135,6 +137,8 @@ export async function GET(
     ? row.classes.fee_amount * (row.quantity ?? 1)
     : null);
 
+  const amounts = orderAmounts(row, { ticketSubtotal: feeAmount ?? 0, feeIfUnpaid: 0 });
+
   return NextResponse.json({
     enrollment_id:   row.id,
     enrollment_ref:  row.enrollment_ref,
@@ -154,7 +158,11 @@ export async function GET(
     collected_by_name: row.collected_by_name ?? null,
     class_level:     classLevel,
     intake_name:     intakeName,
-    fee_amount:         feeAmount,
+    // Tickets after any promo discount.
+    fee_amount:         feeAmount === null ? null : amounts.netTickets,
+    ticket_subtotal:    feeAmount === null ? null : amounts.ticketSubtotal,
+    discount_amount:    amounts.discount,
+    promo_code:         amounts.promoCode,
     items:           cartItems,
     runners:         runnerRows(
       (row as unknown as Record<string, unknown>).attendees,
````

Modify `src/app/api/admin/students/route.ts`:

````diff
diff --git a/src/app/api/admin/students/route.ts b/src/app/api/admin/students/route.ts
index 82cbd40..c75c0b6 100644
--- a/src/app/api/admin/students/route.ts
+++ b/src/app/api/admin/students/route.ts
@@ -2,6 +2,7 @@ import { NextRequest, NextResponse } from "next/server";
 import { runnerRows, type RunnerRow } from "@/lib/enrollment/attendees";
 import { requireAuth, badRequest } from "@/lib/api";
 import type { EnrollmentStatus, JlptLevel } from "@/types/database";
+import { ORDER_PRICE_COLUMNS, orderAmounts, type OrderPriceRow } from "@/server/payments/orderAmounts";
 
 const VALID_STATUSES: EnrollmentStatus[] = [
   "pending_payment",
@@ -26,7 +27,11 @@ export interface StudentRow {
   enrolled_at:     string;
   class_level:     JlptLevel;
   intake_name:     string;
+  /** Tickets after any promo discount. */
   fee_amount:         number;
+  ticket_subtotal:    number;
+  discount_amount:    number;
+  promo_code:         string | null;
   quantity:        number;
   items?:          { class_level: string; quantity: number; fee_amount: number; subtotal: number }[] | null;
   telegram_linked: boolean;
@@ -125,7 +130,8 @@ export async function GET(request: NextRequest) {
         intake_id,
         intakes ( name )
       ),
-      enrollment_items ( class_id, quantity, fee_amount, classes ( level, intake_id, intakes ( name ) ) )
+      enrollment_items ( class_id, quantity, fee_amount, classes ( level, intake_id, intakes ( name ) ) ),
+      ${ORDER_PRICE_COLUMNS}
     `;
   // The function returns enrollments rows, so the same embeds, filters,
   // ordering, range and count apply to either source.
@@ -201,7 +207,7 @@ export async function GET(request: NextRequest) {
   query = query.order("enrolled_at", { ascending: false }).range(from, to);
 
   const { data, error, count } = await (query as unknown as Promise<{
-    data: {
+    data: ({
       id:              string;
       enrollment_ref:  string;
       student_name_en: string;
@@ -229,7 +235,7 @@ export async function GET(request: NextRequest) {
         fee_amount: number;
         classes: { level: string; intake_id: string; intakes: { name: string } | null } | null;
       }[];
-    }[]
+    } & OrderPriceRow)[]
     | null;
     error:   unknown;
     count:   number | null;
@@ -280,6 +286,11 @@ export async function GET(request: NextRequest) {
         }))
       : null;
 
+    const amounts = orderAmounts(row, {
+      ticketSubtotal: cartFee ?? (row.classes?.fee_amount ?? 0) * (row.quantity ?? 1),
+      feeIfUnpaid: 0,
+    });
+
     return {
       enrollment_id:   row.id,
       enrollment_ref:  row.enrollment_ref,
@@ -291,7 +302,10 @@ export async function GET(request: NextRequest) {
       enrolled_at:     row.enrolled_at,
       class_level:     (cartLevels ?? row.classes?.level ?? "") as JlptLevel,
       intake_name:     cartIntake ?? row.classes?.intakes?.name ?? "",
-      fee_amount:         cartFee ?? (row.classes?.fee_amount ?? 0) * (row.quantity ?? 1),
+      fee_amount:         amounts.netTickets,
+      ticket_subtotal:    amounts.ticketSubtotal,
+      discount_amount:    amounts.discount,
+      promo_code:         amounts.promoCode,
       quantity:        isCart
         ? cartItems!.reduce((sum, ci) => sum + ci.quantity, 0)
         : (row.quantity ?? 1),
````

Modify `src/app/api/public/enrollment/[ref]/route.ts`:

````diff
diff --git a/src/app/api/public/enrollment/[ref]/route.ts b/src/app/api/public/enrollment/[ref]/route.ts
index e736ae1..c0b6c41 100644
--- a/src/app/api/public/enrollment/[ref]/route.ts
+++ b/src/app/api/public/enrollment/[ref]/route.ts
@@ -12,11 +12,11 @@ import { clientIpFrom, publicEnrollmentLookupLimiter } from "@/lib/rateLimit";
 import {
   admissionCount,
   computePlatformFee,
-  displayTotals,
   selectOrderPayment,
 } from "@/server/payments/platformFee";
 import { summarisePartialPayment } from "@/server/payments/partialPayment";
 import { repairInterruptedFulfilment } from "@/server/payments/repairFulfilment";
+import { ORDER_PRICE_COLUMNS, orderAmounts, type OrderPriceRow } from "@/server/payments/orderAmounts";
 
 // "Not found" and "the query failed" are different answers, and only the first
 // is an enumeration signal.
@@ -85,7 +85,8 @@ export async function GET(
       class_id,
       classes(level, fee_amount, pack_size, intakes(id, name, slug)),
       quantity,
-      payments(stripe_payment_intent_id, status, payment_method, card_brand, card_last4, amount, platform_fee, received_amount, created_at)
+      payments(stripe_payment_intent_id, status, payment_method, card_brand, card_last4, amount, platform_fee, received_amount, created_at),
+      ${ORDER_PRICE_COLUMNS}
     `)
     .eq("enrollment_ref", params.ref.trim())
     .eq("tenant_id", tenantId)
@@ -286,10 +287,9 @@ export async function GET(
   //
   // Before payment there is no such record, and quoting the current setting is
   // correct: it is what the buyer would be charged.
-  const { platformFee, total: displayTotal } = displayTotals(
-    ticketSubtotal,
-    orderPayment,
-    computePlatformFee(
+  //
+  // An order with a saved price answers from that price instead.
+  const amounts = orderAmounts(enrollment, { ticketSubtotal, feeIfUnpaid: computePlatformFee(
       {
         payment_mode: tenant?.payment_mode,
         platform_fee_mode: tenant?.platform_fee_mode,
@@ -297,8 +297,7 @@ export async function GET(
       },
       ticketSubtotal,
       admissionCount(items),
-    ),
-  );
+    ) }, orderPayment);
 
   return NextResponse.json({
     enrollment_ref: enrollment.enrollment_ref,
@@ -308,11 +307,14 @@ export async function GET(
     // Ticket subtotal and the fee, plus the combined figure the payer was
     // charged. Sent as a split so the confirmation screen can show what the
     // total is made of instead of one number the buyer cannot account for.
-    ticket_subtotal: ticketSubtotal,
-    platform_fee: platformFee,
+    ticket_subtotal: amounts.ticketSubtotal,
+    discount_amount: amounts.discount,
+    promo_code: amounts.promoCode,
+    price_locked: amounts.locked,
+    platform_fee: amounts.platformFee,
     // The amount actually charged where one exists, so a later settings change
     // cannot alter what a completed order reports.
-    total_amount: displayTotal,
+    total_amount: amounts.total,
     items,
     intake_id:
       (enrollment.classes as { intakes?: { id: string } | null } | null)?.intakes?.id ??
@@ -546,7 +548,7 @@ interface TicketRow {
   attendee?: { label?: unknown } | null;
 }
 
-interface EnrollmentRow {
+interface EnrollmentRow extends OrderPriceRow {
   id: string;
   enrollment_ref: string;
   status: string;
````

Modify `src/app/api/public/payments/abank/status/route.ts`:

````diff
diff --git a/src/app/api/public/payments/abank/status/route.ts b/src/app/api/public/payments/abank/status/route.ts
index 210798e..0dd40e2 100644
--- a/src/app/api/public/payments/abank/status/route.ts
+++ b/src/app/api/public/payments/abank/status/route.ts
@@ -15,6 +15,7 @@ import {
 } from "@/server/tickets/eticketEmailAttachment";
 import { loadEventEmailTerms } from "@/server/notifications/eventEmailTerms";
 import { loadEventEmailImages } from "@/server/notifications/eventEmailImages";
+import { loadTicketAmounts } from "@/server/payments/orderPrice";
 
 // ─── GET /api/public/payments/abank/status?ref=AB-xxx ───────────────────────
 // Polls ABank enquiry API and updates local payment record.
@@ -141,7 +142,8 @@ export async function GET(request: NextRequest) {
             // The payer was charged the fee-inclusive amount recorded on the
             // payment row, so the notification quotes that rather than
             // re-summing the tickets, which would understate what they paid.
-            const total = payment.amount ?? items.reduce((s, i) => s + i.fee_amount * i.quantity, 0);
+            const subtotal = items.reduce((s, i) => s + i.fee_amount * i.quantity, 0);
+            const total = payment.amount ?? (await loadTicketAmounts(supabase, payment.enrollment_id, subtotal)).netTickets;
             feeFormatted = String(total).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
           }
         } else {
@@ -152,7 +154,8 @@ export async function GET(request: NextRequest) {
             .single()) as { data: { level: string; fee_amount: number } | null; error: unknown };
           if (cls) {
             classLevel = cls.level;
-            const total = cls.fee_amount * (enrollment.quantity ?? 1);
+            const subtotal = cls.fee_amount * (enrollment.quantity ?? 1);
+            const total = (await loadTicketAmounts(supabase, payment.enrollment_id, subtotal)).netTickets;
             feeFormatted = String(total).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
           }
         }
````

Modify `src/app/api/public/payments/paypay/status/route.ts`:

````diff
diff --git a/src/app/api/public/payments/paypay/status/route.ts b/src/app/api/public/payments/paypay/status/route.ts
index 1fe1c8d..83ea811 100644
--- a/src/app/api/public/payments/paypay/status/route.ts
+++ b/src/app/api/public/payments/paypay/status/route.ts
@@ -4,6 +4,7 @@ import { tenantLinkOrigin } from "@/lib/origin";
 import paypay from "@/lib/paypay";
 import { dispatchPaymentApproved } from "@/server/notifications/dispatchPaymentApproved";
 import { resolveEmailFromFormData, resolvePhoneFromFormData } from "@/lib/utils";
+import { loadTicketAmounts } from "@/server/payments/orderPrice";
 
 // ─── GET /api/public/payments/paypay/status?ref=PY-xxx ──────────────────────
 // Polls PayPay API and updates local payment record.
@@ -129,7 +130,8 @@ export async function GET(request: NextRequest) {
             // The payer was charged the fee-inclusive amount recorded on the
             // payment row, so the notification quotes that rather than
             // re-summing the tickets, which would understate what they paid.
-              const total = payment.amount ?? items.reduce((s, i) => s + i.fee_amount * i.quantity, 0);
+              const subtotal = items.reduce((s, i) => s + i.fee_amount * i.quantity, 0);
+              const total = payment.amount ?? (await loadTicketAmounts(supabase, payment.enrollment_id, subtotal)).netTickets;
               feeFormatted = `${String(total).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} ${tenantCurrency}`;
             }
           } else {
@@ -140,7 +142,8 @@ export async function GET(request: NextRequest) {
               .single()) as { data: { level: string; fee_amount: number } | null; error: unknown };
             if (cls) {
               classLevel = cls.level;
-              const total = cls.fee_amount * (enrollment.quantity ?? 1);
+              const subtotal = cls.fee_amount * (enrollment.quantity ?? 1);
+              const total = (await loadTicketAmounts(supabase, payment.enrollment_id, subtotal)).netTickets;
               feeFormatted = `${String(total).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} ${tenantCurrency}`;
             }
           }
````

Modify `src/app/api/public/status/route.ts`:

````diff
diff --git a/src/app/api/public/status/route.ts b/src/app/api/public/status/route.ts
index de506a2..1d9c57f 100644
--- a/src/app/api/public/status/route.ts
+++ b/src/app/api/public/status/route.ts
@@ -8,6 +8,8 @@ import type { PaymentStatus } from "@/types/database";
 import { loadPartialPayment } from "@/server/payments/partialPayment";
 import { enrollmentStatusLabels, statusNotFoundMessage } from "@/lib/enrollment/orderWording";
 import { clientIpFrom, publicEnrollmentLookupLimiter } from "@/lib/rateLimit";
+import { computePlatformFee } from "@/server/payments/platformFee";
+import { orderAmounts, type OrderPriceRow } from "@/server/payments/orderAmounts";
 
 // The answer is about one buyer's order, so no shared cache may keep a copy.
 const NO_STORE = { "Cache-Control": "no-store" };
@@ -70,7 +72,7 @@ interface EnrollmentWithClass extends Enrollment {
   } | null;
 }
 
-type EnrollmentResult = { data: EnrollmentWithClass | null; error: unknown };
+type EnrollmentResult = { data: (EnrollmentWithClass & OrderPriceRow) | null; error: unknown };
 type PaymentResult    = { data: Pick<Payment, "id" | "status" | "created_at" | "admin_note" | "received_amount" | "amount" | "platform_fee"> | null; error: unknown };
 
 // ─── GET /api/public/status?ref=NM-2026-XXXXX ─────────────────────────────────
@@ -130,7 +132,7 @@ export async function GET(request: NextRequest) {
   // ── Fetch enrollment with class info ─────────────────────────────
   const { data: enrollment, error: enrollmentError } = await supabase
     .from("enrollments")
-    .select("*, classes(id, level, fee_amount, image_url, pack_size, intakes(name, year, slug))")
+    .select("*, classes(id, level, fee_amount, image_url, pack_size, intakes(name, year, slug)), promo_redemptions(code, discount_amount)")
     .eq("enrollment_ref", ref)
     .eq("tenant_id", tenantId)
     .single() as EnrollmentResult;
@@ -239,7 +241,7 @@ export async function GET(request: NextRequest) {
   // `feeAmount` is the ticket line total in either shape. Single-class
   // responses also carry their unit price explicitly, rather than making a
   // client recover it by dividing the total by quantity.
-  const { feeAmount: displayFee, unitFeeAmount } = statusTicketAmounts(
+  const { feeAmount: liveFee, unitFeeAmount } = statusTicketAmounts(
     cartItems,
     enrollment.classes?.fee_amount ?? null,
     enrollment.quantity,
@@ -256,6 +258,21 @@ export async function GET(request: NextRequest) {
     console.error("[status] tenant lookup failed for", tenantId, tenantError ?? "no row");
   }
 
+  // What the order costs: its saved price once payment has started, otherwise
+  // the latest payment row, otherwise today's prices and fee settings.
+  const amounts = orderAmounts(
+    enrollment,
+    {
+      ticketSubtotal: liveFee ?? 0,
+      feeIfUnpaid: computePlatformFee(tenantInfo ?? {}, liveFee ?? 0, ticketCount),
+    },
+    paymentBlock ? { amount: paymentBlock.total_amount, platform_fee: paymentBlock.platform_fee } : null,
+  );
+  const displayFee = liveFee === null ? null : amounts.ticketSubtotal;
+  // A saved subtotal is unit price x quantity, so this is the price at that time.
+  const displayUnitFee =
+    unitFeeAmount !== null && amounts.locked ? amounts.ticketSubtotal / (enrollment.quantity || 1) : unitFeeAmount;
+
   const enrollmentLabel = enrollmentStatusLabels(tenantInfo?.org_type)[enrollment.status];
 
   // Bots live in tenant_bots (moved in migration 071). Buyers link to the
@@ -280,7 +297,12 @@ export async function GET(request: NextRequest) {
                         ? cartItems.map((i) => i.class_level).join(", ")
                         : (enrollment.classes?.level ?? null),
     fee_amount:          displayFee,
-    unit_fee_amount:     unitFeeAmount,
+    unit_fee_amount:     displayUnitFee,
+    discount_amount:  amounts.discount,
+    promo_code:       amounts.promoCode,
+    price_locked:     amounts.locked,
+    platform_fee:     amounts.platformFee,
+    total_amount:     amounts.total,
     fee_formatted:    displayFee != null ? formatCurrency(displayFee, tenantInfo?.currency || "MMK") : null,
     currency:         tenantInfo?.currency || "MMK",
     quantity:          enrollment.quantity ?? 1,
````

Modify `src/app/api/webhooks/abank/route.ts`:

````diff
diff --git a/src/app/api/webhooks/abank/route.ts b/src/app/api/webhooks/abank/route.ts
index b0427da..37faa83 100644
--- a/src/app/api/webhooks/abank/route.ts
+++ b/src/app/api/webhooks/abank/route.ts
@@ -16,6 +16,7 @@ import {
 import { tenantLinkOrigin } from "@/lib/origin";
 import { loadEventEmailTerms } from "@/server/notifications/eventEmailTerms";
 import { loadEventEmailImages } from "@/server/notifications/eventEmailImages";
+import { loadTicketAmounts } from "@/server/payments/orderPrice";
 
 // ─── GET /api/webhooks/abank ────────────────────────────────
 // ABank calls this URL (GET) after payment completes.
@@ -180,7 +181,8 @@ export async function GET(request: NextRequest) {
           classLevel = items
             .map((i) => (i.quantity > 1 ? `${i.classes?.level ?? "?"} x${i.quantity}` : (i.classes?.level ?? "?")))
             .join(", ");
-          const total = items.reduce((s, i) => s + i.fee_amount * i.quantity, 0);
+          const subtotal = items.reduce((s, i) => s + i.fee_amount * i.quantity, 0);
+          const total = (await loadTicketAmounts(supabase, payment.enrollment_id, subtotal)).netTickets;
           feeFormatted = String(total).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
         }
       } else {
@@ -191,7 +193,8 @@ export async function GET(request: NextRequest) {
           .single()) as { data: { level: string; fee_amount: number } | null; error: unknown };
         if (cls) {
           classLevel = cls.level;
-          const total = cls.fee_amount * (enrollment.quantity ?? 1);
+          const subtotal = cls.fee_amount * (enrollment.quantity ?? 1);
+          const total = (await loadTicketAmounts(supabase, payment.enrollment_id, subtotal)).netTickets;
           feeFormatted = String(total).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
         }
       }
````

Modify `src/app/api/webhooks/hitpay/route.ts`:

````diff
diff --git a/src/app/api/webhooks/hitpay/route.ts b/src/app/api/webhooks/hitpay/route.ts
index 46abb51..cceb18a 100644
--- a/src/app/api/webhooks/hitpay/route.ts
+++ b/src/app/api/webhooks/hitpay/route.ts
@@ -4,6 +4,7 @@ import hitpay from "@/lib/hitpay";
 import { issueTicketsForEnrollment } from "@/server/tickets/issueTickets";
 import { dispatchPaymentApproved } from "@/server/notifications/dispatchPaymentApproved";
 import { resolveEmailFromFormData, resolvePhoneFromFormData } from "@/lib/utils";
+import { loadTicketAmounts } from "@/server/payments/orderPrice";
 
 // ─── POST /api/webhooks/hitpay ────────────────────────────────────────────────
 // HitPay payment webhook. Verifies HMAC-SHA256 signature, confirms enrollment.
@@ -175,7 +176,8 @@ export async function POST(request: NextRequest) {
       classLevel = items
         .map((i) => (i.quantity > 1 ? `${i.classes?.level ?? "?"} x${i.quantity}` : (i.classes?.level ?? "?")))
         .join(", ");
-      const total = items.reduce((s, i) => s + i.fee_amount * i.quantity, 0);
+      const subtotal = items.reduce((s, i) => s + i.fee_amount * i.quantity, 0);
+      const total = (await loadTicketAmounts(supabase, payment.enrollment_id, subtotal)).netTickets;
       feeFormatted = `${String(total).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} ${tenantCurrency}`;
     }
   } else {
@@ -186,7 +188,8 @@ export async function POST(request: NextRequest) {
       .single()) as { data: { level: string; fee_amount: number } | null; error: unknown };
     if (cls) {
       classLevel = cls.level;
-      const total = cls.fee_amount * (enrollment.quantity ?? 1);
+      const subtotal = cls.fee_amount * (enrollment.quantity ?? 1);
+      const total = (await loadTicketAmounts(supabase, payment.enrollment_id, subtotal)).netTickets;
       feeFormatted = `${String(total).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} ${tenantCurrency}`;
     }
   }
````

Modify `src/app/api/webhooks/mmpay/route.ts`:

````diff
diff --git a/src/app/api/webhooks/mmpay/route.ts b/src/app/api/webhooks/mmpay/route.ts
index ce35efc..03a2e87 100644
--- a/src/app/api/webhooks/mmpay/route.ts
+++ b/src/app/api/webhooks/mmpay/route.ts
@@ -16,6 +16,7 @@ import {
 import { tenantLinkOrigin } from "@/lib/origin";
 import { loadEventEmailTerms } from "@/server/notifications/eventEmailTerms";
 import { loadEventEmailImages } from "@/server/notifications/eventEmailImages";
+import { loadTicketAmounts } from "@/server/payments/orderPrice";
 
 // ─── POST /api/webhooks/mmpay ─────────────────────────────────
 // MyanMyanPay webhook callback handler.
@@ -144,7 +145,8 @@ export async function POST(request: NextRequest) {
           classLevel = items
             .map((i) => (i.quantity > 1 ? `${i.classes?.level ?? "?"} x${i.quantity}` : (i.classes?.level ?? "?")))
             .join(", ");
-          const total = items.reduce((s, i) => s + i.fee_amount * i.quantity, 0);
+          const subtotal = items.reduce((s, i) => s + i.fee_amount * i.quantity, 0);
+          const total = (await loadTicketAmounts(supabase, payment.enrollment_id, subtotal)).netTickets;
           feeFormatted = String(total).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
         }
       } else {
@@ -155,7 +157,8 @@ export async function POST(request: NextRequest) {
           .single()) as { data: { level: string; fee_amount: number } | null; error: unknown };
         if (cls) {
           classLevel = cls.level;
-          const total = cls.fee_amount * (enrollment.quantity ?? 1);
+          const subtotal = cls.fee_amount * (enrollment.quantity ?? 1);
+          const total = (await loadTicketAmounts(supabase, payment.enrollment_id, subtotal)).netTickets;
           feeFormatted = String(total).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
         }
       }
````

Modify `src/app/api/webhooks/paypay/route.ts`:

````diff
diff --git a/src/app/api/webhooks/paypay/route.ts b/src/app/api/webhooks/paypay/route.ts
index e10d6e4..3c40036 100644
--- a/src/app/api/webhooks/paypay/route.ts
+++ b/src/app/api/webhooks/paypay/route.ts
@@ -4,6 +4,7 @@ import paypay from "@/lib/paypay";
 import { issueTicketsForEnrollment } from "@/server/tickets/issueTickets";
 import { dispatchPaymentApproved } from "@/server/notifications/dispatchPaymentApproved";
 import { resolveEmailFromFormData, resolvePhoneFromFormData } from "@/lib/utils";
+import { loadTicketAmounts } from "@/server/payments/orderPrice";
 
 // ─── POST /api/webhooks/paypay ───────────────────────────────
 // PayPay transaction webhook handler.
@@ -142,7 +143,8 @@ export async function POST(request: NextRequest) {
           classLevel = items
             .map((i) => (i.quantity > 1 ? `${i.classes?.level ?? "?"} x${i.quantity}` : (i.classes?.level ?? "?")))
             .join(", ");
-          const total = items.reduce((s, i) => s + i.fee_amount * i.quantity, 0);
+          const subtotal = items.reduce((s, i) => s + i.fee_amount * i.quantity, 0);
+          const total = (await loadTicketAmounts(supabase, payment.enrollment_id, subtotal)).netTickets;
           feeFormatted = `${String(total).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} ${tenantCurrency}`;
         }
       } else {
@@ -153,7 +155,8 @@ export async function POST(request: NextRequest) {
           .single()) as { data: { level: string; fee_amount: number } | null; error: unknown };
         if (cls) {
           classLevel = cls.level;
-          const total = cls.fee_amount * (enrollment.quantity ?? 1);
+          const subtotal = cls.fee_amount * (enrollment.quantity ?? 1);
+          const total = (await loadTicketAmounts(supabase, payment.enrollment_id, subtotal)).netTickets;
           feeFormatted = `${String(total).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} ${tenantCurrency}`;
         }
       }
````

Modify `src/lib/email.ts`:

````diff
diff --git a/src/lib/email.ts b/src/lib/email.ts
index 4a64f89..f6938c3 100644
--- a/src/lib/email.ts
+++ b/src/lib/email.ts
@@ -403,6 +403,9 @@ export function enrollmentApprovedEmail(params: {
   statusUrl: string;
   feeFormatted?: string;
   ticketSubtotalFormatted?: string;
+  /** Already carries its minus sign. Unset when the order had no promo code. */
+  discountFormatted?: string;
+  promoCode?: string | null;
   platformFeeFormatted?: string;
   totalPaidFormatted?: string;
   ticketCount?: number;
@@ -436,6 +439,8 @@ export function enrollmentApprovedEmail(params: {
     myTicketsUrl,
     feeFormatted,
     ticketSubtotalFormatted,
+    discountFormatted,
+    promoCode,
     platformFeeFormatted,
     totalPaidFormatted,
     ticketCount,
@@ -476,12 +481,20 @@ export function enrollmentApprovedEmail(params: {
       </div>`
     : "";
 
+  const discountRow = discountFormatted
+    ? `
+        <div style="display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #f3f4f6; font-size: 14px;">
+          <span style="color: #6b7280; min-width: 100px;">Promo discount${promoCode ? ` (${promoCode})` : ""}<br /><span style="font-family: 'Noto Sans Myanmar', sans-serif; font-size: 12px; color: #9ca3af;">ပရိုမို လျှော့ဈေး</span></span>
+          <span style="font-weight: 600; color: #1a6b3c; text-align: right;">${discountFormatted}</span>
+        </div>`
+    : "";
+
   const paymentRows = ticketSubtotalFormatted && platformFeeFormatted && totalPaidFormatted
     ? `
         <div style="display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #f3f4f6; font-size: 14px;">
           <span style="color: #6b7280; min-width: 100px;">${l.ticketSubtotalLabel}${ticketCount != null ? ` (${ticketCount})` : ""}<br /><span style="font-family: 'Noto Sans Myanmar', sans-serif; font-size: 12px; color: #9ca3af;">${l.ticketSubtotalLabelMm}</span></span>
           <span style="font-weight: 600; color: #1f2937; text-align: right;">${ticketSubtotalFormatted}</span>
-        </div>
+        </div>${discountRow}
         <div style="display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #f3f4f6; font-size: 14px;">
           <span style="color: #6b7280; min-width: 100px;">${l.platformFeeLabel}<br /><span style="font-family: 'Noto Sans Myanmar', sans-serif; font-size: 12px; color: #9ca3af;">${l.platformFeeLabelMm}</span></span>
           <span style="font-weight: 600; color: #1f2937; text-align: right;">${platformFeeFormatted}</span>
````

Modify `src/lib/messenger/responses.ts`:

````diff
diff --git a/src/lib/messenger/responses.ts b/src/lib/messenger/responses.ts
index 5388210..d3505d3 100644
--- a/src/lib/messenger/responses.ts
+++ b/src/lib/messenger/responses.ts
@@ -4,6 +4,7 @@ import { createAdminClient } from "@/lib/supabase/admin";
 import { formatCurrency } from "@/lib/utils";
 import { sendTextMessage, sendQuickReplies, sendButtonTemplate } from "./send";
 import type { Enrollment, Class, Payment, BankAccount, MenuButton } from "@/types/database";
+import { orderAmounts, type OrderPriceRow } from "@/server/payments/orderAmounts";
 
 // ─── Org type ────────────────────────────────────────────────────────────────
 
@@ -576,11 +577,11 @@ export async function sendStatusCheck(
 
   const { data: enrollment } = (await supabase
     .from("enrollments")
-    .select("*, classes(level, fee_amount)")
+    .select("*, classes(level, fee_amount), promo_redemptions(code, discount_amount)")
     .eq("enrollment_ref", ref)
     .eq("tenant_id", tenantId)
     .single()) as {
-    data: (Enrollment & { classes: Pick<Class, "level" | "fee_amount"> | null }) | null;
+    data: (Enrollment & OrderPriceRow & { classes: Pick<Class, "level" | "fee_amount"> | null }) | null;
     error: unknown;
   };
 
@@ -645,7 +646,11 @@ export async function sendStatusCheck(
 
     if (enrollment.classes) {
       reply += `${l.statusLevelLabel.en} / ${l.statusLevelLabel.mm}: ${l.levelPrefix}${enrollment.classes.level}\n`;
-      reply += `${l.statusFeeLabel.en} / ${l.statusFeeLabel.mm}: ${formatCurrency(enrollment.classes.fee_amount, currency)}\n`;
+      const { netTickets } = orderAmounts(enrollment, {
+        ticketSubtotal: enrollment.classes.fee_amount * (enrollment.quantity ?? 1),
+        feeIfUnpaid: 0,
+      });
+      reply += `${l.statusFeeLabel.en} / ${l.statusFeeLabel.mm}: ${formatCurrency(netTickets, currency)}\n`;
     }
 
     reply += `\nStatus: ${statusLabel.en}\nအခြေအနေ: ${statusLabel.mm}`;
````

Modify `src/server/payments/notifyEnrollmentConfirmed.ts`:

````diff
diff --git a/src/server/payments/notifyEnrollmentConfirmed.ts b/src/server/payments/notifyEnrollmentConfirmed.ts
index 28bf49c..c8477e9 100644
--- a/src/server/payments/notifyEnrollmentConfirmed.ts
+++ b/src/server/payments/notifyEnrollmentConfirmed.ts
@@ -14,6 +14,7 @@ import {
 import { loadEventEmailTerms } from "@/server/notifications/eventEmailTerms";
 import { loadEventEmailImages } from "@/server/notifications/eventEmailImages";
 import { loadPartialPayment } from "@/server/payments/partialPayment";
+import { loadTicketAmounts } from "@/server/payments/orderPrice";
 
 /**
  * Best-effort customer notifications for the single settlement-transition
@@ -55,7 +56,7 @@ export async function notifyEnrollmentConfirmed(enrollmentId: string): Promise<v
   const enrollEmail = enrollment.email || resolveEmailFromFormData(enrollment.form_data);
 
   let classLevel = "Class";
-  let feeFormatted: string | undefined;
+  let liveSubtotal: number | null = null;
   let ticketCount: number | undefined;
   const isCart = enrollment.class_id === null;
 
@@ -74,8 +75,7 @@ export async function notifyEnrollmentConfirmed(enrollmentId: string): Promise<v
           i.quantity > 1 ? `${i.classes?.level ?? "?"} x${i.quantity}` : (i.classes?.level ?? "?"),
         )
         .join(", ");
-      const total = items.reduce((sum, item) => sum + item.fee_amount * item.quantity, 0);
-      feeFormatted = String(total).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
+      liveSubtotal = items.reduce((sum, item) => sum + item.fee_amount * item.quantity, 0);
       ticketCount = items.reduce((sum, item) => sum + item.quantity, 0);
     }
   } else {
@@ -90,8 +90,7 @@ export async function notifyEnrollmentConfirmed(enrollmentId: string): Promise<v
     if (classError) console.error("[payment-notify] class lookup failed:", classError.message);
     if (cls) {
       classLevel = cls.level;
-      const total = cls.fee_amount * (enrollment.quantity ?? 1);
-      feeFormatted = String(total).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
+      liveSubtotal = cls.fee_amount * (enrollment.quantity ?? 1);
       ticketCount = enrollment.quantity ?? 1;
     }
   }
@@ -112,7 +111,10 @@ export async function notifyEnrollmentConfirmed(enrollmentId: string): Promise<v
     error: { message?: string } | null;
   };
   if (tenantError) console.error("[payment-notify] tenant lookup failed:", tenantError.message);
-  if (feeFormatted && tenantInfo?.currency) feeFormatted = `${feeFormatted} ${tenantInfo.currency}`;
+  const money = (amount: number) =>
+    `${String(amount).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${tenantInfo?.currency ? ` ${tenantInfo.currency}` : ""}`;
+  const amounts = liveSubtotal === null ? null : await loadTicketAmounts(supabase, enrollmentId, liveSubtotal);
+  const feeFormatted = amounts ? money(amounts.netTickets) : undefined;
 
   // Student links must be on the tenant's host so the public status API can
   // resolve the school. The platform root (including www.kuunyi.com) has no
@@ -138,6 +140,7 @@ export async function notifyEnrollmentConfirmed(enrollmentId: string): Promise<v
 
   if (enrollEmail) {
     let ticketSubtotalFormatted: string | undefined;
+    let discountFormatted: string | undefined;
     let platformFeeFormatted: string | undefined;
     let totalPaidFormatted: string | undefined;
 
@@ -161,7 +164,7 @@ export async function notifyEnrollmentConfirmed(enrollmentId: string): Promise<v
 
       if (paymentError) {
         console.error("[payment-notify] settled payment lookup failed:", paymentError.message);
-      } else if (payment && payment.amount != null && payment.platform_fee != null && feeFormatted) {
+      } else if (payment && payment.amount != null && payment.platform_fee != null && amounts) {
         const currency = tenantInfo?.currency ?? "MMK";
         // A settled top-up holds only the remainder and records no fee, so the
         // row that recorded the part-payment speaks for the order instead.
@@ -169,7 +172,8 @@ export async function notifyEnrollmentConfirmed(enrollmentId: string): Promise<v
         const isTopUp = partial?.orderTotal != null && payment.amount < partial.orderTotal;
         const totalPaid = isTopUp ? partial.orderTotal! : payment.amount;
         const platformFee = isTopUp ? partial.orderFee ?? 0 : payment.platform_fee;
-        ticketSubtotalFormatted = feeFormatted;
+        ticketSubtotalFormatted = money(amounts.ticketSubtotal);
+        if (amounts.discount > 0) discountFormatted = `-${money(amounts.discount)}`;
         platformFeeFormatted = platformFee > 0
           ? `${String(platformFee).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} ${currency}`
           : "No fee";
@@ -192,6 +196,8 @@ export async function notifyEnrollmentConfirmed(enrollmentId: string): Promise<v
       statusUrl,
       feeFormatted,
       ticketSubtotalFormatted,
+      discountFormatted,
+      promoCode: amounts?.promoCode,
       platformFeeFormatted,
       totalPaidFormatted,
       ticketCount,
````

Modify `src/server/payments/verifyPayment.ts`:

````diff
diff --git a/src/server/payments/verifyPayment.ts b/src/server/payments/verifyPayment.ts
index 09edecd..9c18af1 100644
--- a/src/server/payments/verifyPayment.ts
+++ b/src/server/payments/verifyPayment.ts
@@ -2,6 +2,7 @@ import { createAdminClient } from "@/lib/supabase/admin";
 import { tenantLinkOrigin } from "@/lib/origin";
 import { issueTicketsForEnrollment } from "@/server/tickets/issueTickets";
 import type { Enrollment, Payment, PaymentStatus, EnrollmentStatus } from "@/types/database";
+import { loadTicketAmounts } from "@/server/payments/orderPrice";
 
 interface VerifierContext {
   verifiedByHuman: string | null;
@@ -81,6 +82,9 @@ export async function verifyPayment(input: VerifyPaymentInput): Promise<VerifyPa
     totalFee = (cls?.fee_amount ?? 0) * (enrollment.quantity ?? 1);
   }
 
+  // Messages quote the tickets after any promo discount.
+  totalFee = (await loadTicketAmounts(admin, enrollment.id, totalFee)).netTickets;
+
   const feeFormatted = totalFee > 0
     ? `${String(totalFee).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} ${tenantInfo.currency}`
     : undefined;
````

Modify `src/types/database.ts`:

````diff
diff --git a/src/types/database.ts b/src/types/database.ts
index 7addd52..4cf5e9d 100644
--- a/src/types/database.ts
+++ b/src/types/database.ts
@@ -326,6 +326,12 @@ export interface Enrollment {
   telegram_link_token_expires_at: string | null;
   /** The signed-in buyer (auth.users.id) who placed the order; null for guest orders. */
   buyer_id: string | null;
+  // The price saved when payment first started. All null until then, and
+  // always null on orders placed before promo codes were turned on.
+  price_locked_at?: string | null;
+  locked_ticket_subtotal?: number | null;
+  locked_discount?: number | null;
+  locked_platform_fee?: number | null;
 }
 
 export interface Payment {
````


- [ ] **Step 4: Run the full suite and type-check**

Run: `npm test` then `npx tsc --noEmit`

Expected: both exit 0

- [ ] **Step 5: Commit**

```bash
git add src/app/api src/server src/lib src/types src/__tests__
git commit -m "feat(promo): show net amounts in order APIs, emails and messages"
```

---

### Task 6: Buyer and admin pages

**Files:**

- Create: `src/components/payments/DiscountRow.tsx`
- Create: `src/lib/payments/amountChanged.ts`
- Modify: `src/app/(public)/enroll/[slug]/checkout/page.tsx`
- Modify: `src/app/(public)/enroll/[slug]/checkout/payment/page.tsx`
- Modify: `src/app/(public)/enroll/[slug]/checkout/success/page.tsx`
- Modify: `src/app/(public)/enroll/[slug]/status/StatusClient.tsx`
- Modify: `src/app/(public)/enroll/[slug]/success/page.tsx`
- Modify: `src/app/(public)/enroll/payment/[ref]/page.tsx`
- Modify: `src/app/(public)/status/StatusLookupClient.tsx`
- Modify: `src/app/admin/payments/page.tsx`
- Modify: `src/app/admin/students/page.tsx`
- Modify: `src/components/payments/QRPaymentModal.tsx`
- Create: `src/__tests__/payments/discountPages.test.tsx`
- Test: `src/__tests__/payments/statusTicketAmounts.test.ts`

Each page sends the total it shows as `expected_total`. If the server answers that the total has changed, the page shows the new one and waits for the buyer to press Pay again. A chosen bank receipt stays selected.

- [ ] **Step 1: Write the failing tests**

Create `src/__tests__/payments/discountPages.test.tsx`:

````tsx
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
````

Modify `src/__tests__/payments/statusTicketAmounts.test.ts`:

````diff
diff --git a/src/__tests__/payments/statusTicketAmounts.test.ts b/src/__tests__/payments/statusTicketAmounts.test.ts
index 3927c3d..da279ae 100644
--- a/src/__tests__/payments/statusTicketAmounts.test.ts
+++ b/src/__tests__/payments/statusTicketAmounts.test.ts
@@ -62,7 +62,7 @@ describe("public status ticket amounts", () => {
     ]);
   });
 
-  it("keeps the payment page ticket subtotal delegated to the shared calculation", () => {
+  it("keeps the payment page on the line total the endpoint sends", () => {
     const page = readFileSync(
       path.resolve(process.cwd(), "src/app/(public)/enroll/payment/[ref]/page.tsx"),
       "utf8",
@@ -70,7 +70,7 @@ describe("public status ticket amounts", () => {
 
     expect(
       page,
-      "Payment page ticket subtotal must call ticketSubtotal without multiplying by quantity.",
-    ).toMatch(/const totalFee = ticketSubtotal\(\{[\s\S]*?quantity: qty,[\s\S]*?\}\);/);
+      "The status endpoint sends the line total, so the payment page must use it as it is.",
+    ).toContain("const totalFee = enrollment.fee_amount ?? 0;");
   });
 });
````


- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/__tests__/payments/discountPages.test.tsx src/__tests__/payments/statusTicketAmounts.test.ts`

Expected: FAIL. The component and helper can't be found.

- [ ] **Step 3: Implement**

Create `src/components/payments/DiscountRow.tsx`:

````tsx
import { formatCurrencySimple } from "@/lib/utils";

/** The promo discount line of an order summary. Nothing when there is none. */
export default function DiscountRow({
  amount,
  code,
  currency,
  className = "flex justify-between text-sm",
}: {
  amount: number | null | undefined;
  code?: string | null;
  /** Left out where the page shows plain numbers. */
  currency?: string;
  className?: string;
}) {
  if (!amount) return null;
  return (
    <div className={className}>
      <span>
        Promo discount{code ? ` (${code})` : ""} / <span className="font-myanmar">ပရိုမို လျှော့ဈေး</span>
      </span>
      <span className="font-medium text-[#1a6b3c]">
        -{currency ? formatCurrencySimple(amount, currency) : amount.toLocaleString()}
      </span>
    </div>
  );
}
````

Create `src/lib/payments/amountChanged.ts`:

````ts
/**
 * What a payment route says when the total is not the one the buyer was shown
 * (409, design section 5). The page shows `amount_due` and the buyer presses
 * Pay again; nothing is charged until they do.
 */
export type ChangedAmounts = {
  ticket_subtotal: number;
  discount_amount: number;
  platform_fee: number;
  total_amount: number;
  /** What the next payment asks for: the total, or a part-paid order's balance. */
  amount_due: number;
};

export function changedAmounts(body: unknown): ChangedAmounts | null {
  const b = body as (ChangedAmounts & { code?: string }) | null;
  if (b?.code !== "total_changed" && b?.code !== "price_changed") return null;
  return typeof b.amount_due === "number" ? b : null;
}
````

Modify `src/app/(public)/enroll/[slug]/checkout/page.tsx`:

````diff
diff --git a/src/app/(public)/enroll/[slug]/checkout/page.tsx b/src/app/(public)/enroll/[slug]/checkout/page.tsx
index d9f5f0a..849e95e 100644
--- a/src/app/(public)/enroll/[slug]/checkout/page.tsx
+++ b/src/app/(public)/enroll/[slug]/checkout/page.tsx
@@ -18,12 +18,17 @@ import {
   resolveProtectedGate,
   type GateState,
 } from "@/lib/enrollment/protectedGate";
+import { changedAmounts, type ChangedAmounts } from "@/lib/payments/amountChanged";
+import DiscountRow from "@/components/payments/DiscountRow";
 
 // ─── Types ────────────────────────────────────────────────────────────────────
 
 interface EnrollmentSummary {
   enrollment_ref: string;
   status: string;
+  discount_amount: number;
+  promo_code: string | null;
+  platform_fee: number;
   total_amount: number;
   items: { class_id: string | null; level: string; quantity: number; fee_amount: number; pack_size?: number }[];
   event_name: string;
@@ -284,6 +289,8 @@ function CheckoutForm() {
   const ref = searchParams.get("ref") ?? "";
 
   const [summary, setSummary] = useState<EnrollmentSummary | null>(null);
+  // Kept apart from `summary`: replacing that would reload the form and clear it.
+  const [newAmounts, setNewAmounts] = useState<ChangedAmounts | null>(null);
   const [fields, setFields] = useState<FormField[]>([]);
   const [loadError, setLoadError] = useState<string | null>(null);
 
@@ -477,10 +484,15 @@ function CheckoutForm() {
       const intentRes = await fetch("/api/public/payments/stripe/intent", {
         method: "POST",
         headers: { "Content-Type": "application/json" },
-        body: JSON.stringify({ enrollmentRef: ref }),
+        body: JSON.stringify({
+          enrollmentRef: ref,
+          expected_total: newAmounts?.amount_due ?? summary?.total_amount,
+        }),
       });
       if (!intentRes.ok) {
         const d = await intentRes.json();
+        const changed = changedAmounts(d);
+        if (changed) setNewAmounts(changed);
         throw new Error(d.message ?? "Payment setup failed. Please try again.");
       }
       const intentData = await intentRes.json();
@@ -548,6 +560,8 @@ function CheckoutForm() {
     );
   }
 
+  const amounts = newAmounts ?? summary;
+
   return (
     <TrustedOfficialShell orgName={summary.event_name} logoUrl={summary.logo_url} brandColor={summary.brand_color} step={1}>
       {/* Order summary card */}
@@ -558,6 +572,23 @@ function CheckoutForm() {
             <span>{(item.fee_amount * item.quantity).toLocaleString()}</span>
           </div>
         ))}
+        <DiscountRow
+          amount={amounts.discount_amount}
+          code={summary.promo_code}
+          className="mt-1 flex justify-between text-[11.5px] text-gray-500"
+        />
+        {amounts.platform_fee > 0 && (
+          <div className="mt-1 flex justify-between text-[11.5px] text-gray-500">
+            <span>Online Platform Fee / <span className="font-myanmar">အွန်လိုင်း ဝန်ဆောင်ခ</span></span>
+            <span>{amounts.platform_fee.toLocaleString()}</span>
+          </div>
+        )}
+        {(newAmounts || amounts.discount_amount > 0 || amounts.platform_fee > 0) && (
+          <div className="mt-1 flex justify-between text-[12.5px] font-bold" style={{ color: "#0f1f42" }}>
+            <span>Total</span>
+            <span>{amounts.total_amount.toLocaleString()}</span>
+          </div>
+        )}
         <p className="text-[10px] mt-1" style={{ color: "#9a9484" }}>{summary.event_name}</p>
       </div>
 
````

Modify `src/app/(public)/enroll/[slug]/checkout/payment/page.tsx`:

````diff
diff --git a/src/app/(public)/enroll/[slug]/checkout/payment/page.tsx b/src/app/(public)/enroll/[slug]/checkout/payment/page.tsx
index ca404c7..f62eb6b 100644
--- a/src/app/(public)/enroll/[slug]/checkout/payment/page.tsx
+++ b/src/app/(public)/enroll/[slug]/checkout/payment/page.tsx
@@ -9,6 +9,8 @@ import TrustedOfficialShell from "@/components/enrollment/TrustedOfficialShell";
 import QRPaymentModal from "@/components/payments/QRPaymentModal";
 import { normaliseMmqrProvider, type MmqrProvider } from "@/lib/mmqrProvider";
 import PayNowQrSaveButton from "@/components/payments/PayNowQrSaveButton";
+import { changedAmounts } from "@/lib/payments/amountChanged";
+import DiscountRow from "@/components/payments/DiscountRow";
 
 const stripePromise = loadStripe(process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY!);
 
@@ -283,8 +285,8 @@ function PayNowTab({
 // ─── Bank Transfer Section ────────────────────────────────────────────────────
 
 function BankTransferSection({
-  enrollmentRef, bankAccounts, totalAmount, slug,
-}: { enrollmentRef: string; bankAccounts: BankAccount[]; totalAmount: number; slug: string }) {
+  enrollmentRef, bankAccounts, totalAmount, slug, onAmountChanged,
+}: { enrollmentRef: string; bankAccounts: BankAccount[]; totalAmount: number; slug: string; onAmountChanged: (amountDue: number) => void }) {
   const router = useRouter();
   const [files, setFiles] = useState<File[]>([]);
   const [uploading, setUploading] = useState(false);
@@ -296,11 +298,14 @@ function BankTransferSection({
     setError(null);
     const fd = new FormData();
     fd.append("enrollment_ref", enrollmentRef);
+    fd.append("expected_total", String(totalAmount));
     files.forEach((f) => fd.append("proof_image", f));
     try {
       const res = await fetch("/api/public/payments/upload", { method: "POST", body: fd });
       if (!res.ok) {
         const d = await res.json();
+        const changed = changedAmounts(d);
+        if (changed) onAmountChanged(changed.amount_due);
         setError(d.message ?? "Upload failed. Please try again.");
         setUploading(false);
         return;
@@ -430,8 +435,8 @@ function HitPayMethodRow({
 // ─── HitPay Section ───────────────────────────────────────────────────────────
 
 function HitPaySection({
-  enrollmentRef, totalAmount, slug,
-}: { enrollmentRef: string; totalAmount: number; slug: string }) {
+  enrollmentRef, totalAmount, slug, onAmountChanged,
+}: { enrollmentRef: string; totalAmount: number; slug: string; onAmountChanged: (amountDue: number) => void }) {
   const router = useRouter();
   const [expanded, setExpanded] = useState<"paynow" | "card" | null>("paynow");
   const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
@@ -469,10 +474,12 @@ function HitPaySection({
       const res = await fetch("/api/public/payments/hitpay", {
         method: "POST",
         headers: { "Content-Type": "application/json" },
-        body: JSON.stringify({ enrollmentRef, method: "paynow_online" }),
+        body: JSON.stringify({ enrollmentRef, method: "paynow_online", expected_total: totalAmount }),
       });
       const data = await res.json();
       if (!res.ok) {
+        const changed = changedAmounts(data);
+        if (changed) onAmountChanged(changed.amount_due);
         setError(data.message ?? "Failed to generate QR. Please try again.");
         setLoading(false);
         return;
@@ -495,10 +502,12 @@ function HitPaySection({
       const res = await fetch("/api/public/payments/hitpay", {
         method: "POST",
         headers: { "Content-Type": "application/json" },
-        body: JSON.stringify({ enrollmentRef, method: "card", redirectUrl }),
+        body: JSON.stringify({ enrollmentRef, method: "card", redirectUrl, expected_total: totalAmount }),
       });
       const data = await res.json();
       if (!res.ok) {
+        const changed = changedAmounts(data);
+        if (changed) onAmountChanged(changed.amount_due);
         setError(data.message ?? "Failed to initiate card payment. Please try again.");
         setLoading(false);
         return;
@@ -642,6 +651,7 @@ function PaymentContent() {
   const [tab, setTab] = useState<"card" | "paynow">("card");
   const [clientSecret, setClientSecret] = useState<string | null>(null);
   const [totalAmount, setTotalAmount] = useState(0);
+  const [discount, setDiscount] = useState<{ amount: number; code: string | null }>({ amount: 0, code: null });
   const [orgName, setOrgName] = useState("");
   const [logoUrl, setLogoUrl] = useState<string | null>(null);
   const [brandColor, setBrandColor] = useState<string | null>(null);
@@ -690,6 +700,7 @@ function PaymentContent() {
       .then((r) => r.json())
       .then((d) => {
         setTotalAmount(d.total_amount ?? 0);
+        setDiscount({ amount: d.discount_amount ?? 0, code: d.promo_code ?? null });
         setOrgName(d.event_name ?? "");
         setLogoUrl(d.logo_url ?? null);
         setBrandColor(d.brand_color ?? null);
@@ -743,6 +754,11 @@ function PaymentContent() {
         <span className="text-[11.5px]" style={{ color: "#8b8f9a" }}>Total due</span>
         <span className="text-[19px] font-extrabold" style={{ color: "#0f1f42" }}>{totalAmount.toLocaleString()}</span>
       </div>
+      <DiscountRow
+        amount={discount.amount}
+        code={discount.code}
+        className="-mt-3 mb-5 flex justify-between px-4 text-[11.5px] text-gray-500"
+      />
 
       {paymentMode === "stripe" && clientSecret ? (
         <>
@@ -787,9 +803,10 @@ function PaymentContent() {
           bankAccounts={bankAccounts}
           totalAmount={totalAmount}
           slug={params.slug}
+          onAmountChanged={setTotalAmount}
         />
       ) : paymentMode === "hitpay" ? (
-        <HitPaySection enrollmentRef={ref} totalAmount={totalAmount} slug={params.slug} />
+        <HitPaySection enrollmentRef={ref} totalAmount={totalAmount} slug={params.slug} onAmountChanged={setTotalAmount} />
       ) : isQRMode ? (
         <>
           <button
@@ -806,6 +823,7 @@ function PaymentContent() {
             <QRPaymentModal
               enrollmentRef={ref}
               amount={totalAmount}
+              onAmountChanged={setTotalAmount}
               studentName={studentName}
               receiverName={orgName}
               provider={qrProvider as MmqrProvider | "paypay"}
````

Modify `src/app/(public)/enroll/[slug]/checkout/success/page.tsx`:

````diff
diff --git a/src/app/(public)/enroll/[slug]/checkout/success/page.tsx b/src/app/(public)/enroll/[slug]/checkout/success/page.tsx
index 6037781..7ffa372 100644
--- a/src/app/(public)/enroll/[slug]/checkout/success/page.tsx
+++ b/src/app/(public)/enroll/[slug]/checkout/success/page.tsx
@@ -17,6 +17,7 @@ import { buildTicketPdf } from "@/lib/tickets/render/ticketPdf";
 import type { TicketRenderContext } from "@/lib/tickets/render/types";
 import OpenMyTickets from "@/components/enroll/OpenMyTickets";
 import { accountTicketCountOf } from "@/lib/tickets/accountTickets";
+import DiscountRow from "@/components/payments/DiscountRow";
 
 interface TicketData {
   jti: string;
@@ -35,6 +36,8 @@ interface EnrollmentData {
   student_name_en: string;
   total_amount: number;
   ticket_subtotal?: number;
+  discount_amount?: number;
+  promo_code?: string | null;
   platform_fee?: number;
   items: { level: string; quantity: number; fee_amount: number }[];
   event_name: string;
@@ -428,6 +431,11 @@ function SuccessContent() {
         className="rounded-[9px] p-4 mb-5"
         style={{ background: "#ffffff", border: "1px solid #e3e0d6" }}
       >
+        <DiscountRow
+          amount={data.discount_amount}
+          code={data.promo_code}
+          className="mb-2 flex justify-between text-[12px] text-gray-500"
+        />
         <div className="flex justify-between text-[12px] mb-2">
           <span style={{ color: "#8b8f9a" }}>Amount paid</span>
           <span className="font-bold" style={{ color: "#0f1f42" }}>
@@ -601,6 +609,21 @@ function SuccessContent() {
                   </div>
                 </div>
 
+                {(data.discount_amount ?? 0) > 0 && (
+                  <div
+                    style={{
+                      display: "flex",
+                      justifyContent: "space-between",
+                      alignItems: "center",
+                      padding: "0 14px 8px",
+                      fontSize: "12.5px",
+                      color: "#6b7280",
+                    }}
+                  >
+                    <span>Promo discount{data.promo_code ? ` (${data.promo_code})` : ""}</span>
+                    <span style={{ color: "#1a6b3c" }}>-{(data.discount_amount ?? 0).toLocaleString()}</span>
+                  </div>
+                )}
                 {(data.platform_fee ?? 0) > 0 && (
                   <div
                     style={{
````

Modify `src/app/(public)/enroll/[slug]/status/StatusClient.tsx`:

````diff
diff --git a/src/app/(public)/enroll/[slug]/status/StatusClient.tsx b/src/app/(public)/enroll/[slug]/status/StatusClient.tsx
index ec692b0..7885fe3 100644
--- a/src/app/(public)/enroll/[slug]/status/StatusClient.tsx
+++ b/src/app/(public)/enroll/[slug]/status/StatusClient.tsx
@@ -5,6 +5,7 @@ import { useParams, useSearchParams } from "next/navigation";
 import { formatCurrencySimple, formatAmount } from "@/lib/utils";
 import type { StatusPageCopy } from "@/lib/enrollment/statusPageCopy";
 import type { EnrollmentStatus, PaymentStatus } from "@/types/database";
+import DiscountRow from "@/components/payments/DiscountRow";
 
 // ─── Types ────────────────────────────────────────────────────────────────────
 
@@ -15,6 +16,8 @@ export interface StatusInfo {
   class_level: string | null;
   fee_amount: number | null;
   fee_formatted: string | null;
+  discount_amount?: number;
+  promo_code?: string | null;
   currency: string;
   status: EnrollmentStatus;
   status_label_en: string;
@@ -379,6 +382,7 @@ export function StatusResult({
               <span className="font-myanmar font-semibold text-gray-700">{feeMm} ကျပ်</span>
             </div>
           )}
+          <DiscountRow amount={data.discount_amount} code={data.promo_code} currency={currency} />
         </div>
       </div>
 
````

Modify `src/app/(public)/enroll/[slug]/success/page.tsx`:

````diff
diff --git a/src/app/(public)/enroll/[slug]/success/page.tsx b/src/app/(public)/enroll/[slug]/success/page.tsx
index abd9624..3aa41f3 100644
--- a/src/app/(public)/enroll/[slug]/success/page.tsx
+++ b/src/app/(public)/enroll/[slug]/success/page.tsx
@@ -5,6 +5,7 @@ import { Suspense, useEffect, useState } from "react";
 import { useParams, useSearchParams } from "next/navigation";
 import { formatCurrencySimple, formatAmount } from "@/lib/utils";
 import type { ClassStatus } from "@/types/database";
+import DiscountRow from "@/components/payments/DiscountRow";
 
 // ─── Types ────────────────────────────────────────────────────────────────────
 
@@ -14,6 +15,8 @@ interface EnrollmentInfo {
   student_name_mm: string | null;
   class_level: string | null;
   fee_amount: number | null;
+  discount_amount?: number;
+  promo_code?: string | null;
   fee_formatted: string | null;
   status: string;
   status_label_en: string;
@@ -237,8 +240,10 @@ function SuccessPage() {
     );
   }
 
-  const feeEn = enrollment.fee_amount != null ? formatCurrencySimple(enrollment.fee_amount, currency) : null;
-  const feeMm = enrollment.fee_amount != null && currency === "MMK" ? formatAmount(enrollment.fee_amount) : null;
+  // What the buyer is told to transfer, so it is after any promo discount.
+  const net = enrollment.fee_amount != null ? enrollment.fee_amount - (enrollment.discount_amount ?? 0) : null;
+  const feeEn = net != null ? formatCurrencySimple(net, currency) : null;
+  const feeMm = net != null && currency === "MMK" ? formatAmount(net) : null;
 
   return (
     <div className="mx-auto max-w-lg">
@@ -308,6 +313,12 @@ function SuccessPage() {
             {feeMm && orgType !== "event" && (
               <p className="font-myanmar text-sm text-gray-500">{feeMm} ကျပ်</p>
             )}
+            <DiscountRow
+              amount={enrollment.discount_amount}
+              code={enrollment.promo_code}
+              currency={currency}
+              className="flex gap-2 text-sm text-gray-500"
+            />
           </div>
         </div>
       </div>
````

Modify `src/app/(public)/enroll/payment/[ref]/page.tsx`:

````diff
diff --git a/src/app/(public)/enroll/payment/[ref]/page.tsx b/src/app/(public)/enroll/payment/[ref]/page.tsx
index 40dcc19..7e39441 100644
--- a/src/app/(public)/enroll/payment/[ref]/page.tsx
+++ b/src/app/(public)/enroll/payment/[ref]/page.tsx
@@ -24,8 +24,8 @@ import type { QrMap, TicketData, TicketRenderContext } from "@/lib/tickets/rende
 import type { SponsorPlacements } from "@/types/database";
 import { normaliseMmqrProvider, type MmqrProvider } from "@/lib/mmqrProvider";
 import { jsPDF } from "jspdf";
-import { computePlatformFee, displayTotals } from "@/server/payments/platformFee";
-import { ticketSubtotal } from "@/lib/payments/statusTicketAmounts";
+import { changedAmounts } from "@/lib/payments/amountChanged";
+import DiscountRow from "@/components/payments/DiscountRow";
 // ─── Types ────────────────────────────────────────────────────────────────────
 
 interface CartItem {
@@ -64,8 +64,11 @@ interface EnrollmentInfo {
   telegram_bot_username?: string | null;
   payment_mode?: "bank_transfer" | "mmqr" | "stripe" | "paypay" | "hitpay";
   mmqr_provider?: MmqrProvider;
-  platform_fee_mode?: string | null;
-  platform_fee_amount?: number | null;
+  // Worked out by the server, from the saved price once payment has started.
+  discount_amount: number;
+  promo_code: string | null;
+  platform_fee: number;
+  total_amount: number;
   class_image_url?: string | null;
   items?: CartItem[] | null;
   payment?: {
@@ -78,6 +81,11 @@ interface EnrollmentInfo {
   } | null;
 }
 
+/** What the next payment asks for: a part-paid order's balance, else the total. */
+function amountDue(order: EnrollmentInfo): number {
+  return (order.status === "partial_payment" && order.payment?.remaining_amount) || order.total_amount;
+}
+
 interface AvailableClass {
   id: string;
   level: string;
@@ -294,8 +302,13 @@ function UploadSection({
   onUploadSuccess,
   isPartialReUpload,
   orgType,
+  amountDue,
+  onAmountChanged,
 }: {
   enrollmentRef: string;
+  /** What the page tells the buyer to transfer. */
+  amountDue: number;
+  onAmountChanged: () => void;
   onUploadSuccess: () => void;
   isPartialReUpload?: boolean;
   orgType: string;
@@ -371,6 +384,7 @@ function UploadSection({
     try {
       const formData = new FormData();
       formData.append("enrollment_ref", enrollmentRef);
+      formData.append("expected_total", String(amountDue));
       for (const file of selectedFiles) {
         formData.append("proof_image", file);
       }
@@ -401,6 +415,9 @@ function UploadSection({
       );
 
       if (!result.ok) {
+        // The chosen receipts stay selected; the buyer checks the new amount and
+        // presses the button again.
+        if (changedAmounts(result.body)) onAmountChanged();
         setUploadError({
           en: result.body.message || "Upload failed. Please try again.",
           mm: result.body.message_mm || "တင်သွင်းမှု မအောင်မြင်ပါ။ ထပ်မံကြိုးစားပါ။",
@@ -814,6 +831,7 @@ function DownloadReceiptButton({
   enrollment,
   orgType,
   totalFee,
+  discount,
   platformFee,
   feeFormatted,
   isCart,
@@ -823,8 +841,9 @@ function DownloadReceiptButton({
 }: {
   enrollment: EnrollmentInfo;
   orgType: string;
-  /** Tickets only. The fee is its own line so the rows sum to the total. */
+  /** Tickets before the discount. Discount and fee have their own lines, so the rows sum to the total. */
   totalFee: number;
+  discount: number;
   platformFee: number;
   feeFormatted: string;
   isCart: boolean;
@@ -1054,6 +1073,13 @@ function DownloadReceiptButton({
                 </div>
               </div>
 
+              {discount > 0 && (
+                <div style={{ display: "flex", justifyContent: "space-between", padding: "8px 14px", fontSize: "12.5px", color: "#6b7280" }}>
+                  <span>Promo discount{enrollment.promo_code ? ` (${enrollment.promo_code})` : ""}</span>
+                  <span style={{ color: "#1a6b3c" }}>-{discount.toLocaleString()}</span>
+                </div>
+              )}
+
               {platformFee > 0 && (
                 <div style={{ display: "flex", justifyContent: "space-between", padding: "8px 14px", fontSize: "12.5px", color: "#6b7280" }}>
                   <span>Online Platform Fee</span>
@@ -1280,10 +1306,11 @@ export default function PaymentInstructionsPage() {
       const res = await fetch("/api/public/payments/stripe", {
         method: "POST",
         headers: { "Content-Type": "application/json" },
-        body: JSON.stringify({ enrollmentRef: enrollment.enrollment_ref }),
+        body: JSON.stringify({ enrollmentRef: enrollment.enrollment_ref, expected_total: amountDue(enrollment) }),
       });
       const data = await res.json();
       if (!res.ok) {
+        if (changedAmounts(data)) refreshOrder();
         setStripeError(data.message || "Failed to create payment session.");
         return;
       }
@@ -1323,10 +1350,13 @@ export default function PaymentInstructionsPage() {
       const res = await fetch("/api/public/payments/hitpay", {
         method: "POST",
         headers: { "Content-Type": "application/json" },
-        body: JSON.stringify({ enrollmentRef: params.ref, method: "paynow_online" }),
+        body: JSON.stringify({ enrollmentRef: params.ref, method: "paynow_online", expected_total: enrollment ? amountDue(enrollment) : undefined }),
       });
       const data = await res.json();
-      if (!res.ok) throw new Error(data.message ?? "Failed to generate QR.");
+      if (!res.ok) {
+        if (changedAmounts(data)) refreshOrder();
+        throw new Error(data.message ?? "Failed to generate QR.");
+      }
 
 
       const dataUrl = await QRCode.toDataURL(data.qrCode as string, { width: 360, margin: 2 });
@@ -1352,10 +1382,13 @@ export default function PaymentInstructionsPage() {
       const res = await fetch("/api/public/payments/hitpay", {
         method: "POST",
         headers: { "Content-Type": "application/json" },
-        body: JSON.stringify({ enrollmentRef: params.ref, method: "card", redirectUrl }),
+        body: JSON.stringify({ enrollmentRef: params.ref, method: "card", redirectUrl, expected_total: enrollment ? amountDue(enrollment) : undefined }),
       });
       const data = await res.json();
-      if (!res.ok) throw new Error(data.message ?? "Failed to initiate card payment.");
+      if (!res.ok) {
+        if (changedAmounts(data)) refreshOrder();
+        throw new Error(data.message ?? "Failed to initiate card payment.");
+      }
       window.location.href = data.url;
     } catch (err) {
       setHitpayError(err instanceof Error ? err.message : "Something went wrong.");
@@ -1452,7 +1485,7 @@ export default function PaymentInstructionsPage() {
     };
   }, [ticketFetch]);
 
-  const handleUploadSuccess = useCallback(() => {
+  const refreshOrder = useCallback(() => {
     fetch(`/api/public/status?ref=${encodeURIComponent(params.ref)}`)
       .then((res) => res.json())
       .then((data: EnrollmentInfo) => {
@@ -1529,7 +1562,7 @@ export default function PaymentInstructionsPage() {
           if (dest) {
             window.location.href = dest;
           } else {
-            handleUploadSuccess();
+            refreshOrder();
           }
         } else if (data.enrollmentStatus === "rejected" || data.enrollmentStatus === "cancelled") {
           clearInterval(interval);
@@ -1543,7 +1576,7 @@ export default function PaymentInstructionsPage() {
     }, 3000);
 
     return () => clearInterval(interval);
-  }, [hitpayPolling, params.ref, enrollment?.intake_slug, handleUploadSuccess]);
+  }, [hitpayPolling, params.ref, enrollment?.intake_slug, refreshOrder]);
 
   const brandHeader = schoolName ? (
     <BrandHeader schoolName={schoolName} primaryColor={primaryColor} logoUrl={logoUrl} />
@@ -1565,50 +1598,16 @@ export default function PaymentInstructionsPage() {
   const qty = enrollment.quantity ?? 1;
   const currency = enrollment.currency ?? "MMK";
   const isCart = enrollment.items != null && enrollment.items.length > 0;
-  const totalFee = ticketSubtotal({
-    items: enrollment.items,
-    fee_amount: enrollment.fee_amount,
-    quantity: qty,
-  });
-  // Ticket subtotal above; the fee is added here from the same calculator the
-  // payment routes use, so the figure shown matches what the gateway charged.
+  // All worked out by /api/public/status with the code the payment routes use,
+  // so this screen and the amount charged cannot disagree. Tickets here are
+  // before the discount.
+  const totalFee = enrollment.fee_amount ?? 0;
+  const { discount_amount: discount, platform_fee: platformFee, total_amount: grandTotal } = enrollment;
   // A "GA 3-Pack" line is quantity 1 but three tickets; the status endpoint
   // counts that. The fallback is the pre-package count.
   const ticketCount = enrollment.ticket_count ?? (isCart
     ? enrollment.items!.reduce((sum, i) => sum + i.quantity, 0)
     : qty);
-  // Once a gateway order exists its amount is fixed — the QR encodes it, and
-  // the provider will charge exactly that. Recomputing from the tenant's
-  // current settings means an admin changing the fee while an order is
-  // awaiting payment makes this screen disagree with the code the buyer is
-  // about to scan.
-  //
-  // The status endpoint returns the most recent payment row, which for a
-  // superseded KBZPay order is the live one, so its amount is the figure the
-  // buyer will actually be charged. displayTotals falls back to the configured
-  // fee whenever that amount is below the ticket subtotal — a partial-payment
-  // remainder — so a top-up row cannot be mistaken for an order total.
-  const gatewayRow = enrollment.payment
-    ? {
-        amount: enrollment.payment.total_amount ?? null,
-        platform_fee: enrollment.payment.platform_fee ?? null,
-      }
-    : null;
-
-  const { platformFee, total: grandTotal } = displayTotals(
-    totalFee,
-    gatewayRow,
-    computePlatformFee(
-      {
-        payment_mode: enrollment.payment_mode,
-        platform_fee_mode: enrollment.platform_fee_mode,
-        platform_fee_amount: enrollment.platform_fee_amount,
-      },
-      totalFee,
-      ticketCount,
-    ),
-  );
-
   const feeEn = formatCurrencySimple(grandTotal, currency);
   const feeMm = currency === "MMK" ? formatAmount(grandTotal) : null;
   const showUpload = enrollment.status === "pending_payment" || enrollment.status === "partial_payment";
@@ -1785,6 +1784,12 @@ export default function PaymentInstructionsPage() {
                 <span>Tickets ({ticketCount})</span>
                 <span>{formatCurrencySimple(totalFee, currency)}</span>
               </div>
+              <DiscountRow
+                amount={discount}
+                code={enrollment.promo_code}
+                currency={currency}
+                className="mb-2 flex items-center justify-between text-xs text-gray-500"
+              />
               <div className="mb-3 flex items-center justify-between text-xs text-gray-500">
                 <span>Online platform fee</span>
                 <span>{platformFee > 0 ? formatCurrencySimple(platformFee, currency) : "No fee"}</span>
@@ -1816,6 +1821,7 @@ export default function PaymentInstructionsPage() {
             enrollment={enrollment}
             orgType={orgType}
             totalFee={totalFee}
+            discount={discount}
             platformFee={platformFee}
             feeFormatted={feeEn}
             isCart={isCart}
@@ -1877,6 +1883,12 @@ export default function PaymentInstructionsPage() {
                   </span>
                 </div>
               )}
+              <DiscountRow
+                amount={discount}
+                code={enrollment.promo_code}
+                currency={currency}
+                className="flex justify-between text-sm text-gray-700"
+              />
               {platformFee > 0 && (
                 <div className="flex justify-between text-sm">
                   <span className="text-gray-700">Online Platform Fee / <span className="font-myanmar">အွန်လိုင်း ဝန်ဆောင်ခ</span></span>
@@ -2255,15 +2267,14 @@ export default function PaymentInstructionsPage() {
       {showQRModal && enrollment && (
         <QRPaymentModal
           enrollmentRef={enrollment.enrollment_ref}
-          amount={isPartialReUpload && enrollment.payment?.remaining_amount
-            ? enrollment.payment.remaining_amount
-            : grandTotal}
+          amount={amountDue(enrollment)}
+          onAmountChanged={refreshOrder}
           studentName={enrollment.student_name_en}
           receiverName={schoolName}
           provider={paymentMode === "paypay" ? "paypay" : mmqrProvider}
           onSuccess={() => {
             setShowQRModal(false);
-            handleUploadSuccess();
+            refreshOrder();
           }}
           onClose={() => setShowQRModal(false)}
         />
@@ -2342,7 +2353,9 @@ export default function PaymentInstructionsPage() {
             <UploadSection
               orgType={orgType}
               enrollmentRef={enrollment.enrollment_ref}
-              onUploadSuccess={handleUploadSuccess}
+              onUploadSuccess={refreshOrder}
+              amountDue={amountDue(enrollment)}
+              onAmountChanged={refreshOrder}
               isPartialReUpload={isPartialReUpload}
             />
           </div>
````

Modify `src/app/(public)/status/StatusLookupClient.tsx`:

````diff
diff --git a/src/app/(public)/status/StatusLookupClient.tsx b/src/app/(public)/status/StatusLookupClient.tsx
index 1091795..5649d27 100644
--- a/src/app/(public)/status/StatusLookupClient.tsx
+++ b/src/app/(public)/status/StatusLookupClient.tsx
@@ -4,6 +4,7 @@ import { Suspense, useEffect, useState, useCallback } from "react";
 import { useSearchParams } from "next/navigation";
 import Link from "next/link";
 import type { StatusLookupCopy } from "@/lib/enrollment/orderWording";
+import DiscountRow from "@/components/payments/DiscountRow";
 
 // ─── Types ────────────────────────────────────────────────────────────────────
 
@@ -21,6 +22,9 @@ export interface StatusResponse {
   class_level: string | null;
   fee_amount: number | null;
   fee_formatted: string | null;
+  currency?: string;
+  discount_amount?: number;
+  promo_code?: string | null;
   status: string;
   status_label_en: string;
   status_label_mm: string;
@@ -252,6 +256,12 @@ export function EnrollmentDetails({ data, personLabel }: CardProps) {
           <span className="font-myanmar font-semibold text-gray-900">{data.fee_formatted}</span>
         </div>
       )}
+      <DiscountRow
+        amount={data.discount_amount}
+        code={data.promo_code}
+        currency={data.currency ?? "MMK"}
+        className="flex justify-between text-sm text-gray-500"
+      />
     </div>
   );
 }
````

Modify `src/app/admin/payments/page.tsx`:

````diff
diff --git a/src/app/admin/payments/page.tsx b/src/app/admin/payments/page.tsx
index 4eb0364..e6c5cdd 100644
--- a/src/app/admin/payments/page.tsx
+++ b/src/app/admin/payments/page.tsx
@@ -27,7 +27,10 @@ interface PendingItem {
   proof_signed_url: string | null;
   proof_signed_urls: string[];
   items: CartItem[] | null;
+  /** Tickets after any promo discount. */
   total_fee: number;
+  discount_amount: number;
+  promo_code: string | null;
 }
 
 interface FormFieldDef {
@@ -565,7 +568,7 @@ function ReviewModal({
   const tl = useTenantLabels();
   const [fullscreenImgIndex, setFullscreenImgIndex] = useState<number | null>(null);
   const [formFields, setFormFields] = useState<FormFieldDef[]>([]);
-  const { enrollment, payment, class_level, intake_name, proof_signed_urls, items, total_fee } = item;
+  const { enrollment, payment, class_level, intake_name, proof_signed_urls, items, total_fee, discount_amount, promo_code } = item;
   const isCart = items != null && items.length > 0;
   const submitted = payment?.created_at ?? enrollment.enrolled_at;
   const imageUrls = proof_signed_urls?.length ? proof_signed_urls : item.proof_signed_url ? [item.proof_signed_url] : [];
@@ -710,6 +713,12 @@ function ReviewModal({
                         <span className="text-white font-medium">{formatCurrencySimple(ci.subtotal, tl.currency)}</span>
                       </div>
                     ))}
+                    {discount_amount > 0 && (
+                      <div className="flex justify-between text-sm text-white/70">
+                        <span>Promo discount ({promo_code ?? "—"})</span>
+                        <span>-{formatCurrencySimple(discount_amount, tl.currency)}</span>
+                      </div>
+                    )}
                     <div className="border-t border-white/10 pt-1.5 flex justify-between text-sm font-semibold">
                       <span className="text-white/50">
                         Total ({items.reduce((s, i) => s + i.quantity, 0)} tickets)
@@ -728,6 +737,11 @@ function ReviewModal({
                   </span>
                 </InfoRow>
               )}
+              {!isCart && discount_amount > 0 && (
+                <InfoRow label="Promo Discount">
+                  {promo_code ?? "—"} (-{formatCurrencySimple(discount_amount, tl.currency)})
+                </InfoRow>
+              )}
               <InfoRow label="Intake">{intake_name || "—"}</InfoRow>
               <InfoRow label="Enrollment Status">
                 <StatusBadge status={enrollment.status} />
````

Modify `src/app/admin/students/page.tsx`:

````diff
diff --git a/src/app/admin/students/page.tsx b/src/app/admin/students/page.tsx
index 024902a..94369d2 100644
--- a/src/app/admin/students/page.tsx
+++ b/src/app/admin/students/page.tsx
@@ -28,7 +28,11 @@ interface StudentRow {
   enrolled_at: string;
   class_level: JlptLevel;
   intake_name: string;
+  /** Tickets after any promo discount. */
   fee_amount: number;
+  ticket_subtotal: number;
+  discount_amount: number;
+  promo_code: string | null;
   quantity: number;
   items?: { class_level: string; quantity: number; fee_amount: number; subtotal: number }[] | null;
   telegram_linked: boolean;
@@ -71,6 +75,8 @@ interface StudentDetail {
   class_level: string | null;
   intake_name: string | null;
   fee_amount: number | null;
+  discount_amount: number;
+  promo_code: string | null;
   items?: { class_level: string; quantity: number; fee_amount: number; subtotal: number }[] | null;
   runners?: RunnerRow[];
   payment: {
@@ -474,6 +480,12 @@ function StudentDetailModal({
                         : "—"
                     }
                   />
+                  {detail.discount_amount > 0 && (
+                    <DetailRow
+                      label="Promo code"
+                      value={`${detail.promo_code ?? "—"} (-${formatCurrencySimple(detail.discount_amount, tl.currency)})`}
+                    />
+                  )}
 
                   {/* Physical ticket hand-over (events only) */}
                   {!isLanguageSchool && (
@@ -1415,6 +1427,12 @@ export default function StudentsPage() {
         ? exportFields.map((f) => f.field_label)
         : ["Name", "Phone", "Email"];
 
+      // Only when an order used a code, so other exports keep their columns.
+      const hasDiscounts = rows.some((s) => s.discount_amount > 0);
+      const discountCells = (s: StudentRow): (string | number | null)[] =>
+        hasDiscounts ? [s.promo_code ?? "", s.discount_amount, s.fee_amount] : [];
+      const emptyDiscountCells = hasDiscounts ? [null, null, null] : [];
+
       const headers = [
         "No",
         ...formHeadersExport,
@@ -1422,6 +1440,8 @@ export default function StudentsPage() {
         tl.class,
         "Qty",
         `${tl.fee} (${tl.currency})`,
+        // Ticket prices above are before the discount; these are per order.
+        ...(hasDiscounts ? ["Promo code", `Discount (${tl.currency})`, `After discount (${tl.currency})`] : []),
         tl.intake,
         "Status",
         // Physical ticket hand-over (events only): when, and by whom.
@@ -1457,6 +1477,7 @@ export default function StudentsPage() {
                 ci.class_level,
                 ci.quantity,
                 ci.subtotal,
+                ...discountCells(s),
                 s.intake_name,
                 s.status,
                 ...collectedCells(s),
@@ -1469,6 +1490,7 @@ export default function StudentsPage() {
                 ci.class_level,
                 ci.quantity,
                 ci.subtotal,
+                ...emptyDiscountCells,
                 null, null, ...emptyCollectedCells, null, null,
               ]);
             }
@@ -1480,7 +1502,8 @@ export default function StudentsPage() {
             s.enrollment_ref,
             s.class_level,
             s.quantity,
-            s.fee_amount,
+            s.ticket_subtotal,
+            ...discountCells(s),
             s.intake_name,
             s.status,
             ...collectedCells(s),
@@ -1953,6 +1976,11 @@ export default function StudentsPage() {
                             ) : (
                               <span className="text-gray-700">{formatCurrencySimple(student.fee_amount, tl.currency)}</span>
                             )}
+                            {student.discount_amount > 0 && (
+                              <div className="text-[10px] text-emerald-700">
+                                {student.promo_code} -{formatCurrencySimple(student.discount_amount, tl.currency)}
+                              </div>
+                            )}
                           </td>
 
                           {/* Intake/Event */}
````

Modify `src/components/payments/QRPaymentModal.tsx`:

````diff
diff --git a/src/components/payments/QRPaymentModal.tsx b/src/components/payments/QRPaymentModal.tsx
index e5dc74a..93f7f8b 100644
--- a/src/components/payments/QRPaymentModal.tsx
+++ b/src/components/payments/QRPaymentModal.tsx
@@ -6,6 +6,7 @@ import { formatCurrencySimple } from "@/lib/utils";
 import MmqrCard from "@/components/payments/MmqrCard";
 import CbMmqrCard from "@/components/payments/CbMmqrCard";
 import { renderCardPng } from "@/components/payments/mmqrCardImage";
+import { changedAmounts } from "@/lib/payments/amountChanged";
 
 // ─── Types ────────────────────────────────────────────────────────────────────
 
@@ -111,6 +112,8 @@ interface QRPaymentModalProps {
   receiverName: string;
   onSuccess: () => void;
   onClose: () => void;
+  /** The order's amount is no longer `amount`; the parent shows the new one. */
+  onAmountChanged?: (amountDue: number) => void;
   provider?: QRProvider;
 }
 
@@ -126,6 +129,7 @@ export default function QRPaymentModal({
   receiverName,
   onSuccess,
   onClose,
+  onAmountChanged,
   provider = "mmpay",
 }: QRPaymentModalProps) {
   const apiBase = paymentApiBase(provider);
@@ -165,6 +169,29 @@ export default function QRPaymentModal({
     onSuccessRef.current = onSuccess;
   }, [onSuccess]);
 
+  // Refs for the same reason: a new amount must not create an order by itself.
+  // The buyer presses Try again, and that request carries the new amount.
+  const expectedRef = useRef(amount);
+  const onAmountChangedRef = useRef(onAmountChanged);
+  useEffect(() => {
+    expectedRef.current = amount;
+    onAmountChangedRef.current = onAmountChanged;
+  }, [amount, onAmountChanged]);
+
+  const showCreateError = useCallback(
+    (body: { message?: string }) => {
+      const changed = changedAmounts(body);
+      if (changed) {
+        expectedRef.current = changed.amount_due;
+        onAmountChangedRef.current?.(changed.amount_due);
+      }
+      const message = body.message || "Failed to generate QR code.";
+      setErrorMsg(changed ? `${message} (${formatCurrencySimple(changed.amount_due, currency)})` : message);
+      setState("error");
+    },
+    [currency],
+  );
+
   // Creation must happen once per enrollment, not once per effect run. React
   // StrictMode double-invokes effects in development, which produced two
   // orders seconds apart with the first left SUPERSEDED or FAILED — and the
@@ -282,13 +309,11 @@ export default function QRPaymentModal({
         const res = await fetch(apiBase, {
           method: "POST",
           headers: { "Content-Type": "application/json" },
-          body: JSON.stringify({ enrollmentRef }),
+          body: JSON.stringify({ enrollmentRef, expected_total: expectedRef.current }),
         });
 
         if (!res.ok) {
-          const body = await res.json().catch(() => ({}));
-          setErrorMsg(body.message || "Failed to generate QR code.");
-          setState("error");
+          showCreateError(await res.json().catch(() => ({})));
           return;
         }
 
@@ -355,7 +380,7 @@ export default function QRPaymentModal({
     // This does not change when the effect re-runs: startPolling is already a
     // dependency and is itself a useCallback over [onSuccess, apiBase], so an
     // unstable onSuccess already re-triggered this effect through it.
-  }, [enrollmentRef, startPolling, apiBase, providerLogoUrl, provider]);
+  }, [enrollmentRef, startPolling, apiBase, providerLogoUrl, provider, showCreateError]);
 
   function handleRetry() {
     // The old poller is NOT stopped here: startPolling stops it when the new QR
@@ -377,7 +402,7 @@ export default function QRPaymentModal({
         const res = await fetch(apiBase, {
           method: "POST",
           headers: { "Content-Type": "application/json" },
-          body: JSON.stringify({ enrollmentRef }),
+          body: JSON.stringify({ enrollmentRef, expected_total: expectedRef.current }),
         });
         if (paidRef.current) return;
 
@@ -385,8 +410,7 @@ export default function QRPaymentModal({
           const body = await res.json().catch(() => ({}));
           if (paidRef.current) return;
           failRetry();
-          setErrorMsg(body.message || "Failed to generate QR code.");
-          setState("error");
+          showCreateError(body);
           return;
         }
 
````


- [ ] **Step 4: Run every check**

```bash
npm test
npx tsc --noEmit
npm run lint
npm run build
```

Expected: all exit 0. Don't build while a dev server is running in the same folder.

- [ ] **Step 5: Commit**

```bash
git add src/app src/components src/lib src/__tests__
git commit -m "feat(promo): show the discount and confirm a changed total"
```

---

### Task 7: Prove what the scratch copy could not

No new code unless a check fails.

- [ ] **Step 1: Two buyers at once, on the local stack**

Run: `npm run test:db -- promo-codes` five times.

Expected: 31 passed each time. The tests "gives the last use to only one of two buyers at once" and "whichever of the two calls wins" use separate connections, so here they race for real.

- [ ] **Step 2: Show the owner the migration, then apply it to the dev database**

The CLI must be linked to EduEnroll-dev (`fnfvwzwrdsnmwxunciti`). Show the SQL and the output of `npx supabase db push --dry-run`, and wait for a clear yes before `npx supabase db push`. Never link to production.

Do this **before** the PR merges. The `dev` and `staging` sites share this database, and the new code can't take payments without it.

- [ ] **Step 3: Check grants and order queries on dev**

```sql
SELECT grantee, table_name, string_agg(privilege_type, ', ' ORDER BY privilege_type)
  FROM information_schema.role_table_grants
 WHERE table_name IN ('promo_settings', 'promo_codes', 'promo_redemptions', 'promo_redemption_lines')
 GROUP BY 1, 2 ORDER BY 2, 1;
```

Expected: nothing for `anon`; `authenticated` can only read the two redemption tables and has nothing on `promo_settings`.

Then run the app locally against dev and open the student list, one student, pending payments, a status page and a checkout page. Each must load.

- [ ] **Step 4: Look at a discounted order in the browser**

Use a test tenant on dev. No page can create a code yet, so show the owner this SQL first and run it only after a yes:

```sql
UPDATE promo_settings SET enabled_at = now();
INSERT INTO promo_codes (tenant_id, code, discount_type, discount_value)
VALUES ('<test tenant id>', 'TEST10', 'percent', 10);
-- After placing a new test order:
SELECT * FROM apply_promo_code('<order id>', '<test tenant id>', 'TEST10');
```

Turning codes on also starts saving prices for every new dev and staging order. The staging site still runs the old code, so don't take staging test payments until it is off again.

Check `/enroll/payment/[ref]` and the checkout pages at desktop and phone width: the discount line, the total, and the amount in the QR. In a second tab run `SELECT remove_promo_code('<order id>', '<test tenant id>')`, then press Pay in the first. It must show the new total and start no payment.

Finish with `UPDATE promo_settings SET enabled_at = NULL;`.

- [ ] **Step 5: Open the pull request into `dev`**

The description must say, first: **apply the migration before this code, on every database. Without it every payment fails with "We could not confirm the price just now".** It must also list what people can notice (see Scope), and that promo codes stay off until all four PRs are live. Request `@codex review`. The owner merges.
