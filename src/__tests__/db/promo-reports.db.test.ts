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
