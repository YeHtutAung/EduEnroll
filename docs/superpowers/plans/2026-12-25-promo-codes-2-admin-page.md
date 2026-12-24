# Promo Codes PR 2: Admin Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each tenant's owner can create, edit, pause and delete their own promo codes at `/admin/promo-codes`, and see what each code brought in. Staff can look but not change anything.

**Architecture:** The tables, access rules and locks already exist from PR 1. This PR adds one read-only database function that adds up results, a file of shared rules used by both the API and the form, two API routes, and the page. Every read and write of codes runs as the signed-in user, so the database's row-level security backs each check in the app.

**Tech Stack:** Next.js 14 App Router, TypeScript, Supabase Postgres, Tailwind, Vitest.

**Spec:** [Promo codes: design](../specs/2026-12-24-promo-codes-design.md), approved 2026-12-24. This plan covers rules R1–R3, R13 and R15, and "Admin: Promo codes" in section 7.

---

## Scope

This is PR 2 of four. It needs PR 1 (#538) merged into `dev`.

**What people see after this PR:** a "Promo codes" item in every tenant's sidebar. Buyers still can't enter a code, because the code box is PR 3 and the platform switch (`promo_settings.enabled_at`) stays off.

**Not in this PR:** the buyer's code box (PR 3), Sales Analytics and GA4 (PR 4), and turning promo codes on.

## Decisions made while planning

The design left these open. The owner can change any of them when reviewing this plan.

| # | Decision | Why |
|---|---|---|
| D1 | While promo codes are off, the page is visible and says "Buyers can't use promo codes yet. You can prepare codes now; please don't share them until this message is gone." | Tenants can prepare. Without the notice they might advertise a code that doesn't work. |
| D2 | One small migration, although the design mentions only one. | Reading orders through the API stops at 1,000 rows, so a busy code would show wrong figures. The old analytics page had this fault. |
| D3 | "Ticket sales" is the whole order's tickets after the discount, without the platform fee. For a one-event code on a mixed order, that includes the other event's tickets. | It answers "what did orders using this code bring in?" |
| D4 | Ticket sales and discount given count paid (`confirmed`) orders only. Uses also count orders waiting for payment, exactly as the limit does. | "12 / 100" must agree with what buyers meet. |
| D5 | When several statuses apply, the order is Ended, Paused, Fully used, Scheduled, Active. | A paused code that has also ended should say Ended: resuming it would not help. |
| D6 | The limit can be set below the uses so far. The code then shows as Fully used. | This stops new uses. Orders already holding the code keep it (R10). |
| D7 | The signed Telegram bot can't use these routes. | R15 allows only the owner, and the bot bypasses row-level security. |

## How this plan was checked

The code below was built and run in a scratch copy of PR 1 at `6ae69c48` on 2026-12-25.

| Check | Result |
|---|---|
| Full test suite | 272 files, 4,929 tests, all pass |
| Promo database tests on the local Supabase stack | 33 pass. The 2 new ones failed before the migration was applied, as they should. |
| Migration, rollback, migration again | No errors |
| Type-check, lint of the changed folders, `next build` | Exit 0 |
| Every code block below, compared with the tested files | Identical |

**Not proven yet; Task 5 covers these:** how the page looks and works in a browser, and the function on the dev database. The Burmese words need a native speaker's review.

## Before you start

- [ ] **Check that #538 is merged**, then work in a new worktree from `origin/dev`:

```bash
git fetch origin
git log origin/dev --oneline | grep 538
git worktree add .claude/worktrees/promo-codes-2 -b feat/promo-codes-admin origin/dev
cd .claude/worktrees/promo-codes-2
git config user.email   # must be the personal address
npm ci
```

- `npm ci` changes `public/mockServiceWorker.js`. Never commit that change.
- In a nested worktree `npm run lint` finds two ESLint configs and fails. Use the command in Task 5.
- Copy `.env.test.local` from the main checkout for the database tests. It must point at the local stack, never at dev or production.
- Before each commit, run `git status` and `git diff --staged`.
- **Applying a `diff` block:** save it outside the repo and run `git apply --ignore-whitespace <file>`. If it doesn't apply, make the same edit by hand.

## File structure

| File | Responsibility |
|---|---|
| `supabase/migrations/20261226120000_promo_code_results.sql` | Add up uses, paid orders, sales and discount per code |
| `src/lib/promo/promoCode.ts` | Pure rules: checking input, Myanmar dates, locked fields, status |
| `src/lib/promo/promoCodeErrors.ts` | Database error → clear message |
| `src/app/api/admin/promo-codes/route.ts` | List and create |
| `src/app/api/admin/promo-codes/[id]/route.ts` | Edit, pause and delete |
| `src/app/admin/promo-codes/page.tsx` | Loading, saving, notices |
| `src/app/admin/promo-codes/PromoCodeList.tsx` | One card per code |
| `src/app/admin/promo-codes/PromoCodeForm.tsx` | Create and edit |
| `src/components/admin/Sidebar.tsx` | The new link |

---

### Task 1: Results per code

**Files:**

- Create: `supabase/migrations/20261226120000_promo_code_results.sql`
- Create: `supabase/rollbacks/20261226120000_promo_code_results.down.sql`
- Test: `src/__tests__/db/promo-codes.db.test.ts`

- [ ] **Step 1: Add the failing tests**

`src/__tests__/db/promo-codes.db.test.ts`:

```diff
diff --git a/src/__tests__/db/promo-codes.db.test.ts b/src/__tests__/db/promo-codes.db.test.ts
index 4ef0816..36701be 100644
--- a/src/__tests__/db/promo-codes.db.test.ts
+++ b/src/__tests__/db/promo-codes.db.test.ts
@@ -424,4 +424,47 @@ describe("access", () => {
       await expect(as(owner, (c) => c.query(`SELECT * FROM ${call}`, [order, w.tenant]))).rejects.toThrow(/permission denied for function/);
     }
   });
+
+  // ── promo_code_results (20261226120000) ──────────────────────────────────
+
+  it("adds up each code's results, counting uses as the limit does", async () => {
+    const w = await makeWorld();
+    const code = await makeCode(w, "SKY10", { max_uses: 4 });
+    const other = await makeCode(w, "NONE");
+    const orders = [];
+    for (let i = 0; i < 4; i++) {
+      orders.push(await makeOrder(w));
+      expect((await apply(orders[i], w.tenant, "SKY10")).outcome).toBe("applied");
+    }
+    await sql(`UPDATE enrollments SET status = 'confirmed' WHERE id = ANY($1)`, [[orders[0], orders[1]]]);
+    // Archiving a paid order needs its verified payment.
+    await sql(`INSERT INTO payments (enrollment_id, tenant_id, amount, status) VALUES ($1,$2,45000,'verified')`, [orders[1], w.tenant]);
+    await sql(`SELECT archive_internal_test_enrollment($1, 'promo test')`, [orders[1]]);
+    expect(await sql(`SELECT 1 FROM enrollments WHERE id = $1 AND internal_test_at IS NOT NULL`, [orders[1]])).toHaveLength(1);
+    await sql(`UPDATE enrollments SET status = 'rejected' WHERE id = $1`, [orders[2]]);
+
+    const owner = await makeUser(w.tenant, "owner");
+    const read = async () => (await as(owner, (c) => c.query(`SELECT promo_code_results($1) AS r`, [w.tenant]))).rows[0].r;
+    // One paid, one waiting. The archived and the rejected order do not count.
+    expect(await read()).toEqual({ [code]: { uses: 2, paid_orders: 1, net_sales: 45_000, discount_given: 5_000 } });
+    expect(await read()).not.toHaveProperty(other);
+
+    // The page's count and the limit agree: two uses are left, not one or three.
+    expect((await apply(await makeOrder(w), w.tenant, "SKY10")).outcome).toBe("applied");
+    expect((await apply(await makeOrder(w), w.tenant, "SKY10")).outcome).toBe("applied");
+    expect((await apply(await makeOrder(w), w.tenant, "SKY10")).outcome).toBe("used_up");
+    expect((await read())[code].uses).toBe(4);
+  });
+
+  it("shows staff their own tenant's results only, and nothing to the public", async () => {
+    const [a, b] = [await makeWorld(), await makeWorld()];
+    await makeCode(b, "THEIRS");
+    await apply(await makeOrder(b), b.tenant, "THEIRS");
+    const staff = await makeUser(a.tenant, "staff");
+    const read = `SELECT promo_code_results($1) AS r`;
+    expect((await as(staff, (c) => c.query(read, [b.tenant]))).rows[0].r).toEqual({});
+    const [{ anon }] = await sql<{ anon: boolean }>(
+      `SELECT has_function_privilege('anon', 'public.promo_code_results(uuid)', 'EXECUTE') AS anon`);
+    expect(anon).toBe(false);
+  });
 });
```

- [ ] **Step 2: Run them to see them fail**

Start Docker Desktop and the local stack first, with PR 1's migration applied.

Run: `npx vitest run --config vitest.db.config.ts src/__tests__/db/promo-codes.db.test.ts`
Expected: 2 fail with `function promo_code_results(...) does not exist`, 31 pass.

- [ ] **Step 3: Write the migration and its rollback**

`supabase/migrations/20261226120000_promo_code_results.sql`:

```sql
-- Results per promo code, for the admin Promo codes page.
-- Design: docs/superpowers/specs/2026-12-24-promo-codes-design.md, section 7
--
-- Added up here because reading the orders through the API stops at 1,000 rows.
--
-- uses           orders holding the code. Counted exactly as apply_promo_code
--                counts them, so "12 / 100" agrees with the limit buyers meet.
-- paid_orders,   confirmed orders only. net_sales is the whole order's tickets
-- net_sales,     after the discount, without the platform fee.
-- discount_given
--
-- SECURITY INVOKER: row-level security on both tables still applies.
--
-- Additive and read-only. Needs 20261225120000_promo_codes.
-- DEPLOY ORDER: apply BEFORE the code, or the Promo codes page returns 500.
-- Nothing else calls this function.
-- Rollback: supabase/rollbacks/20261226120000_promo_code_results.down.sql

BEGIN;

CREATE FUNCTION public.promo_code_results(p_tenant_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT coalesce(jsonb_object_agg(t.promo_code_id, jsonb_build_object(
           'uses', t.uses,
           'paid_orders', t.paid_orders,
           'net_sales', t.net_sales,
           'discount_given', t.discount_given)), '{}'::jsonb)
    FROM (
      SELECT r.promo_code_id,
             count(*) AS uses,
             count(*) FILTER (WHERE e.status::text = 'confirmed') AS paid_orders,
             coalesce(sum(r.ticket_subtotal::bigint - r.discount_amount)
                        FILTER (WHERE e.status::text = 'confirmed'), 0) AS net_sales,
             coalesce(sum(r.discount_amount::bigint)
                        FILTER (WHERE e.status::text = 'confirmed'), 0) AS discount_given
        FROM public.promo_redemptions r
        JOIN public.enrollments e ON e.id = r.enrollment_id AND e.tenant_id = r.tenant_id
       WHERE r.tenant_id = p_tenant_id
         AND e.status::text <> 'rejected'
         AND e.internal_test_at IS NULL
       GROUP BY r.promo_code_id
    ) t;
$$;

REVOKE ALL ON FUNCTION public.promo_code_results(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.promo_code_results(uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
```

`supabase/rollbacks/20261226120000_promo_code_results.down.sql`:

```sql
-- Undo 20261226120000_promo_code_results. Take the Promo codes page's code out
-- first: it returns 500 without this function. No data is lost.
BEGIN;
DROP FUNCTION IF EXISTS public.promo_code_results(uuid);
NOTIFY pgrst, 'reload schema';
COMMIT;
```

- [ ] **Step 4: Apply to the local stack only, and test the rollback**

```bash
P="docker exec -i supabase_db_EduEnroll psql -U postgres -v ON_ERROR_STOP=1 -q"
$P < supabase/migrations/20261226120000_promo_code_results.sql
$P < supabase/rollbacks/20261226120000_promo_code_results.down.sql
$P < supabase/migrations/20261226120000_promo_code_results.sql
```

- [ ] **Step 5: Run the tests again**

Expected: 33 pass.

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/20261226120000_promo_code_results.sql supabase/rollbacks/20261226120000_promo_code_results.down.sql src/__tests__/db/promo-codes.db.test.ts
git commit -m "feat(promo): results per promo code"
```

---

### Task 2: The rules

**Files:**

- Create: `src/lib/promo/promoCode.ts`
- Test: `src/__tests__/promo/promoCode.test.ts`

The last day is inclusive on screen, but the database refuses a code from `ends_at` on. So `ends_at` is saved as midnight **after** the last day, and shown as the day before it.

- [ ] **Step 1: Write the failing test**

`src/__tests__/promo/promoCode.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  changedFields, endDateToTimestamp, parsePromoCode, promoCodeStatus, rowToInput, startDateToTimestamp,
  timestampToEndDate, timestampToStartDate, toColumns, toView, type PromoCodeRow,
} from "@/lib/promo/promoCode";

const good = { code: "SKY10", discount_type: "percent", discount_value: 10 };
const EVENT = "11111111-1111-4111-8111-111111111111";
const error = (over: Record<string, unknown>) => {
  const r = parsePromoCode({ ...good, ...over });
  return "error" in r ? r.error : null;
};
const row = (over: Partial<PromoCodeRow> = {}): PromoCodeRow => ({
  id: "c1", code: "SKY10", discount_type: "percent", discount_value: 10, intake_id: null,
  starts_at: null, ends_at: null, max_uses: null, is_active: true, first_applied_at: null, ...over,
});

describe("parsePromoCode", () => {
  it("fills in the optional fields, and stores the code in capitals without spaces around it", () => {
    expect(parsePromoCode({ ...good, code: "  sky-10_a " })).toEqual({
      input: { code: "SKY-10_A", discount_type: "percent", discount_value: 10, intake_id: null, start_date: null, end_date: null, max_uses: null, is_active: true },
    });
  });

  it.each([["AB"], ["A".repeat(31)], ["SKY 10"], ["စကိုင်း"], [""], [10]])("refuses the code %s", (code) => {
    expect(error({ code })).toMatch(/3 to 30 characters/);
  });

  it("keeps percentages to whole numbers from 1 to 99", () => {
    for (const v of [1, 99]) expect(error({ discount_value: v })).toBeNull();
    for (const v of [0, 100, 9.5, "10", null, NaN]) expect(error({ discount_value: v })).toMatch(/1 to 99/);
  });

  it("keeps fixed amounts whole, above 0 and within the column", () => {
    const fixed = (v: unknown) => error({ discount_type: "fixed", discount_value: v });
    expect(fixed(5_000)).toBeNull();
    for (const v of [0, -1, 1.5, "5000", 2_147_483_648]) expect(fixed(v)).toMatch(/whole amount/);
    expect(error({ discount_type: "free" })).toMatch(/percentage or a fixed amount/);
  });

  it("checks the event, dates and limit", () => {
    expect(error({ intake_id: EVENT, start_date: "2027-01-01", end_date: "2027-01-01", max_uses: 1 })).toBeNull();
    expect(error({ intake_id: "x" })).toMatch(/event/);
    expect(error({ start_date: "2027-02-30" })).toMatch(/start date/);
    expect(error({ end_date: "01/02/2027" })).toMatch(/end date/);
    expect(error({ start_date: "2027-01-02", end_date: "2027-01-01" })).toMatch(/before the start/);
    for (const v of [0, 1.5, "5"]) expect(error({ max_uses: v })).toMatch(/use limit/);
    expect(error({ is_active: "yes" })).toMatch(/is_active/);
  });
});

describe("Myanmar days", () => {
  it("starts at midnight in Myanmar and ends after the whole last day", () => {
    expect(startDateToTimestamp("2027-01-01")).toBe("2026-12-31T17:30:00.000Z");
    expect(endDateToTimestamp("2027-01-01")).toBe("2027-01-01T17:30:00.000Z");
  });

  it("reads back the same days, in the format the database returns", () => {
    expect(timestampToStartDate("2026-12-31T17:30:00+00:00")).toBe("2027-01-01");
    expect(timestampToEndDate("2027-01-01T17:30:00+00:00")).toBe("2027-01-01");
  });
});

describe("edits", () => {
  it("keeps only what changed, and turns days into times", () => {
    const before = rowToInput(row({ ends_at: "2027-01-01T17:30:00+00:00" }));
    const changes = changedFields(before, { ...before, end_date: "2027-01-05", max_uses: 100 });
    expect(changes).toEqual({ end_date: "2027-01-05", max_uses: 100 });
    expect(toColumns(changes)).toEqual({ ends_at: "2027-01-05T17:30:00.000Z", max_uses: 100 });
    expect(toColumns({ end_date: null })).toEqual({ ends_at: null });
  });
});

describe("promoCodeStatus", () => {
  const now = Date.parse("2027-01-10T00:00:00Z");
  const past = "2027-01-09T17:30:00Z";
  const future = "2027-01-11T17:30:00Z";
  it.each([
    ["active", row(), 5],
    ["active", row({ max_uses: 6 }), 5],
    ["scheduled", row({ starts_at: future }), 0],
    ["used_up", row({ max_uses: 5 }), 5],
    ["paused", row({ is_active: false, max_uses: 5 }), 5],
    ["ended", row({ ends_at: past, is_active: false }), 0],
    ["ended", row({ ends_at: new Date(now).toISOString() }), 0],
  ] as const)("is %s", (status, r, uses) => {
    expect(promoCodeStatus(r, uses, now)).toBe(status);
  });

  it("shows zeros for a code no order holds, and locks a code that was ever applied", () => {
    const v = toView(row({ first_applied_at: past }), undefined, now);
    expect(v).toMatchObject({ locked: true, status: "active", results: { uses: 0, paid_orders: 0, net_sales: 0, discount_given: 0 } });
    expect(v).not.toHaveProperty("first_applied_at");
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `npx vitest run src/__tests__/promo`
Expected: FAIL, `@/lib/promo/promoCode` not found.

- [ ] **Step 3: Write the rules**

`src/lib/promo/promoCode.ts`:

```ts
// Promo code rules shared by the admin API and page. Pure: no database.
// Design: docs/superpowers/specs/2026-12-24-promo-codes-design.md, sections 2 and 7.
//
// The database enforces the same rules (CHECKs, unique key, trg_promo_codes_guard).
// These checks exist to answer with a clear message.

export type DiscountType = "percent" | "fixed";
export type PromoCodeStatus = "active" | "scheduled" | "ended" | "used_up" | "paused";

/** What the form edits. Dates are Myanmar calendar days, both inclusive. */
export interface PromoCodeInput {
  code: string;
  discount_type: DiscountType;
  discount_value: number;
  /** null = every event of the tenant */
  intake_id: string | null;
  start_date: string | null;
  end_date: string | null;
  /** null = no limit */
  max_uses: number | null;
  is_active: boolean;
}

/** The columns of public.promo_codes the app reads. */
export interface PromoCodeRow {
  id: string;
  code: string;
  discount_type: DiscountType;
  discount_value: number;
  intake_id: string | null;
  starts_at: string | null;
  ends_at: string | null;
  max_uses: number | null;
  is_active: boolean;
  first_applied_at: string | null;
}
export const PROMO_CODE_COLUMNS =
  "id, code, discount_type, discount_value, intake_id, starts_at, ends_at, max_uses, is_active, first_applied_at";

export interface PromoCodeResults {
  uses: number;
  paid_orders: number;
  net_sales: number;
  discount_given: number;
}
export const NO_RESULTS: PromoCodeResults = { uses: 0, paid_orders: 0, net_sales: 0, discount_given: 0 };

export interface PromoCodeView extends PromoCodeInput {
  id: string;
  /** Applied at least once, so LOCKED_FIELDS can't change and it can't be deleted. */
  locked: boolean;
  status: PromoCodeStatus;
  results: PromoCodeResults;
}

export const LOCKED_FIELDS = ["code", "discount_type", "discount_value", "intake_id", "start_date"] as const;
export const LOCKED_MESSAGE =
  "A buyer has used this code, so its text, discount, event and start date can't change.";
export const DELETE_USED_MESSAGE = "A buyer has used this code, so it can't be deleted. Pause it instead.";

const MAX_INT = 2_147_483_647; // the columns are Postgres integers
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isPromoId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

// ─── Dates ──────────────────────────────────────────────────────────────────
// Myanmar is UTC+06:30 all year, so a fixed offset is exact.

const OFFSET_MS = 390 * 60_000;
const DAY_MS = 86_400_000;

function isDay(v: unknown): v is string {
  if (typeof v !== "string" || !/^20\d{2}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v; // rejects 2027-02-30
}
const dayStart = (day: string) => Date.parse(`${day}T00:00:00Z`) - OFFSET_MS;
const dayOf = (ms: number) => new Date(ms + OFFSET_MS).toISOString().slice(0, 10);

export const startDateToTimestamp = (day: string) => new Date(dayStart(day)).toISOString();
/** The first moment AFTER the last day: apply_promo_code refuses from ends_at on. */
export const endDateToTimestamp = (day: string) => new Date(dayStart(day) + DAY_MS).toISOString();
export const timestampToStartDate = (iso: string) => dayOf(Date.parse(iso));
export const timestampToEndDate = (iso: string) => dayOf(Date.parse(iso) - 1);

// ─── Input ──────────────────────────────────────────────────────────────────

const wholeNumber = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= MAX_INT;

/** Checks a complete set of fields. For an edit, merge the change into the saved values first. */
export function parsePromoCode(body: Record<string, unknown>): { input: PromoCodeInput } | { error: string } {
  const code = typeof body.code === "string" ? body.code.trim().toUpperCase() : "";
  if (!/^[A-Z0-9_-]{3,30}$/.test(code)) {
    return { error: "Use 3 to 30 characters for the code: letters A–Z, numbers, - and _." };
  }

  const type = body.discount_type;
  if (type !== "percent" && type !== "fixed") return { error: "Choose a percentage or a fixed amount." };
  const value = body.discount_value;
  if (type === "percent" && !(wholeNumber(value) && value <= 99)) {
    return { error: "The percentage must be a whole number from 1 to 99." };
  }
  if (!wholeNumber(value)) return { error: "The discount must be a whole amount of at least 1." };

  const intakeId = body.intake_id ?? null;
  if (intakeId !== null && !isPromoId(intakeId)) return { error: "Choose an event from the list." };

  const start = body.start_date ?? null;
  const end = body.end_date ?? null;
  if (start !== null && !isDay(start)) return { error: "The start date isn't a valid date." };
  if (end !== null && !isDay(end)) return { error: "The end date isn't a valid date." };
  if (start !== null && end !== null && end < start) return { error: "The end date can't be before the start date." };

  const maxUses = body.max_uses ?? null;
  if (maxUses !== null && !wholeNumber(maxUses)) {
    return { error: "The use limit must be a whole number of at least 1. Leave it empty for no limit." };
  }

  const active = body.is_active ?? true;
  if (typeof active !== "boolean") return { error: "is_active must be true or false." };

  return {
    input: {
      code, discount_type: type, discount_value: value, intake_id: intakeId,
      start_date: start, end_date: end, max_uses: maxUses, is_active: active,
    },
  };
}

export function rowToInput(row: PromoCodeRow): PromoCodeInput {
  return {
    code: row.code,
    discount_type: row.discount_type,
    discount_value: row.discount_value,
    intake_id: row.intake_id,
    start_date: row.starts_at === null ? null : timestampToStartDate(row.starts_at),
    end_date: row.ends_at === null ? null : timestampToEndDate(row.ends_at),
    max_uses: row.max_uses,
    is_active: row.is_active,
  };
}

/** The fields whose value differs. */
export function changedFields(before: PromoCodeInput, after: PromoCodeInput): Partial<PromoCodeInput> {
  return Object.fromEntries(
    (Object.keys(after) as (keyof PromoCodeInput)[])
      .filter((k) => before[k] !== after[k])
      .map((k) => [k, after[k]]),
  );
}

/** Form fields → table columns. Only the fields given. */
export function toColumns(fields: Partial<PromoCodeInput>): Record<string, unknown> {
  const { start_date, end_date, ...columns } = fields;
  return {
    ...columns,
    ...(start_date === undefined ? {} : { starts_at: start_date && startDateToTimestamp(start_date) }),
    ...(end_date === undefined ? {} : { ends_at: end_date && endDateToTimestamp(end_date) }),
  };
}

// ─── Display ────────────────────────────────────────────────────────────────

/** The first that applies, so each status names what the owner would have to change first. */
export function promoCodeStatus(row: PromoCodeRow, uses: number, now: number): PromoCodeStatus {
  if (row.ends_at !== null && now >= Date.parse(row.ends_at)) return "ended";
  if (!row.is_active) return "paused";
  if (row.max_uses !== null && uses >= row.max_uses) return "used_up";
  if (row.starts_at !== null && now < Date.parse(row.starts_at)) return "scheduled";
  return "active";
}

export function toView(row: PromoCodeRow, results: PromoCodeResults | undefined, now: number): PromoCodeView {
  const r = results ?? NO_RESULTS;
  return {
    id: row.id,
    ...rowToInput(row),
    locked: row.first_applied_at !== null,
    status: promoCodeStatus(row, r.uses, now),
    results: r,
  };
}
```

- [ ] **Step 4: Run the test again**

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/promo/promoCode.ts src/__tests__/promo/promoCode.test.ts
git commit -m "feat(promo): rules for creating and editing promo codes"
```

---

### Task 3: The API

**Files:**

- Create: `src/lib/promo/promoCodeErrors.ts`
- Create: `src/app/api/admin/promo-codes/route.ts`
- Create: `src/app/api/admin/promo-codes/[id]/route.ts`
- Test: `src/__tests__/api/admin/promo-codes.test.ts`

Three things to keep:

- The tenant comes from the signed-in user, never from the request.
- An edit writes only the fields that changed. Otherwise pausing in one tab could undo an edit in another.
- The app checks locked fields for a clear message, but the database trigger decides. A buyer can apply the code between the app's read and its write.

- [ ] **Step 1: Write the failing test**

`src/__tests__/api/admin/promo-codes.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

type Result = { data: unknown; error: unknown };
type Call = { table: string; op: string; args: unknown[] };
let replies: Record<string, Result[]>;
let calls: Call[];

function client() {
  const from = (table: string) => {
    const next = () => Promise.resolve(replies[table]?.shift() ?? { data: null, error: null });
    const chain: Record<string, unknown> = {
      then: (ok: (r: Result) => unknown, bad: (e: unknown) => unknown) => next().then(ok, bad),
      single: next,
      maybeSingle: next,
    };
    for (const op of ["select", "eq", "order", "insert", "update", "delete"]) {
      chain[op] = (...args: unknown[]) => { calls.push({ table, op, args }); return chain; };
    }
    return chain;
  };
  const rpc = (name: string, args: unknown) => {
    calls.push({ table: name, op: "rpc", args: [args] });
    return Promise.resolve(replies[name]?.shift() ?? { data: null, error: null });
  };
  return { from, rpc };
}

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()), requireAuth: vi.fn(), requireOwner: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => client() }));

import { requireAuth, requireOwner } from "@/lib/api";
import { GET, POST } from "@/app/api/admin/promo-codes/route";
import { DELETE, PATCH } from "@/app/api/admin/promo-codes/[id]/route";

const ID = "22222222-2222-4222-8222-222222222222";
const saved = {
  id: ID, code: "SKY10", discount_type: "percent", discount_value: 10, intake_id: null, starts_at: null,
  ends_at: null, max_uses: 100, is_active: true, first_applied_at: null as string | null,
};
const signIn = (role = "owner", isAgent = false) => {
  const auth = { supabase: client(), tenantId: "tenant-A", user: { id: "user-1", role }, isAgent };
  vi.mocked(requireAuth).mockResolvedValue(auth as never);
  vi.mocked(requireOwner).mockResolvedValue(
    role === "owner" ? (auth as never) : NextResponse.json({ error: "Forbidden" }, { status: 403 }));
};
const request = (method: string, body?: unknown) =>
  new NextRequest("http://localhost/api/admin/promo-codes", {
    method, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
const patch = (body: unknown, id = ID) => PATCH(request("PATCH", body), { params: { id } });
const remove = (id = ID) => DELETE(request("DELETE"), { params: { id } });
const op = (name: string) => calls.filter((c) => c.op === name);

beforeEach(() => {
  calls = [];
  replies = {};
  vi.spyOn(console, "error").mockImplementation(() => {});
  signIn();
});

describe("GET /api/admin/promo-codes", () => {
  const results = { [ID]: { uses: 12, paid_orders: 9, net_sales: 405_000, discount_given: 45_000 } };
  beforeEach(() => {
    replies = {
      promo_codes: [{ data: [saved], error: null }],
      promo_code_results: [{ data: results, error: null }],
      intakes: [{ data: [{ id: "e1", name: "Festival" }], error: null }],
      promo_settings: [{ data: { enabled_at: null }, error: null }],
    };
  });

  it("gives staff the codes of their own tenant, with results", async () => {
    signIn("staff");
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body).toMatchObject({ enabled: false, events: [{ id: "e1", name: "Festival" }] });
    expect(body.codes).toEqual([expect.objectContaining({ code: "SKY10", status: "active", locked: false, results: results[ID] })]);
    expect(calls).toContainEqual({ table: "promo_codes", op: "eq", args: ["tenant_id", "tenant-A"] });
    expect(calls).toContainEqual({ table: "intakes", op: "eq", args: ["tenant_id", "tenant-A"] });
    expect(calls).toContainEqual({ table: "promo_code_results", op: "rpc", args: [{ p_tenant_id: "tenant-A" }] });
  });

  it("says when promo codes are on", async () => {
    replies.promo_settings = [{ data: { enabled_at: "2027-01-01T00:00:00Z" }, error: null }];
    expect((await (await GET()).json()).enabled).toBe(true);
  });

  it.each(["promo_codes", "promo_code_results", "intakes", "promo_settings"])("fails when %s can't be read, instead of showing zeros", async (t) => {
    replies[t] = [{ data: null, error: { code: "42501", message: "x" } }];
    expect((await GET()).status).toBe(500);
  });

  it("refuses the signed bot and unknown roles", async () => {
    signIn("owner", true);
    expect((await GET()).status).toBe(403);
    signIn("scanner");
    expect((await GET()).status).toBe(403);
    expect(calls).toEqual([]);
  });
});

describe("POST /api/admin/promo-codes", () => {
  const good = { code: "sky10", discount_type: "percent", discount_value: 10, end_date: "2027-01-01" };

  it("saves the code for the signed-in tenant, whatever the body says", async () => {
    replies.promo_codes = [{ data: saved, error: null }];
    const res = await POST(request("POST", { ...good, tenant_id: "tenant-B", first_applied_at: "2020-01-01", created_by: "x" }));
    expect(res.status).toBe(201);
    expect(op("insert")[0].args[0]).toEqual({
      code: "SKY10", discount_type: "percent", discount_value: 10, intake_id: null, starts_at: null,
      ends_at: "2027-01-01T17:30:00.000Z", max_uses: null, is_active: true, tenant_id: "tenant-A", created_by: "user-1",
    });
  });

  it("refuses staff, the bot and bad input without writing", async () => {
    signIn("staff");
    expect((await POST(request("POST", good))).status).toBe(403);
    signIn("owner", true);
    expect((await POST(request("POST", good))).status).toBe(403);
    signIn();
    for (const body of ["{", "[]", "null", { ...good, discount_value: 100 }]) {
      expect((await POST(request("POST", body))).status).toBe(400);
    }
    expect(op("insert")).toEqual([]);
  });

  it.each([
    [{ code: "23505", message: "promo_codes_tenant_code_uniq" }, 409, /already have/],
    [{ code: "23503", message: 'violates foreign key constraint "promo_codes_intake_fk"' }, 400, /event/],
    [{ code: "23514", message: "check" }, 400, /details/],
    [{ code: "42501", message: "row-level security" }, 403, /Owner/],
    [{ code: "XX000", message: "secret detail" }, 500, /Something went wrong/],
  ])("explains the database error %o", async (error, status, message) => {
    replies.promo_codes = [{ data: null, error }];
    const res = await POST(request("POST", good));
    expect(res.status).toBe(status);
    expect((await res.json()).message).toMatch(message);
  });
});

describe("PATCH /api/admin/promo-codes/[id]", () => {
  const has = (over: Partial<typeof saved> = {}) => {
    replies.promo_codes = [{ data: { ...saved, ...over }, error: null }, { data: { id: ID }, error: null }];
  };

  it("pauses without touching anything else, in the caller's tenant only", async () => {
    has();
    expect((await patch({ is_active: false })).status).toBe(200);
    expect(op("update")).toEqual([{ table: "promo_codes", op: "update", args: [{ is_active: false }] }]);
    expect(op("eq").filter((c) => c.args[0] === "tenant_id").map((c) => c.args[1])).toEqual(["tenant-A", "tenant-A"]);
  });

  it("checks the change against the saved values", async () => {
    has();
    expect((await patch({ discount_value: 5_000 })).status).toBe(400); // still a percentage
    has();
    expect((await patch({ discount_type: "fixed", discount_value: 5_000 })).status).toBe(200);
    expect(op("update")).toHaveLength(1);
  });

  it("lets only the last day, limit and pause change once used", async () => {
    const used = { first_applied_at: "2027-01-01T00:00:00Z" };
    for (const body of [{ code: "NEW" }, { discount_value: 20 }, { start_date: "2027-01-01" }, { discount_type: "fixed" }, { intake_id: ID }]) {
      has(used);
      expect((await patch(body)).status).toBe(409);
    }
    expect(op("update")).toEqual([]);
    has(used);
    expect((await patch({ code: "SKY10", end_date: "2027-02-01", max_uses: null, is_active: false })).status).toBe(200);
    expect(op("update")[0].args[0]).toEqual({ ends_at: "2027-02-01T17:30:00.000Z", max_uses: null, is_active: false });
  });

  it("reports a code a buyer used between the read and the write", async () => {
    replies.promo_codes = [{ data: saved, error: null }, { data: null, error: { code: "P0001", message: "promo_code_locked" } }];
    expect((await patch({ discount_value: 20 })).status).toBe(409);
  });

  it("writes nothing when nothing changed", async () => {
    has();
    expect((await patch({ code: "sky10" })).status).toBe(200);
    expect(op("update")).toEqual([]);
  });

  it("answers 404 for a bad id, another tenant's code and a code deleted meanwhile; 403 for staff", async () => {
    expect((await patch({ is_active: false }, "x")).status).toBe(404);
    expect((await patch({ is_active: false })).status).toBe(404);
    replies.promo_codes = [{ data: saved, error: null }, { data: null, error: null }];
    expect((await patch({ is_active: false })).status).toBe(404);
    signIn("staff");
    expect((await patch({ is_active: false })).status).toBe(403);
    signIn("owner", true);
    expect((await patch({ is_active: false })).status).toBe(403);
  });
});

describe("DELETE /api/admin/promo-codes/[id]", () => {
  it("deletes in the caller's tenant only", async () => {
    replies.promo_codes = [{ data: { id: ID }, error: null }];
    expect((await remove()).status).toBe(204);
    expect(op("eq").map((c) => c.args)).toEqual([["id", ID], ["tenant_id", "tenant-A"]]);
  });

  it("keeps a used code, and answers 404 when there is nothing to delete", async () => {
    replies.promo_codes = [{ data: null, error: { code: "P0001", message: "promo_code_used" } }];
    const res = await remove();
    expect(res.status).toBe(409);
    expect((await res.json()).message).toMatch(/Pause it instead/);
    expect((await remove()).status).toBe(404);
  });

  it("refuses staff and the bot", async () => {
    signIn("staff");
    expect((await remove()).status).toBe(403);
    signIn("owner", true);
    expect((await remove()).status).toBe(403);
    expect(op("delete")).toEqual([]);
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `npx vitest run src/__tests__/api/admin/promo-codes.test.ts`
Expected: FAIL, the route files are not found.

- [ ] **Step 3: Write the error messages**

`src/lib/promo/promoCodeErrors.ts`:

```ts
import { NextResponse } from "next/server";
import { DELETE_USED_MESSAGE, LOCKED_MESSAGE } from "@/lib/promo/promoCode";

type DbError = { code?: string; message?: string };

const answer = (status: number, error: string, message: string) =>
  NextResponse.json({ error, message }, { status });

/**
 * The database has the last word: two tabs, or a buyer applying the code
 * between our read and our write, are only caught there.
 */
export function promoCodeDbError(error: DbError, where: string): NextResponse {
  const text = error.message ?? "";
  if (error.code === "23505") return answer(409, "Conflict", "You already have a promo code with this text.");
  if (text.includes("promo_code_locked")) return answer(409, "Conflict", LOCKED_MESSAGE);
  if (text.includes("promo_code_used") || text.includes("promo_redemptions_code_fk")) {
    return answer(409, "Conflict", DELETE_USED_MESSAGE);
  }
  if (text.includes("promo_codes_intake_fk")) return answer(400, "Bad Request", "Choose an event from the list.");
  if (error.code === "23514") return answer(400, "Bad Request", "Please check the promo code details.");
  if (error.code === "42501") return answer(403, "Forbidden", "Owner access required.");
  console.error(`[promo-codes] ${where} failed:`, error.code ?? "");
  return answer(500, "Internal Server Error", "Something went wrong. Please try again.");
}
```

- [ ] **Step 4: Write the routes**

`src/app/api/admin/promo-codes/route.ts`:

```ts
import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { badRequest, requireAuth, requireOwner } from "@/lib/api";
import { createAdminClient } from "@/lib/supabase/admin";
import { promoCodeDbError } from "@/lib/promo/promoCodeErrors";
import {
  PROMO_CODE_COLUMNS,
  parsePromoCode,
  toColumns,
  toView,
  type PromoCodeResults,
  type PromoCodeRow,
} from "@/lib/promo/promoCode";

// Reads and writes use the signed-in user's client, so row-level security backs
// every check here. The signed bot is refused: it runs on the service-role client.

const ALLOWED_ROLES = new Set(["owner", "staff", "superadmin"]);
const forbidden = (message: string) => NextResponse.json({ error: "Forbidden", message }, { status: 403 });

type Reply<T> = { data: T | null; error: { code?: string; message?: string } | null };

// GET /api/admin/promo-codes: every code with its status and results, and the
// events the form offers. Owner and staff.
export async function GET() {
  const auth = await requireAuth();
  if (auth instanceof NextResponse) return auth;
  if (auth.isAgent || !ALLOWED_ROLES.has(auth.user.role)) return forbidden("Admin access required.");
  const { tenantId } = auth;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = auth.supabase as SupabaseClient<any>;

  const [codes, results, events, settings] = (await Promise.all([
    db.from("promo_codes").select(PROMO_CODE_COLUMNS).eq("tenant_id", tenantId).order("created_at", { ascending: false }),
    db.rpc("promo_code_results", { p_tenant_id: tenantId }),
    db.from("intakes").select("id, name").eq("tenant_id", tenantId).order("created_at", { ascending: false }),
    // Only service_role can read the switch. It is one row for the whole platform.
    createAdminClient().from("promo_settings" as never).select("enabled_at").single(),
  ])) as unknown as [
    Reply<PromoCodeRow[]>,
    Reply<Record<string, PromoCodeResults>>,
    Reply<{ id: string; name: string }[]>,
    Reply<{ enabled_at: string | null }>,
  ];

  // Never show zeros for figures that could not be read.
  const failed = [codes, results, events, settings].find((r) => r.error || !r.data);
  if (failed) {
    console.error("[promo-codes] list failed:", failed.error?.code ?? "no data");
    return NextResponse.json({ error: "Internal Server Error", message: "Could not load promo codes." }, { status: 500 });
  }

  const now = Date.now();
  return NextResponse.json(
    {
      enabled: settings.data!.enabled_at !== null,
      codes: codes.data!.map((row) => toView(row, results.data![row.id], now)),
      events: events.data,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

// POST /api/admin/promo-codes: create a code. Owner only.
export async function POST(request: NextRequest) {
  const auth = await requireOwner();
  if (auth instanceof NextResponse) return auth;
  if (auth.isAgent) return forbidden("Owner access required.");

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return badRequest("Invalid JSON.");
  const parsed = parsePromoCode(body as Record<string, unknown>);
  if ("error" in parsed) return badRequest(parsed.error);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = auth.supabase as SupabaseClient<any>;
  const { data, error } = (await db
    .from("promo_codes")
    .insert({ ...toColumns(parsed.input), tenant_id: auth.tenantId, created_by: auth.user.id })
    .select(PROMO_CODE_COLUMNS)
    .single()) as unknown as Reply<PromoCodeRow>;
  if (error || !data) return promoCodeDbError(error ?? {}, "create");

  return NextResponse.json(toView(data, undefined, Date.now()), { status: 201 });
}
```

`src/app/api/admin/promo-codes/[id]/route.ts`:

```ts
import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { badRequest, notFound, requireOwner } from "@/lib/api";
import { promoCodeDbError } from "@/lib/promo/promoCodeErrors";
import {
  LOCKED_FIELDS,
  LOCKED_MESSAGE,
  PROMO_CODE_COLUMNS,
  changedFields,
  isPromoId,
  parsePromoCode,
  rowToInput,
  toColumns,
  type PromoCodeRow,
} from "@/lib/promo/promoCode";

type Context = { params: { id: string } };
type Reply<T> = { data: T | null; error: { code?: string; message?: string } | null };

async function ownerOf(params: Context["params"]) {
  const auth = await requireOwner();
  if (auth instanceof NextResponse) return auth;
  if (auth.isAgent) {
    return NextResponse.json({ error: "Forbidden", message: "Owner access required." }, { status: 403 });
  }
  if (!isPromoId(params.id)) return notFound("Promo code");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { db: auth.supabase as SupabaseClient<any>, tenantId: auth.tenantId };
}

// PATCH /api/admin/promo-codes/[id]: change any of the form's fields, or just
// { is_active } to pause and resume. Owner only.
export async function PATCH(request: NextRequest, { params }: Context) {
  const ctx = await ownerOf(params);
  if (ctx instanceof NextResponse) return ctx;
  const { db, tenantId } = ctx;

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return badRequest("Invalid JSON.");

  const found = (await db
    .from("promo_codes").select(PROMO_CODE_COLUMNS)
    .eq("id", params.id).eq("tenant_id", tenantId)
    .maybeSingle()) as unknown as Reply<PromoCodeRow>;
  if (found.error) return promoCodeDbError(found.error, "read");
  if (!found.data) return notFound("Promo code");

  // Check the code as it would be after the change: "50" is fine as an amount
  // and "150" is not as a percentage, whichever of the two fields was sent.
  const before = rowToInput(found.data);
  const parsed = parsePromoCode({ ...before, ...(body as Record<string, unknown>) });
  if ("error" in parsed) return badRequest(parsed.error);

  // Write only what changed, so pausing in one tab can't undo an edit in another.
  const changes = changedFields(before, parsed.input);
  if (Object.keys(changes).length === 0) return NextResponse.json({ ok: true });
  if (found.data.first_applied_at !== null && LOCKED_FIELDS.some((f) => f in changes)) {
    return NextResponse.json({ error: "Conflict", message: LOCKED_MESSAGE }, { status: 409 });
  }

  const saved = (await db
    .from("promo_codes").update(toColumns(changes))
    .eq("id", params.id).eq("tenant_id", tenantId)
    .select("id").maybeSingle()) as unknown as Reply<{ id: string }>;
  if (saved.error) return promoCodeDbError(saved.error, "update");
  if (!saved.data) return notFound("Promo code");
  return NextResponse.json({ ok: true });
}

// DELETE /api/admin/promo-codes/[id]: only a code no buyer ever applied; the
// database refuses any other. Owner only.
export async function DELETE(_request: NextRequest, { params }: Context) {
  const ctx = await ownerOf(params);
  if (ctx instanceof NextResponse) return ctx;

  const gone = (await ctx.db
    .from("promo_codes").delete()
    .eq("id", params.id).eq("tenant_id", ctx.tenantId)
    .select("id").maybeSingle()) as unknown as Reply<{ id: string }>;
  if (gone.error) return promoCodeDbError(gone.error, "delete");
  if (!gone.data) return notFound("Promo code");
  return new NextResponse(null, { status: 204 });
}
```

- [ ] **Step 5: Run the test again**

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/lib/promo/promoCodeErrors.ts src/app/api/admin/promo-codes src/__tests__/api/admin/promo-codes.test.ts
git commit -m "feat(promo): admin API for promo codes"
```

---

### Task 4: The page and sidebar link

**Files:**

- Create: `src/app/admin/promo-codes/PromoCodeForm.tsx`
- Create: `src/app/admin/promo-codes/PromoCodeList.tsx`
- Create: `src/app/admin/promo-codes/page.tsx`
- Modify: `src/components/admin/Sidebar.tsx`
- Test: `src/__tests__/admin/promoCodes.test.tsx`

- [ ] **Step 1: Write the failing test**

`src/__tests__/admin/promoCodes.test.tsx`:

```tsx
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import PromoCodeForm from "@/app/admin/promo-codes/PromoCodeForm";
import PromoCodeList from "@/app/admin/promo-codes/PromoCodeList";
import Sidebar from "@/components/admin/Sidebar";
import type { PromoCodeView } from "@/lib/promo/promoCode";
import type { UserRole } from "@/types/database";

vi.mock("next/navigation", () => ({ usePathname: () => "/admin/promo-codes", useRouter: () => ({}) }));

const events = [{ id: "e1", name: "Festival" }];
const code = (over: Partial<PromoCodeView> = {}): PromoCodeView => ({
  id: "c1", code: "SKY10", discount_type: "percent", discount_value: 10, intake_id: "e1", start_date: "2027-01-01",
  end_date: "2027-01-31", max_uses: 100, is_active: true, locked: false, status: "active",
  results: { uses: 12, paid_orders: 9, net_sales: 405_000, discount_given: 45_000 }, ...over,
});
const none = () => {};
const list = (c: PromoCodeView, canEdit = true) =>
  renderToStaticMarkup(
    <PromoCodeList codes={[c]} events={events} currency="MMK" canEdit={canEdit} busyId={null} onEdit={none} onToggle={none} onDelete={none} />);
const form = (c: PromoCodeView | null) =>
  renderToStaticMarkup(<PromoCodeForm code={c} events={events} currency="SGD" onClose={none} onSave={async () => null} />);
const field = (html: string, id: string) => html.match(new RegExp(`<(?:input|select)[^>]*id="${id}"[^>]*>`))?.[0] ?? "missing";

describe("PromoCodeList", () => {
  it("shows the code's rules and results", () => {
    const html = list(code());
    for (const text of ["SKY10", "Active", "10% off", "Festival", "1 Jan 2027 to 31 Jan 2027", "12 / 100", "405,000 MMK", "45,000 MMK"]) {
      expect(html).toContain(text);
    }
  });

  it("shows a fixed amount, all events, no limit and no dates", () => {
    const html = list(code({ discount_type: "fixed", discount_value: 5_000, intake_id: null, start_date: null, end_date: null, max_uses: null, status: "used_up" }));
    for (const text of ["5,000 MMK off", "All events", "No end date", "Fully used"]) expect(html).toContain(text);
    expect(html).not.toContain("12 /");
  });

  it("offers Delete only for a code never used, and no buttons to staff", () => {
    expect(list(code())).toContain("Delete SKY10");
    expect(list(code({ locked: true }))).not.toContain("Delete SKY10");
    expect(list(code({ is_active: false }))).toContain("Resume SKY10");
    expect(list(code(), false)).not.toContain("<button");
  });
});

describe("PromoCodeForm", () => {
  it("leaves every field open for a new or unused code", () => {
    for (const html of [form(null), form(code())]) expect(html).not.toMatch(/<(input|select)[^>]*disabled=""/);
    expect(form(code({ discount_type: "fixed" }))).toContain("Amount off (SGD)");
  });

  it("locks a used code's fields, with the reason, but not its last day and limit", () => {
    const html = form(code({ locked: true }));
    expect(html).toContain("A buyer has used this code");
    for (const id of ["promo-code", "promo-type", "promo-value", "promo-event", "promo-start"]) expect(field(html, id)).toContain('disabled=""');
    for (const id of ["promo-end", "promo-limit"]) expect(field(html, id)).not.toContain("disabled=\"\"");
  });
});

describe("Sidebar", () => {
  it.each(["owner", "staff"] as UserRole[])("links to Promo codes for %s", (role) => {
    expect(renderToStaticMarkup(<Sidebar displayName="A" displayEmail="a@example.test" displayRole={role} schoolName="S" />))
      .toContain('href="/admin/promo-codes"');
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `npx vitest run src/__tests__/admin/promoCodes.test.tsx`
Expected: FAIL, the page's files are not found.

- [ ] **Step 3: Write the form**

`src/app/admin/promo-codes/PromoCodeForm.tsx`:

```tsx
"use client";

import { useEffect, useState } from "react";
import {
  LOCKED_MESSAGE,
  changedFields,
  parsePromoCode,
  type PromoCodeInput,
  type PromoCodeView,
} from "@/lib/promo/promoCode";

export interface PromoEvent {
  id: string;
  name: string;
}

interface Props {
  /** null = a new code */
  code: PromoCodeView | null;
  events: PromoEvent[];
  currency: string;
  onClose: () => void;
  /** Sends the change. Returns the message to show, or null once saved. */
  onSave: (fields: Partial<PromoCodeInput>) => Promise<string | null>;
}

const INPUT =
  "w-full border border-gray-300 rounded-xl px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#1a3f8a] focus:border-transparent disabled:bg-gray-100 disabled:text-gray-500";
const LABEL = "block text-sm font-medium text-gray-700 mb-1.5";

const inputOf = (c: PromoCodeView): PromoCodeInput => ({
  code: c.code, discount_type: c.discount_type, discount_value: c.discount_value, intake_id: c.intake_id,
  start_date: c.start_date, end_date: c.end_date, max_uses: c.max_uses, is_active: c.is_active,
});

export default function PromoCodeForm({ code, events, currency, onClose, onSave }: Props) {
  const [text, setText] = useState(code?.code ?? "");
  const [type, setType] = useState(code?.discount_type ?? "percent");
  const [value, setValue] = useState(code ? String(code.discount_value) : "");
  const [event, setEvent] = useState(code?.intake_id ?? "");
  const [start, setStart] = useState(code?.start_date ?? "");
  const [end, setEnd] = useState(code?.end_date ?? "");
  const [limit, setLimit] = useState(code?.max_uses ? String(code.max_uses) : "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const locked = code?.locked ?? false;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = parsePromoCode({
      code: text,
      discount_type: type,
      discount_value: value.trim() === "" ? null : Number(value),
      intake_id: event || null,
      start_date: start || null,
      end_date: end || null,
      max_uses: limit.trim() === "" ? null : Number(limit),
      is_active: code?.is_active ?? true,
    });
    if ("error" in parsed) return setError(parsed.error);

    // An edit sends only what this form changed.
    const fields = code ? changedFields(inputOf(code), parsed.input) : parsed.input;
    if (Object.keys(fields).length === 0) return onClose();
    setSaving(true);
    setError(null);
    const problem = await onSave(fields);
    setSaving(false);
    if (problem) setError(problem);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="promo-form-title">
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={onClose} aria-hidden="true" />
      <form onSubmit={submit} noValidate className="relative w-full max-w-lg max-h-full overflow-y-auto bg-white rounded-2xl shadow-xl p-6 space-y-4">
        <h2 id="promo-form-title" className="text-lg font-bold text-gray-900">
          {code ? `Edit ${code.code}` : "New promo code"}
        </h2>
        {locked && <p className="text-sm text-amber-800 bg-amber-50 rounded-xl px-3 py-2">{LOCKED_MESSAGE}</p>}

        <div>
          <label htmlFor="promo-code" className={LABEL}>Code</label>
          <input id="promo-code" value={text} onChange={(e) => setText(e.target.value.toUpperCase())} disabled={locked}
            maxLength={30} autoComplete="off" autoFocus={!locked} placeholder="SKY10" className={`${INPUT} font-mono`} />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="promo-type" className={LABEL}>Discount</label>
            <select id="promo-type" value={type} disabled={locked} className={INPUT}
              onChange={(e) => setType(e.target.value === "fixed" ? "fixed" : "percent")}>
              <option value="percent">Percentage</option>
              <option value="fixed">Fixed amount</option>
            </select>
          </div>
          <div>
            <label htmlFor="promo-value" className={LABEL}>{type === "percent" ? "Percent off (1–99)" : `Amount off (${currency})`}</label>
            <input id="promo-value" type="number" inputMode="numeric" min={1} max={type === "percent" ? 99 : undefined} step={1}
              value={value} onChange={(e) => setValue(e.target.value)} disabled={locked} className={INPUT} />
          </div>
        </div>
        <p className="text-xs text-gray-500">
          {type === "percent" ? "Taken off the ticket price." : "Taken off the whole order once, not off each ticket."}{" "}
          The online platform fee stays the same.
        </p>

        <div>
          <label htmlFor="promo-event" className={LABEL}>Works for</label>
          <select id="promo-event" value={event} onChange={(e) => setEvent(e.target.value)} disabled={locked} className={INPUT}>
            <option value="">All events</option>
            {events.map((ev) => <option key={ev.id} value={ev.id}>{ev.name}</option>)}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="promo-start" className={LABEL}>First day (optional)</label>
            <input id="promo-start" type="date" value={start} onChange={(e) => setStart(e.target.value)} disabled={locked} className={INPUT} />
          </div>
          <div>
            <label htmlFor="promo-end" className={LABEL}>Last day (optional)</label>
            <input id="promo-end" type="date" value={end} onChange={(e) => setEnd(e.target.value)} className={INPUT} />
          </div>
        </div>
        <p className="text-xs text-gray-500">Myanmar time. The code works until the end of the last day.</p>

        <div>
          <label htmlFor="promo-limit" className={LABEL}>Total uses (optional)</label>
          <input id="promo-limit" type="number" inputMode="numeric" min={1} step={1} value={limit}
            onChange={(e) => setLimit(e.target.value)} placeholder="No limit" className={INPUT} />
          <p className="mt-1.5 text-xs text-gray-500">One order is one use, however many tickets it has.</p>
        </div>

        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}

        <div className="flex justify-end gap-3 pt-2">
          <button type="button" onClick={onClose} className="px-4 py-2 text-sm font-medium text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50">
            Cancel
          </button>
          <button type="submit" disabled={saving} className="px-4 py-2 text-sm font-medium text-white bg-[#1a3f8a] rounded-lg hover:opacity-90 disabled:opacity-50">
            {saving ? "Saving…" : code ? "Save" : "Create code"}
          </button>
        </div>
      </form>
    </div>
  );
}
```

- [ ] **Step 4: Write the list**

`src/app/admin/promo-codes/PromoCodeList.tsx`:

```tsx
import { formatCurrencySimple } from "@/lib/utils";
import type { PromoCodeStatus, PromoCodeView } from "@/lib/promo/promoCode";
import type { PromoEvent } from "./PromoCodeForm";

const STATUS: Record<PromoCodeStatus, { label: string; style: string }> = {
  active: { label: "Active", style: "bg-emerald-100 text-emerald-800" },
  scheduled: { label: "Scheduled", style: "bg-blue-100 text-blue-800" },
  ended: { label: "Ended", style: "bg-gray-200 text-gray-700" },
  used_up: { label: "Fully used", style: "bg-amber-100 text-amber-800" },
  paused: { label: "Paused", style: "bg-gray-200 text-gray-700" },
};

const day = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function dates({ start_date: s, end_date: e }: PromoCodeView): string {
  if (s && e) return `${day(s)} to ${day(e)}`;
  if (s) return `From ${day(s)}`;
  if (e) return `Until ${day(e)}`;
  return "No end date";
}

interface Props {
  codes: PromoCodeView[];
  events: PromoEvent[];
  currency: string;
  canEdit: boolean;
  /** The code being paused, resumed or deleted. */
  busyId: string | null;
  onEdit: (code: PromoCodeView) => void;
  onToggle: (code: PromoCodeView) => void;
  onDelete: (code: PromoCodeView) => void;
}

export default function PromoCodeList({ codes, events, currency, canEdit, busyId, onEdit, onToggle, onDelete }: Props) {
  const eventName = (id: string | null) =>
    id === null ? "All events" : events.find((e) => e.id === id)?.name ?? "One event";
  const button = "px-3 py-1.5 text-sm font-medium border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50";

  return (
    <ul className="space-y-3">
      {codes.map((c) => {
        const { label, style } = STATUS[c.status];
        const figures: [string, string][] = [
          ["Uses", c.max_uses === null ? String(c.results.uses) : `${c.results.uses} / ${c.max_uses}`],
          ["Paid orders", c.results.paid_orders.toLocaleString("en-US")],
          ["Ticket sales", formatCurrencySimple(c.results.net_sales, currency)],
          ["Discount given", formatCurrencySimple(c.results.discount_given, currency)],
        ];
        return (
          <li key={c.id} className="bg-white border border-gray-200 rounded-2xl p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono font-bold text-gray-900 break-all">{c.code}</span>
                  <span className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${style}`}>{label}</span>
                </div>
                <p className="mt-1 text-sm text-gray-600">
                  {c.discount_type === "percent" ? `${c.discount_value}% off` : `${formatCurrencySimple(c.discount_value, currency)} off`}
                  {" · "}{eventName(c.intake_id)}{" · "}{dates(c)}
                </p>
              </div>
              {canEdit && (
                <div className="flex gap-2">
                  <button type="button" className={button} disabled={busyId === c.id} onClick={() => onEdit(c)} aria-label={`Edit ${c.code}`}>Edit</button>
                  <button type="button" className={button} disabled={busyId === c.id} onClick={() => onToggle(c)}
                    aria-label={`${c.is_active ? "Pause" : "Resume"} ${c.code}`}>
                    {c.is_active ? "Pause" : "Resume"}
                  </button>
                  {!c.locked && (
                    <button type="button" className={`${button} text-red-700`} disabled={busyId === c.id} onClick={() => onDelete(c)} aria-label={`Delete ${c.code}`}>Delete</button>
                  )}
                </div>
              )}
            </div>
            <dl className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
              {figures.map(([name, value]) => (
                <div key={name}>
                  <dt className="text-xs text-gray-500">{name}</dt>
                  <dd className="text-sm font-semibold text-gray-900 break-words">{value}</dd>
                </div>
              ))}
            </dl>
          </li>
        );
      })}
    </ul>
  );
}
```

- [ ] **Step 5: Write the page**

`src/app/admin/promo-codes/page.tsx`:

```tsx
"use client";

import { useCallback, useEffect, useState } from "react";
import ConfirmModal from "@/components/ui/ConfirmModal";
import { useToast } from "@/components/ui/Toast";
import { useRole } from "@/components/admin/RoleContext";
import { useTenantLabels } from "@/components/admin/TenantLabelsContext";
import type { PromoCodeInput, PromoCodeView } from "@/lib/promo/promoCode";
import PromoCodeForm, { type PromoEvent } from "./PromoCodeForm";
import PromoCodeList from "./PromoCodeList";

const API = "/api/admin/promo-codes";
type Loaded = { enabled: boolean; codes: PromoCodeView[]; events: PromoEvent[] };

/** Sends a change. Returns the message to show, or null when it worked. */
async function send(url: string, method: string, body?: unknown): Promise<string | null> {
  try {
    const res = await fetch(url, {
      method,
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });
    if (res.ok) return null;
    const reply = await res.json().catch(() => null);
    return reply?.message ?? "Something went wrong. Please try again.";
  } catch {
    return "Could not connect. Please try again.";
  }
}

export default function PromoCodesPage() {
  const toast = useToast();
  const { currency } = useTenantLabels();
  const canEdit = useRole() === "owner";
  const [data, setData] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<PromoCodeView | "new" | null>(null);
  const [deleting, setDeleting] = useState<PromoCodeView | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(API, { cache: "no-store" });
      if (!res.ok) throw new Error();
      setData(await res.json());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const closeForm = useCallback(() => setEditing(null), []);
  const closeDelete = useCallback(() => setDeleting(null), []);

  async function save(fields: Partial<PromoCodeInput>): Promise<string | null> {
    const problem = editing === "new"
      ? await send(API, "POST", fields)
      : await send(`${API}/${(editing as PromoCodeView).id}`, "PATCH", fields);
    if (problem) return problem;
    setEditing(null);
    toast.success("Promo code saved.");
    await load();
    return null;
  }

  async function change(code: PromoCodeView, method: "PATCH" | "DELETE", body: unknown, done: string) {
    setBusyId(code.id);
    const problem = await send(`${API}/${code.id}`, method, body);
    if (problem) toast.error(problem);
    else toast.success(done);
    await load();
    setBusyId(null);
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-5xl mx-auto">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Promo codes</h1>
          <p className="text-sm text-gray-500 font-myanmar mt-1">ပရိုမိုကုဒ်များ</p>
        </div>
        {canEdit && data && (
          <button type="button" onClick={() => setEditing("new")} className="px-4 py-2.5 text-sm font-semibold text-white bg-[#1a3f8a] rounded-xl hover:opacity-90">
            New promo code
          </button>
        )}
      </div>

      {data && !data.enabled && (
        <p className="mb-4 text-sm text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">
          Buyers can&apos;t use promo codes yet. You can prepare codes now; please don&apos;t share them until this message is gone.
        </p>
      )}
      {failed && (
        <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 text-sm text-red-800 bg-red-50 border border-red-200 rounded-xl px-4 py-3">
          <span>{data ? "Could not refresh. The figures below may be old." : "Could not load promo codes."}</span>
          <button type="button" onClick={() => void load()} className="font-semibold underline">Try again</button>
        </div>
      )}

      {!data && !failed && <div className="h-32 animate-pulse rounded-2xl bg-gray-200" aria-label="Loading" />}
      {data && data.codes.length === 0 && (
        <p className="bg-white border border-gray-200 rounded-2xl p-8 text-center text-sm text-gray-600">
          {canEdit ? "No promo codes yet. Create one to give buyers a discount." : "No promo codes yet. The account owner can create them."}
        </p>
      )}
      {data && data.codes.length > 0 && (
        <>
          <PromoCodeList codes={data.codes} events={data.events} currency={currency} canEdit={canEdit} busyId={busyId}
            onEdit={setEditing} onDelete={setDeleting}
            onToggle={(c) => void change(c, "PATCH", { is_active: !c.is_active }, c.is_active ? `${c.code} is paused.` : `${c.code} is no longer paused.`)} />
          <p className="mt-4 text-xs text-gray-500">
            Uses count every order holding the code, paid or waiting for payment. Rejected and expired orders give their use back.
            Ticket sales are paid orders after the discount, without the platform fee.
          </p>
        </>
      )}

      {editing && data && (
        <PromoCodeForm key={editing === "new" ? "new" : editing.id} code={editing === "new" ? null : editing}
          events={data.events} currency={currency} onClose={closeForm} onSave={save} />
      )}
      {deleting && (
        <ConfirmModal title={`Delete ${deleting.code}?`} message="No buyer has used this code. This can't be undone."
          onCancel={closeDelete}
          onConfirm={() => { const c = deleting; setDeleting(null); void change(c, "DELETE", undefined, `${c.code} is deleted.`); }} />
      )}
    </div>
  );
}
```

- [ ] **Step 6: Add the sidebar link**

`src/components/admin/Sidebar.tsx`:

```diff
diff --git a/src/components/admin/Sidebar.tsx b/src/components/admin/Sidebar.tsx
index 36dd2bb..ffbbc69 100644
--- a/src/components/admin/Sidebar.tsx
+++ b/src/components/admin/Sidebar.tsx
@@ -58,6 +58,7 @@ export default function Sidebar({ displayName, displayEmail, displayRole, school
     { href: "/admin/students",      labelEn: plural(tl.student),                   labelMm: studentMm,           emoji: "👥" },
     { href: "/admin/analytics",     labelEn: "Analytics",                          labelMm: "စာရင်းအင်း",       emoji: "📈" },
     { href: "/admin/payments",      labelEn: "Payments",                           labelMm: "ငွေပေးချေမှု",     emoji: "💳" },
+    { href: "/admin/promo-codes",   labelEn: "Promo codes",                        labelMm: "ပရိုမိုကုဒ်များ",   emoji: "🎟️" },
     { href: "/admin/announcements", labelEn: "Announcements",                      labelMm: "ကြေညာချက်",        emoji: "📢" },
     { href: "/admin/guide",         labelEn: "User Guide",                         labelMm: "လမ်းညွှန်",        emoji: "📖" },
     { href: "/admin/appearance",    labelEn: "Appearance",                         labelMm: "ပုံစံထိန်းသိမ်း",  emoji: "🎨", ownerOnly: true },
```

- [ ] **Step 7: Run the test again**

Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add src/app/admin/promo-codes src/components/admin/Sidebar.tsx src/__tests__/admin/promoCodes.test.tsx
git commit -m "feat(promo): admin Promo codes page"
```

---

### Task 5: Check everything and open the pull request

- [ ] **Step 1: Run every check.** Judge each by its exit code.

```bash
npm test
npx tsc --noEmit
npx eslint --no-eslintrc -c .eslintrc.json --resolve-plugins-relative-to . src --ext .ts,.tsx
npm run test:db
npm run build
```

- [ ] **Step 2: Try the page in a browser, on the local stack with made-up data.** Desktop and phone width.

| As | Do | Expect |
|---|---|---|
| Owner | Open the page with no codes | The "can't use promo codes yet" notice and an empty message |
| Owner | Create `sky10`, 10%, last day today, limit 2 | Card shows `SKY10`, Active, today's date in Myanmar time, `0 / 2` |
| Owner | Create `SKY10` again | "You already have a promo code with this text." The form keeps what was typed. |
| Owner | Pause, then resume | Status changes each time |
| Owner | Apply the code to a made-up order with SQL, then edit the code | First five fields disabled, with the reason. Last day and limit still save. No Delete button. |
| Owner | Set the last day to yesterday | Ended |
| Owner | Delete an unused code | Asks first, then it is gone |
| Staff | Open the page | Same list, no buttons |
| Owner of a second tenant | Open the page | None of the first tenant's codes. Can create their own `SKY10`. |

To apply the code, set `promo_settings.enabled_at` on the **local** database only, and set it back to null afterwards. Delete the made-up data.

- [ ] **Step 3: Open the pull request into `dev`.** Say in the description:
  - the migration must be on the database before the code; without it only the Promo codes page fails, and payments are not affected
  - what was and wasn't tested
  - the new Burmese word, `ပရိုမိုကုဒ်များ`, needs a native speaker's review

- [ ] **Step 4: Apply the migration to the dev database, with the owner's yes.** Show the SQL first. Check that history has only this migration pending, and that version `20261226120000` is recorded afterwards. Then check that the function matches the local one and that `anon` can't run it.

- [ ] **Step 5: Hand over.** The owner merges. Codes stay switched off: do not set `enabled_at` on dev or production until all four pull requests are live.

## Release order

1. PR 1's migration and code.
2. This migration, then this code.
3. Production follows the usual path (`dev` → `staging` → `main`). The owner applies both migrations there before the code.

To undo this PR, take the code out first, then run the rollback. No codes or orders are lost.
