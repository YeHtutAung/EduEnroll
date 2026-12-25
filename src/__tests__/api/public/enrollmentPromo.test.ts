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
