import { describe, expect, it, vi } from "vitest";
import { tenantUsesTicketProtection } from "@/server/tenants/usesTicketProtection";

/** A minimal stand-in for admin.from("intakes").select().eq().eq().limit(). */
function fakeAdmin(result: { data: unknown; error: unknown } | Error) {
  const calls: unknown[][] = [];
  const chain = {
    select: (...a: unknown[]) => (calls.push(["select", ...a]), chain),
    eq: (...a: unknown[]) => (calls.push(["eq", ...a]), chain),
    limit: (...a: unknown[]) => {
      calls.push(["limit", ...a]);
      return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
    },
  };
  const admin = { from: vi.fn((t: string) => (calls.push(["from", t]), chain)) };
  return { admin: admin as never, calls };
}

describe("tenantUsesTicketProtection", () => {
  it("true when the tenant has a protected intake, asking for exactly that", async () => {
    const { admin, calls } = fakeAdmin({ data: [{ id: "i1" }], error: null });
    await expect(tenantUsesTicketProtection(admin, "t1")).resolves.toBe(true);
    expect(calls).toEqual([
      ["from", "intakes"],
      ["select", "id"],
      ["eq", "tenant_id", "t1"],
      ["eq", "ticket_protection", true],
      ["limit", 1],
    ]);
  });

  it("false when there is none", async () => {
    const { admin } = fakeAdmin({ data: [], error: null });
    await expect(tenantUsesTicketProtection(admin, "t1")).resolves.toBe(false);
  });

  it("false on a read error, an odd answer or a throw", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(tenantUsesTicketProtection(fakeAdmin({ data: null, error: { code: "x" } }).admin, "t1")).resolves.toBe(false);
    await expect(tenantUsesTicketProtection(fakeAdmin({ data: "odd", error: null }).admin, "t1")).resolves.toBe(false);
    await expect(tenantUsesTicketProtection(fakeAdmin(new Error("down")).admin, "t1")).resolves.toBe(false);
    quiet.mockRestore();
  });
});
