import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";
import type { AuthContext } from "@/lib/api";

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return { ...actual, requireOwner: vi.fn(), requireAuth: vi.fn() };
});

import { requireOwner } from "@/lib/api";
import { PATCH } from "@/app/api/intakes/[id]/route";

// Owner decision 2026-12-23: new events default to the bare-id QR for
// third-party scanners; the signed QR is set per event in the edit form.

interface World {
  /** The event's stored format; null = the event is not found for this tenant. */
  stored: string | null;
  orders: { enrollments: number | null; enrollment_items: number | null };
  updateResult?: { data?: unknown; error?: unknown };
  /** What PATCH wrote, or null when it never reached the update. */
  written: Record<string, unknown> | null;
  /** Every intakes read, as its select list. */
  reads: string[];
}

function supabase(world: World) {
  return {
    from(table: string) {
      let mode: "read" | "update" | "count" = "read";
      const b: Record<string, unknown> = {
        select(cols: string) {
          if (table === "intakes" && mode !== "update") world.reads.push(cols);
          if (table !== "intakes") mode = "count";
          return b;
        },
        update(payload: Record<string, unknown>) {
          mode = "update";
          world.written = payload;
          return b;
        },
        eq() {
          return b;
        },
        single() {
          if (mode === "update") {
            return Promise.resolve({ data: { id: "intake-1", ...world.written }, error: null, ...world.updateResult });
          }
          return Promise.resolve(
            world.stored === null
              ? { data: null, error: { code: "PGRST116" } }
              : { data: { ticket_qr_format: world.stored }, error: null },
          );
        },
        then(resolve: (v: unknown) => unknown) {
          const count = world.orders[table as "enrollments" | "enrollment_items"];
          const answer = count === null ? { count: null, error: { message: "x" } } : { count, error: null };
          return Promise.resolve({ data: null, ...answer }).then(resolve);
        },
      };
      return b;
    },
  };
}

function world(partial: Partial<World> = {}): World {
  return {
    stored: "uuid",
    orders: { enrollments: 0, enrollment_items: 0 },
    written: null,
    reads: [],
    ...partial,
  };
}

function ctx(w: World): AuthContext {
  return { supabase: supabase(w) as never, tenantId: "tenant-owner", user: {} as never, isAgent: false, agentChatId: null };
}

async function patch(w: World, body: unknown) {
  vi.mocked(requireOwner).mockResolvedValue(ctx(w));
  const req = new Request("http://acme.localhost/api/intakes/intake-1", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return PATCH(req as never, { params: { id: "intake-1" } });
}

beforeEach(() => vi.clearAllMocks());

describe("PATCH /api/intakes/[id] — ticket_qr_format", () => {
  it.each([["JWT"], ["qr"], [null], [1], [{}]])("400 for %j, with no write", async (value) => {
    const w = world();
    const res = await patch(w, { ticket_qr_format: value });
    expect(res.status).toBe(400);
    expect(w.written).toBeNull();
  });

  it.each([["jwt", "uuid"], ["uuid", "jwt"]])("an owner can switch to %s while the event has no orders", async (to, from) => {
    const w = world({ stored: from });
    const res = await patch(w, { ticket_qr_format: to });
    expect(res.status).toBe(200);
    expect(w.written).toEqual({ ticket_qr_format: to });
  });

  it("409 once the event has single orders, with no write", async () => {
    const w = world({ stored: "uuid", orders: { enrollments: 3, enrollment_items: 0 } });
    const res = await patch(w, { ticket_qr_format: "jwt" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "Conflict",
      message: "This event already has orders, so the QR format can't be changed.",
    });
    expect(w.written).toBeNull();
  });

  it("409 once the event has cart orders", async () => {
    const w = world({ stored: "jwt", orders: { enrollments: 0, enrollment_items: 1 } });
    expect((await patch(w, { ticket_qr_format: "uuid" })).status).toBe(409);
    expect(w.written).toBeNull();
  });

  it("409 when the order count fails (fails closed)", async () => {
    const w = world({ stored: "uuid", orders: { enrollments: null, enrollment_items: 0 } });
    expect((await patch(w, { ticket_qr_format: "jwt" })).status).toBe(409);
    expect(w.written).toBeNull();
  });

  it("re-sending the stored format passes even with orders", async () => {
    const w = world({ stored: "jwt", orders: { enrollments: 5, enrollment_items: 5 } });
    const res = await patch(w, { ticket_qr_format: "jwt" });
    expect(res.status).toBe(200);
    expect(w.written).toEqual({ ticket_qr_format: "jwt" });
  });

  it("404 when the event is not this tenant's, with no write", async () => {
    const w = world({ stored: null });
    expect((await patch(w, { ticket_qr_format: "jwt" })).status).toBe(404);
    expect(w.written).toBeNull();
  });

  it("400 for protection together with the ticket id, before any read or write", async () => {
    const w = world();
    const res = await patch(w, { ticket_protection: true, ticket_qr_format: "uuid" });
    expect(res.status).toBe(400);
    expect((await res.json()).message).toBe("Account-bound tickets need the signed QR format.");
    expect(w.reads).toEqual([]);
    expect(w.written).toBeNull();
  });

  it("protection with the signed code is written together", async () => {
    const w = world({ stored: "uuid" });
    const res = await patch(w, { ticket_protection: true, ticket_qr_format: "jwt" });
    expect(res.status).toBe(200);
    expect(w.written).toEqual({ ticket_protection: true, ticket_qr_format: "jwt" });
  });

  it("an order committed after the count: the trigger's ticket_qr_format_locked → the same 409", async () => {
    const w = world({
      stored: "uuid",
      updateResult: { data: null, error: { code: "P0001", message: "ticket_qr_format_locked" } },
    });
    const res = await patch(w, { ticket_qr_format: "jwt" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "Conflict",
      message: "This event already has orders, so the QR format can't be changed.",
    });
  });

  it("the ticket id on a protected event → the CHECK's 409", async () => {
    const w = world({
      stored: "jwt",
      updateResult: {
        data: null,
        error: { code: "23514", message: 'violates check constraint "intakes_ticket_protection_needs_jwt"' },
      },
    });
    const res = await patch(w, { ticket_qr_format: "uuid" });
    expect(res.status).toBe(409);
    expect((await res.json()).message).toBe("Account-bound tickets need the signed QR format.");
  });

  it("is not read or written when absent", async () => {
    const w = world();
    await patch(w, { name: "Sky Festival" });
    expect(w.reads).toEqual([]);
    expect(w.written).not.toHaveProperty("ticket_qr_format");
  });

  it("a non-owner stays 403", async () => {
    vi.mocked(requireOwner).mockResolvedValue(
      NextResponse.json({ error: "Forbidden", message: "Owner only." }, { status: 403 }),
    );
    const req = new Request("http://acme.localhost/api/intakes/intake-1", {
      method: "PATCH",
      body: JSON.stringify({ ticket_qr_format: "jwt" }),
    });
    expect((await PATCH(req as never, { params: { id: "intake-1" } })).status).toBe(403);
  });
});
