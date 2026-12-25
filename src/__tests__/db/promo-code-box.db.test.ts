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
