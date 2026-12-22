import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

type Result = { data: unknown; error: unknown };

let updateResult: Result;
let lookup: Result;
const updates: unknown[] = [];
const filters: [string, string, unknown][] = [];

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, requireAuth: vi.fn() };
});

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      if (table !== "enrollments") throw new Error(`Unexpected table: ${table}`);
      let updating = false;
      const chain = {
        update: (payload: unknown) => {
          updating = true;
          updates.push(payload);
          return chain;
        },
        select: () => (updating ? Promise.resolve(updateResult) : chain),
        eq: (column: string, value: unknown) => {
          filters.push(["eq", column, value]);
          return chain;
        },
        is: (column: string, value: unknown) => {
          filters.push(["is", column, value]);
          return chain;
        },
        maybeSingle: () => Promise.resolve(lookup),
      };
      return chain;
    },
  }),
}));

import { requireAuth } from "@/lib/api";
import { POST, DELETE } from "@/app/api/admin/enrollments/[id]/collected/route";

const params = { params: { id: "order-1" } };
const req = (method: string) =>
  new NextRequest("http://localhost/api/admin/enrollments/order-1/collected", { method });

function signedIn(role: "owner" | "staff", isAgent = false) {
  vi.mocked(requireAuth).mockResolvedValue({
    tenantId: "tenant-A",
    user: { id: "user-1", role, full_name: "Su Su", email: "su@example.com" },
    isAgent,
  } as unknown as Awaited<ReturnType<typeof requireAuth>>);
}

beforeEach(() => {
  updates.length = 0;
  filters.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
  signedIn("staff");
  updateResult = {
    data: [{ collected_at: "2026-12-01T08:00:00.000Z", collected_by_name: "Su Su" }],
    error: null,
  };
  lookup = { data: null, error: null };
});

describe("POST /api/admin/enrollments/[id]/collected", () => {
  it("lets any staff member mark a confirmed, uncollected order, and records who", async () => {
    const res = await POST(req("POST"), params);
    expect(res.status).toBe(200);
    expect(updates[0]).toMatchObject({ collected_by: "user-1", collected_by_name: "Su Su" });
    expect(filters).toEqual(
      expect.arrayContaining([
        ["eq", "id", "order-1"],
        ["eq", "tenant_id", "tenant-A"],
        ["eq", "status", "confirmed"],
        ["is", "collected_at", null],
      ]),
    );
    await expect(res.json()).resolves.toMatchObject({ collected_by_name: "Su Su" });
  });

  it("never touches the order status or payment", async () => {
    await POST(req("POST"), params);
    expect(Object.keys(updates[0] as object).sort()).toEqual(
      ["collected_at", "collected_by", "collected_by_name"],
    );
  });

  it("refuses an order that is not confirmed", async () => {
    updateResult = { data: [], error: null };
    lookup = { data: { status: "pending_payment", collected_at: null, collected_by_name: null }, error: null };
    const res = await POST(req("POST"), params);
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ message: "Only confirmed orders can be collected." });
  });

  it("reports who already collected it instead of overwriting", async () => {
    updateResult = { data: [], error: null };
    lookup = {
      data: { status: "confirmed", collected_at: "2026-11-30T08:00:00.000Z", collected_by_name: "Aye" },
      error: null,
    };
    const res = await POST(req("POST"), params);
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ collected_by_name: "Aye" });
  });

  it("answers 404 for an order of another tenant or none at all", async () => {
    updateResult = { data: [], error: null };
    const res = await POST(req("POST"), params);
    expect(res.status).toBe(404);
  });

  it("refuses the Telegram agent", async () => {
    signedIn("owner", true);
    const res = await POST(req("POST"), params);
    expect(res.status).toBe(403);
    expect(updates).toHaveLength(0);
  });
});

describe("DELETE /api/admin/enrollments/[id]/collected", () => {
  it("refuses staff: only the owner can undo", async () => {
    const res = await DELETE(req("DELETE"), params);
    expect(res.status).toBe(403);
    expect(updates).toHaveLength(0);
  });

  it("lets the owner clear the mark on their own tenant's order", async () => {
    signedIn("owner");
    updateResult = { data: [{ id: "order-1" }], error: null };
    const res = await DELETE(req("DELETE"), params);
    expect(res.status).toBe(200);
    expect(updates[0]).toEqual({ collected_at: null, collected_by: null, collected_by_name: null });
    expect(filters).toEqual(
      expect.arrayContaining([
        ["eq", "id", "order-1"],
        ["eq", "tenant_id", "tenant-A"],
      ]),
    );
  });
});
