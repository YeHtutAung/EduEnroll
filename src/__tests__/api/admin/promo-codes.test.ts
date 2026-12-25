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
