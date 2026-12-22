import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createStudentsLoader } from "@/app/admin/students/studentsLoader";

// ─── Attendees list: only the latest request may update the page ───────────
// Seen on staging 2026-12-22: "Clear all" then "Ticket: Collected" sent the
// unfiltered and the collected=yes requests back to back. The unfiltered reply
// landed last and replaced the filtered rows, so the chip said "Collected"
// while all orders were listed.

interface Deferred {
  url: string;
  signal: AbortSignal | undefined;
  resolve: (body: unknown, status?: number) => void;
  reject: (err: unknown) => void;
}

/** A fetch whose replies the test releases by hand, in any order. */
function manualFetch() {
  const calls: Deferred[] = [];
  const fetchImpl = vi.fn((url: string, init?: RequestInit) => {
    return new Promise<Response>((resolve, reject) => {
      calls.push({
        url,
        signal: init?.signal ?? undefined,
        resolve: (body, status = 200) =>
          resolve(new Response(JSON.stringify(body), { status })),
        reject,
      });
    });
  });
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch };
}

function harness() {
  const { calls, fetchImpl } = manualFetch();
  const state = {
    rows: [] as unknown[],
    pagination: null as unknown,
    loading: false,
    error: null as string | null,
  };
  const loader = createStudentsLoader({
    fetch: fetchImpl,
    onStart: () => {
      state.loading = true;
      state.error = null;
    },
    onData: (json) => {
      state.rows = json.data ?? [];
      state.pagination = json.pagination ?? null;
    },
    onError: (message) => {
      state.error = message;
    },
    onSettled: () => {
      state.loading = false;
    },
  });
  return { calls, state, loader };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

const ALL = { data: Array.from({ length: 61 }, (_, i) => ({ id: `all-${i}` })), pagination: { total: 61 } };
const COLLECTED = { data: [{ id: "collected-1" }], pagination: { total: 1 } };

describe("createStudentsLoader", () => {
  it("keeps the newer filter's rows when the older reply arrives last", async () => {
    const { calls, state, loader } = harness();

    const older = loader.load("page=1&page_size=20");
    const newer = loader.load("page=1&page_size=20&collected=yes");
    expect(calls.map((c) => c.url)).toEqual([
      "/api/admin/students?page=1&page_size=20",
      "/api/admin/students?page=1&page_size=20&collected=yes",
    ]);

    // Newer reply first, then the stale unfiltered one.
    calls[1].resolve(COLLECTED);
    await newer;
    calls[0].resolve(ALL);
    await older;
    await flush();

    expect(state.rows).toEqual(COLLECTED.data);
    expect(state.pagination).toEqual({ total: 1 });
    expect(state.loading).toBe(false);
    expect(state.error).toBeNull();
  });

  it("keeps loading on until the newer request settles, whatever order they arrive", async () => {
    const { calls, state, loader } = harness();

    const older = loader.load("a=1");
    const newer = loader.load("a=2");

    calls[0].resolve(ALL);
    await older;
    await flush();
    // The stale reply must neither apply its rows nor end the spinner.
    expect(state.rows).toEqual([]);
    expect(state.loading).toBe(true);

    calls[1].resolve(COLLECTED);
    await newer;
    expect(state.rows).toEqual(COLLECTED.data);
    expect(state.loading).toBe(false);
  });

  it("aborts the previous request and does not show its AbortError", async () => {
    const { calls, state, loader } = harness();

    const older = loader.load("a=1");
    const firstSignal = calls[0].signal!;
    loader.load("a=2");
    expect(firstSignal.aborted).toBe(true);

    // What real fetch does when its signal is aborted.
    calls[0].reject(new DOMException("The operation was aborted.", "AbortError"));
    await older;
    expect(state.error).toBeNull();
    expect(state.loading).toBe(true);
  });

  it("ignores a stale request's failure but shows the latest one's", async () => {
    const { calls, state, loader } = harness();

    const older = loader.load("a=1");
    const newer = loader.load("a=2");

    calls[0].resolve({}, 500);
    await older;
    await flush();
    expect(state.error).toBeNull();

    calls[1].resolve({}, 503);
    await newer;
    expect(state.error).toBe("503");
    expect(state.loading).toBe(false);
  });

  it("applies nothing after cancel (page unmounted)", async () => {
    const { calls, state, loader } = harness();

    const p = loader.load("a=1");
    loader.cancel();
    expect(calls[0].signal!.aborted).toBe(true);

    calls[0].resolve(ALL);
    await p;
    await flush();
    expect(state.rows).toEqual([]);
    expect(state.error).toBeNull();
  });

  it("a retry after a failure loads normally", async () => {
    const { calls, state, loader } = harness();

    const first = loader.load("a=1");
    calls[0].resolve({}, 500);
    await first;
    expect(state.error).toBe("500");

    const retry = loader.load("a=1");
    expect(state.error).toBeNull();
    calls[1].resolve(COLLECTED);
    await retry;
    expect(state.rows).toEqual(COLLECTED.data);
    expect(state.loading).toBe(false);
  });
});

describe("Attendees page uses the loader", () => {
  it("routes the list fetch through createStudentsLoader", () => {
    const src = readFileSync(
      path.resolve(__dirname, "../../app/admin/students/page.tsx"),
      "utf8",
    );
    expect(src).toMatch(/createStudentsLoader(<[^>]*>)?\(\{/);
    // The list must not be set from a bare fetch any more.
    expect(src).not.toMatch(/await fetch\(`\/api\/admin\/students\?\$\{qs\}`\)/);
  });
});
