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

  // ── promo_code_results (20261226120000) ──────────────────────────────────

  it("adds up each code's results, counting uses as the limit does", async () => {
    const w = await makeWorld();
    const code = await makeCode(w, "SKY10", { max_uses: 4 });
    const other = await makeCode(w, "NONE");
    const orders = [];
    for (let i = 0; i < 4; i++) {
      orders.push(await makeOrder(w));
      expect((await apply(orders[i], w.tenant, "SKY10")).outcome).toBe("applied");
    }
    await sql(`UPDATE enrollments SET status = 'confirmed' WHERE id = ANY($1)`, [[orders[0], orders[1]]]);
    // Archiving a paid order needs its verified payment.
    await sql(`INSERT INTO payments (enrollment_id, tenant_id, amount, status) VALUES ($1,$2,45000,'verified')`, [orders[1], w.tenant]);
    await sql(`SELECT archive_internal_test_enrollment($1, 'promo test')`, [orders[1]]);
    expect(await sql(`SELECT 1 FROM enrollments WHERE id = $1 AND internal_test_at IS NOT NULL`, [orders[1]])).toHaveLength(1);
    await sql(`UPDATE enrollments SET status = 'rejected' WHERE id = $1`, [orders[2]]);

    const owner = await makeUser(w.tenant, "owner");
    const read = async () => (await as(owner, (c) => c.query(`SELECT promo_code_results($1) AS r`, [w.tenant]))).rows[0].r;
    // One paid, one waiting. The archived and the rejected order do not count.
    expect(await read()).toEqual({ [code]: { uses: 2, paid_orders: 1, net_sales: 45_000, discount_given: 5_000 } });
    expect(await read()).not.toHaveProperty(other);

    // The page's count and the limit agree: two uses are left, not one or three.
    expect((await apply(await makeOrder(w), w.tenant, "SKY10")).outcome).toBe("applied");
    expect((await apply(await makeOrder(w), w.tenant, "SKY10")).outcome).toBe("applied");
    expect((await apply(await makeOrder(w), w.tenant, "SKY10")).outcome).toBe("used_up");
    expect((await read())[code].uses).toBe(4);
  });

  it("shows staff their own tenant's results only, and nothing to the public", async () => {
    const [a, b] = [await makeWorld(), await makeWorld()];
    await makeCode(b, "THEIRS");
    await apply(await makeOrder(b), b.tenant, "THEIRS");
    const staff = await makeUser(a.tenant, "staff");
    const read = `SELECT promo_code_results($1) AS r`;
    expect((await as(staff, (c) => c.query(read, [b.tenant]))).rows[0].r).toEqual({});
    const [{ anon }] = await sql<{ anon: boolean }>(
      `SELECT has_function_privilege('anon', 'public.promo_code_results(uuid)', 'EXECUTE') AS anon`);
    expect(anon).toBe(false);
  });
});
