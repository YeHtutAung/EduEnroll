# Tenant Header Log in / My tickets Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On tenants that use ticket protection, every public page's header shows **Log in** (signed out) or **My tickets** + Log out (signed-in buyer), and signing in happens in a pop-up on the current page; the protected-event gate opens the same pop-up.

**Architecture:** The server layout decides `showAccount` (tenant has any `ticket_protection` intake) and wraps the header and main in a client `AccountDialogProvider` that owns one dialog. The dialog mounts the existing `AccountSignIn` flow in a new `dialog` mode (no URL reads, no `goNext`, reload on signed-in). A small client `TenantAccountMenu` in the header reads the existing `GET /api/account/profile`. Logic lives in pure helpers so it can be tested in vitest's node environment.

**Tech Stack:** Next.js 14 App Router, React 18, TypeScript, Tailwind, Supabase JS (admin + browser clients), vitest (node env, `react-dom/server` for views).

**Spec:** `docs/superpowers/specs/2026-11-29-tenant-header-login-design.md` (approved 2026-11-29).

---

## Before you start

- Work in a worktree on a feature branch cut from `origin/dev` (`git fetch origin && git switch -c feat/tenant-header-login origin/dev`). Confirm `git config user.email` is the personal address before the first commit.
- Run `npm ci` in the worktree if `node_modules` is missing.
- Tests run in **node** (no DOM). Test React views with `renderToStaticMarkup`; test behaviour through the pure helpers this plan adds. Effects and click handlers are not exercised by vitest; the staging check covers them.
- In a nested worktree, lint with `npx eslint --no-eslintrc -c .eslintrc.json src` (plain `npm run lint` exits 2 there). `npm run build` needs the dev env vars; load them without printing values: `( set -a; . <main checkout>/.env.local >/dev/null 2>&1; set +a; npm run build )`.
- No migration. No new API route.
- Myanmar strings added here are drafts: mark them `NEEDS NATIVE REVIEW`.

## File map

| File | Status | Responsibility |
|---|---|---|
| `src/server/tenants/usesTicketProtection.ts` | create | `tenantUsesTicketProtection(admin, tenantId)`: any protected intake? never throws, false on error |
| `src/lib/account/accountMenu.ts` | create | `resolveAccountMenu(fetcher)`: profile answer → `MenuState` |
| `src/components/tenant/TenantAccountMenu.tsx` | create | header control: `AccountMenuView` (pure) + client wrapper |
| `src/components/tenant/accountDialogPolicy.ts` | create | pure: `canDismiss(state)`, `sessionMayExist(state)`, `closeAction(touched)` |
| `src/components/tenant/AccountDialog.tsx` | create | `AccountDialogProvider`, `useAccountDialog()`, the modal |
| `src/app/(public)/account/accountFlow.ts` | modify | add pure `bootPlan(mode, search, dialogNext)` |
| `src/app/(public)/account/AccountSignIn.tsx` | modify | `mode` / `next` / `onSignedIn` / `onStateChange` props |
| `src/app/(public)/layout.tsx` | modify | read tenant `id`, compute `showAccount`, wrap in provider, render menu |
| `src/components/enroll/ProtectedGate.tsx` | modify | optional `onSignIn`, `signInClickHandler()` |
| `src/app/(public)/enroll/form/page.tsx` | modify | pass `onSignIn` |
| `src/app/(public)/enroll/[slug]/checkout/page.tsx` | modify | pass `onSignIn` |
| `src/app/(public)/enroll/[slug]/checkout/new/page.tsx` | modify | pass `onSignIn` |
| `src/__tests__/tenant/*.test.ts(x)`, `src/__tests__/account/accountFlowDialog.test.ts`, `src/__tests__/enrollment/protectedGate.test.tsx` | create / modify | tests |

---

### Task 1: Does the tenant use ticket protection?

**Files:**
- Create: `src/server/tenants/usesTicketProtection.ts`
- Test: `src/__tests__/tenant/usesTicketProtection.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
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
```

- [ ] **Step 2: Run it, expect FAIL** (module not found)

Run: `npx vitest run src/__tests__/tenant/usesTicketProtection.test.ts`

- [ ] **Step 3: Implement**

```ts
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

// ─── Header account control: does this tenant use account-bound tickets? ────
//
// The header shows Log in / My tickets only on tenants with at least one
// intake that has (or had) ticket protection on (design 2026-11-29, §2).
// Protection can't be switched off once an event has orders, so "ever" and
// "now" are the same question. Never throws: on any failure the header simply
// stays as it was, and /account still works by URL.
export async function tenantUsesTicketProtection(
  admin: SupabaseClient<Database>,
  tenantId: string,
): Promise<boolean> {
  try {
    const { data, error } = (await admin
      .from("intakes")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("ticket_protection", true)
      .limit(1)) as unknown as { data: unknown; error: unknown };
    if (error || !Array.isArray(data)) {
      console.error("[usesTicketProtection] intakes lookup failed");
      return false;
    }
    return data.length > 0;
  } catch {
    console.error("[usesTicketProtection] intakes lookup threw");
    return false;
  }
}
```

- [ ] **Step 4: Run it, expect PASS.**
- [ ] **Step 5: Commit** `feat(tenant): read whether a tenant uses ticket protection`

---

### Task 2: The header's account state

**Files:**
- Create: `src/lib/account/accountMenu.ts`
- Test: `src/__tests__/tenant/accountMenu.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it, vi } from "vitest";
import { resolveAccountMenu } from "@/lib/account/accountMenu";

const res = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("resolveAccountMenu", () => {
  it("asks the profile route, uncached", async () => {
    const fetcher = vi.fn().mockResolvedValue(res(401));
    await resolveAccountMenu(fetcher);
    expect(fetcher).toHaveBeenCalledWith("/api/account/profile", { cache: "no-store" });
  });

  it("200 with an email is a signed-in buyer", async () => {
    await expect(resolveAccountMenu(vi.fn().mockResolvedValue(res(200, { email: " a@b.co " })))).resolves.toEqual({
      kind: "signedIn",
      email: "a@b.co",
    });
  });

  it("403 is a staff session: show nothing", async () => {
    await expect(resolveAccountMenu(vi.fn().mockResolvedValue(res(403)))).resolves.toEqual({ kind: "staff" });
  });

  it("401, 503, a 200 without an email, or a network error all offer Log in", async () => {
    for (const f of [
      vi.fn().mockResolvedValue(res(401)),
      vi.fn().mockResolvedValue(res(503)),
      vi.fn().mockResolvedValue(res(200, {})),
      vi.fn().mockRejectedValue(new Error("offline")),
    ]) {
      await expect(resolveAccountMenu(f)).resolves.toEqual({ kind: "signedOut" });
    }
  });
});
```

- [ ] **Step 2: Run it, expect FAIL.** `npx vitest run src/__tests__/tenant/accountMenu.test.ts`
- [ ] **Step 3: Implement**

```ts
// ─── The header account control's state (design 2026-11-29, §3) ─────────────
//
// GET /api/account/profile answers 200 for a buyer, 401 for no buyer session,
// 403 only for a staff session (requireBuyer), 503 on a failed check. Staff
// see nothing (the control never touches their admin session); every other
// non-buyer answer offers Log in, and the pop-up reports its own errors.

export type MenuState =
  | { kind: "loading" }
  | { kind: "signedIn"; email: string }
  | { kind: "signedOut" }
  | { kind: "staff" };

type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

export async function resolveAccountMenu(
  fetcher: Fetcher = (input, init) => fetch(input, init),
): Promise<Exclude<MenuState, { kind: "loading" }>> {
  try {
    const res = await fetcher("/api/account/profile", { cache: "no-store" });
    if (res.status === 403) return { kind: "staff" };
    if (res.status === 200) {
      const body = (await res.json().catch(() => null)) as { email?: unknown } | null;
      const email = typeof body?.email === "string" ? body.email.trim() : "";
      if (email) return { kind: "signedIn", email };
    }
    return { kind: "signedOut" };
  } catch {
    return { kind: "signedOut" };
  }
}
```

- [ ] **Step 4: Run it, expect PASS.**
- [ ] **Step 5: Commit** `feat(account): header account state from the profile route`

---

### Task 3: The pop-up's dismissal rules

**Files:**
- Create: `src/components/tenant/accountDialogPolicy.ts`
- Test: `src/__tests__/tenant/accountDialogPolicy.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { canDismiss, closeAction, sessionMayExist } from "@/components/tenant/accountDialogPolicy";
import type { AccountState } from "@/app/(public)/account/accountFlow";

describe("canDismiss", () => {
  it("blocks closing while anything is in flight (send, verify, profile POST, sign-out)", () => {
    const busy: AccountState[] = [
      { step: "code", email: "a@b.co", busy: true, notice: null },
      { step: "email", email: "", busy: true, notice: null },
      { step: "profileFailed", email: "", busy: true },
      { step: "staffSession", canSignOut: true, busy: true },
    ];
    for (const s of busy) expect(canDismiss(s)).toBe(false);
  });

  it("allows closing when idle, and before the flow has booted", () => {
    expect(canDismiss(null)).toBe(true);
    expect(canDismiss({ step: "loading" })).toBe(true);
    expect(canDismiss({ step: "email", email: "", busy: false, notice: null })).toBe(true);
    expect(canDismiss({ step: "code", email: "a@b.co", busy: false, notice: "wrongCode" })).toBe(true);
  });
});

describe("sessionMayExist / closeAction", () => {
  it("a session may exist once a code was accepted (profile failed) or signed in", () => {
    expect(sessionMayExist({ step: "profileFailed", email: "", busy: false })).toBe(true);
    expect(sessionMayExist({ step: "signedIn", email: "a@b.co", busy: false })).toBe(true);
    expect(sessionMayExist({ step: "code", email: "a@b.co", busy: false, notice: "wrongCode" })).toBe(false);
    expect(sessionMayExist({ step: "staffSession", canSignOut: false, busy: false })).toBe(false);
    expect(sessionMayExist(null)).toBe(false);
  });

  it("closing reloads after a possible session, otherwise just closes", () => {
    expect(closeAction(true)).toBe("reload");
    expect(closeAction(false)).toBe("close");
  });
});
```

- [ ] **Step 2: Run it, expect FAIL.**
- [ ] **Step 3: Implement**

```ts
import type { AccountState } from "@/app/(public)/account/accountFlow";

// ─── When the log-in pop-up may close (design 2026-11-29, §4) ───────────────
//
// While a request is in flight the pop-up can't close: an unmount would drop
// the profile POST that creates a first-time buyer's profile. Once a code has
// been accepted a session may exist, so closing reloads the page (the header
// and the gate then re-check the session) instead of just hiding the pop-up.

export function canDismiss(state: AccountState | null): boolean {
  return !(state && "busy" in state && state.busy);
}

export function sessionMayExist(state: AccountState | null): boolean {
  return state?.step === "profileFailed" || state?.step === "signedIn";
}

export function closeAction(sessionTouched: boolean): "reload" | "close" {
  return sessionTouched ? "reload" : "close";
}
```

- [ ] **Step 4: Run it, expect PASS.**
- [ ] **Step 5: Commit** `feat(account): dismissal rules for the log-in pop-up`

---

### Task 4: `AccountSignIn` dialog mode

**Files:**
- Modify: `src/app/(public)/account/accountFlow.ts` (add `bootPlan`)
- Modify: `src/app/(public)/account/AccountSignIn.tsx:478-678`
- Test: `src/__tests__/account/accountFlowDialog.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { accountReducer, bootPlan, initialAccount } from "@/app/(public)/account/accountFlow";

describe("bootPlan", () => {
  it("page mode reads ?next= and ?notice= from the URL, and strips the notice", () => {
    expect(bootPlan("page", "?next=%2Fenroll%2Fx&notice=staff")).toEqual({
      next: "/enroll/x",
      notice: "staff",
      stripNotice: true,
    });
    expect(bootPlan("page", "")).toEqual({ next: "/account", notice: null, stripNotice: false });
  });

  it("dialog mode never reads the host page's URL; next is the given page", () => {
    expect(bootPlan("dialog", "?next=%2Fevil&notice=staff", "/enroll/plan-2026?x=1")).toEqual({
      next: "/enroll/plan-2026?x=1",
      notice: null,
      stripNotice: false,
    });
    // An unsafe page falls back to /account, like every next.
    expect(bootPlan("dialog", "", "//evil.example").next).toBe("/account");
  });

  it("dialog boot starts with the profile load", () => {
    expect(initialAccount(bootPlan("dialog", "", "/x").notice).effects).toEqual([{ type: "loadProfile" }]);
  });

  it("a buyer already signed in reaches signedIn on the profile load, even with next=/account", () => {
    const t = accountReducer({ step: "loading" }, { type: "profileLoaded", status: 200, email: "a@b.co" }, { next: "/account" });
    expect(t.state.step).toBe("signedIn");
  });
});

describe("AccountSignIn dialog wiring (source)", () => {
  const src = readFileSync(path.join(process.cwd(), "src/app/(public)/account/AccountSignIn.tsx"), "utf8");

  it("ignores goNext in dialog mode", () => {
    expect(src).toMatch(/case "goNext": \{\s*\n\s*if \(mode === "dialog"\) return;/);
  });

  it("calls onSignedIn when the state reaches signedIn (not via goNext)", () => {
    expect(src).toMatch(/mode === "dialog" && state\.step === "signedIn"/);
  });

  it("boots through bootPlan", () => {
    expect(src).toContain("bootPlan(mode, window.location.search, next)");
  });
});
```

- [ ] **Step 2: Run it, expect FAIL.** `npx vitest run src/__tests__/account/accountFlowDialog.test.ts`

- [ ] **Step 3: Add `bootPlan` to `accountFlow.ts`** (after `hrefWithoutNotice`):

```ts
export type AccountMode = "page" | "dialog";

/**
 * Where the flow starts. Page mode (/account) reads ?next= and ?notice= from
 * the URL and strips the notice. Dialog mode (the header pop-up, design
 * 2026-11-29 §4) never touches the host page's URL: next is the page the
 * pop-up opened on (used only for Google), through safeNext().
 */
export function bootPlan(
  mode: AccountMode,
  search: string,
  dialogNext?: string,
): { next: string; notice: string | null; stripNotice: boolean } {
  if (mode === "dialog") return { next: safeNext(dialogNext ?? ""), notice: null, stripNotice: false };
  const notice = noticeFromSearch(search);
  return { next: nextFromSearch(search), notice, stripNotice: notice !== null };
}
```

- [ ] **Step 4: Change `AccountSignIn`.**

Signature (replace `export default function AccountSignIn() {`):

```tsx
export interface AccountSignInProps {
  /** "dialog": the header pop-up (design 2026-11-29 §4). Default "page" (/account). */
  mode?: AccountMode;
  /** Dialog mode: the page the pop-up opened on (path + query). */
  next?: string;
  /** Dialog mode: called whenever the state reaches signedIn, by any path. */
  onSignedIn?: () => void;
  /** Every state change, for the pop-up's dismissal rules. */
  onStateChange?: (state: AccountState) => void;
}

export default function AccountSignIn({ mode = "page", next, onSignedIn, onStateChange }: AccountSignInProps = {}) {
```

In the `./accountFlow` import list, add `bootPlan` and `type AccountMode`, and **remove `noticeFromSearch`**: after this change its only use moves into `bootPlan`, and an unused import fails lint (`@typescript-eslint/no-unused-vars` via `next/typescript`). Keep `nextFromSearch` and `hrefWithoutNotice`; they are still used.

In the effect runner, replace the `goNext` case:

```tsx
      case "goNext": {
        if (mode === "dialog") return;
        // (Dialog mode reloads the page on signedIn instead; see the effect below.)
        // effect.to passed safeNext(): a same-origin path only.
        router.replace(effect.to);
        return;
      }
```

In the mount effect, replace the block inside `if (!boot.current.started) { ... }` with:

```tsx
    if (!boot.current.started) {
      const plan = bootPlan(mode, window.location.search, next);
      ctxRef.current = { next: plan.next };
      if (plan.stripNotice) {
        window.history.replaceState(window.history.state, "", hrefWithoutNotice(window.location.href));
      }
      const first = bootOnce(boot.current, initialAccount(plan.notice));
      if (first) {
        stateRef.current = first.state;
        setState(first.state);
        for (const effect of first.effects) void runRef.current(effect);
      }
    }
```

Add `mode` and `next` to that effect's dependency list (`[dispatch, mode, next]`); both are fixed for the life of an instance.

After the mount effect, add:

```tsx
  // Keep the latest callbacks without re-running effects.
  const onSignedInRef = useRef(onSignedIn);
  const onStateChangeRef = useRef(onStateChange);
  onSignedInRef.current = onSignedIn;
  onStateChangeRef.current = onStateChange;

  useEffect(() => {
    onStateChangeRef.current?.(state);
    // Dialog mode: reaching signedIn by ANY path (code + profile POST, or a
    // 200 on the profile load) reloads the host page. Not tied to goNext,
    // which signedIn() emits only when next isn't /account.
    if (mode === "dialog" && state.step === "signedIn") onSignedInRef.current?.();
  }, [state, mode]);
```

- [ ] **Step 5: Run the new test and the existing account tests, expect PASS.**

Run: `npx vitest run src/__tests__/account`

- [ ] **Step 6: Commit** `feat(account): dialog mode for the sign-in flow`

---

### Task 5: The provider and the pop-up

**Files:**
- Create: `src/components/tenant/AccountDialog.tsx`
- Test: `src/__tests__/tenant/accountDialog.test.tsx`

- [ ] **Step 1: Write the failing test**

```tsx
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AccountDialogProvider, useAccountDialog } from "@/components/tenant/AccountDialog";

function Probe({ seen }: { seen: { value: unknown } }) {
  seen.value = useAccountDialog();
  return <span>probe</span>;
}

describe("AccountDialogProvider", () => {
  it("gives children an opener and renders them, with no dialog until opened", () => {
    const seen = { value: undefined as unknown };
    const html = renderToStaticMarkup(
      <AccountDialogProvider>
        <Probe seen={seen} />
      </AccountDialogProvider>,
    );
    expect(html).toContain("probe");
    expect(html).not.toContain('role="dialog"');
    expect(typeof (seen.value as { open?: unknown })?.open).toBe("function");
  });

  it("useAccountDialog is null outside the provider", () => {
    const seen = { value: "unset" as unknown };
    renderToStaticMarkup(<Probe seen={seen} />);
    expect(seen.value).toBeNull();
  });

  it("each open mounts a fresh sign-in flow (source)", () => {
    const src = readFileSync(path.join(process.cwd(), "src/components/tenant/AccountDialog.tsx"), "utf8");
    // The dialog (and the AccountSignIn inside it) exists only while open,
    // so closing unmounts it and the next open boots fresh.
    expect(src).toContain("{isOpen && <AccountDialog");
    const provider = src.slice(src.indexOf("export function AccountDialogProvider"), src.indexOf("function AccountDialog("));
    expect(provider).not.toContain("<AccountSignIn");
    expect(src.slice(src.indexOf("function AccountDialog("))).toContain("<AccountSignIn");
  });
});
```

Add `import { readFileSync } from "node:fs";` and `import path from "node:path";` at the top of this test file.

- [ ] **Step 2: Run it, expect FAIL.**
- [ ] **Step 3: Implement**

```tsx
"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import AccountSignIn from "@/app/(public)/account/AccountSignIn";
import type { AccountState } from "@/app/(public)/account/accountFlow";
import { canDismiss, closeAction, sessionMayExist } from "./accountDialogPolicy";

// ─── The log-in pop-up, shared by the header and the gate (design 2026-11-29 §4)
//
// One provider wraps the layout's header AND main, so the header's Log in and
// a protected event's "Sign in to continue" card open the same dialog. The
// sign-in flow is mounted on open and unmounted on close, so each open boots
// fresh. Signed in → the page reloads, and the header and gate re-check.

type AccountDialogApi = { open: () => void };
const DialogContext = createContext<AccountDialogApi | null>(null);

/** The opener, or null outside the provider (callers fall back to /account). */
export function useAccountDialog(): AccountDialogApi | null {
  return useContext(DialogContext);
}

export function AccountDialogProvider({ children }: { children: ReactNode }) {
  const [isOpen, setOpen] = useState(false);
  const api = useMemo<AccountDialogApi>(() => ({ open: () => setOpen(true) }), []);
  return (
    <DialogContext.Provider value={api}>
      {children}
      {isOpen && <AccountDialog onClose={() => setOpen(false)} />}
    </DialogContext.Provider>
  );
}

function AccountDialog({ onClose }: { onClose: () => void }) {
  const stateRef = useRef<AccountState | null>(null);
  const touched = useRef(false);
  const [dismissable, setDismissable] = useState(true);
  const panelRef = useRef<HTMLDivElement>(null);
  // The page the pop-up opened on: Google returns here.
  const [next] = useState(() => `${window.location.pathname}${window.location.search}`);

  const close = useCallback(() => {
    if (!canDismiss(stateRef.current)) return;
    if (closeAction(touched.current) === "reload") {
      window.location.reload();
      return;
    }
    onClose();
  }, [onClose]);

  useEffect(() => {
    const returnTo = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      returnTo?.focus?.();
    };
  }, [close]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Log in"
        tabIndex={-1}
        className="relative max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl bg-white p-6 shadow-xl outline-none"
      >
        <button
          type="button"
          aria-label="Close"
          onClick={close}
          disabled={!dismissable}
          className="absolute right-3 top-3 rounded p-1 text-xl leading-none text-gray-500 hover:text-gray-900 disabled:opacity-30"
        >
          ×
        </button>
        <AccountSignIn
          mode="dialog"
          next={next}
          onSignedIn={() => window.location.reload()}
          onStateChange={(s) => {
            stateRef.current = s;
            if (sessionMayExist(s)) touched.current = true;
            setDismissable(canDismiss(s));
          }}
        />
      </div>
    </div>
  );
}
```

- [ ] **Step 4: Run it, expect PASS.**
- [ ] **Step 5: Commit** `feat(tenant): shared log-in pop-up provider`

---

### Task 6: The header control

**Files:**
- Create: `src/components/tenant/TenantAccountMenu.tsx`
- Test: `src/__tests__/tenant/tenantAccountMenu.test.tsx`

- [ ] **Step 1: Write the failing test**

```tsx
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AccountMenuView } from "@/components/tenant/TenantAccountMenu";

const noop = () => {};
const render = (state: Parameters<typeof AccountMenuView>[0]["state"], open = false) =>
  renderToStaticMarkup(
    <AccountMenuView state={state} open={open} busy={false} onLogIn={noop} onToggle={noop} onLogOut={noop} />,
  );

describe("AccountMenuView", () => {
  it("loading keeps a fixed-width placeholder", () => {
    expect(render({ kind: "loading" })).toContain('data-account-menu="loading"');
  });

  it("signed out shows Log in (bilingual)", () => {
    const html = render({ kind: "signedOut" });
    expect(html).toContain("Log in");
    expect(html).toContain("အကောင့်ဝင်ရန်");
    expect(html).not.toContain("My tickets");
  });

  it("a buyer gets My tickets linking to /account/tickets, and the email + Log out when open", () => {
    const closed = render({ kind: "signedIn", email: "a@b.co" });
    expect(closed).toContain('href="/account/tickets"');
    expect(closed).toContain("My tickets");
    expect(closed).not.toContain("Log out");
    const open = render({ kind: "signedIn", email: "a@b.co" }, true);
    expect(open).toContain("a@b.co");
    expect(open).toContain("Log out");
  });

  it("a staff session renders nothing", () => {
    expect(render({ kind: "staff" })).toBe("");
  });
});
```

- [ ] **Step 2: Run it, expect FAIL.**
- [ ] **Step 3: Implement**

```tsx
"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { signOutLocal } from "@/app/(public)/account/signOutLocal";
import { resolveAccountMenu, type MenuState } from "@/lib/account/accountMenu";
import { accountSignInHref } from "@/lib/enrollment/protectedGate";
import { useAccountDialog } from "./AccountDialog";

// ─── Header: Log in / My tickets (design 2026-11-29 §3) ─────────────────────
// Rendered by the (public) layout only on tenants that use ticket protection.
// NEEDS NATIVE REVIEW: the Myanmar strings below are drafts.

const COPY = {
  logIn: { en: "Log in", mm: "အကောင့်ဝင်ရန်" },
  myTickets: { en: "My tickets", mm: "ကျွန်ုပ်၏ လက်မှတ်များ" },
  logOut: { en: "Log out", mm: "ထွက်ရန်" },
};

export function AccountMenuView({
  state,
  open,
  busy,
  onLogIn,
  onToggle,
  onLogOut,
}: {
  state: MenuState;
  open: boolean;
  busy: boolean;
  onLogIn: () => void;
  onToggle: () => void;
  onLogOut: () => void;
}) {
  if (state.kind === "staff") return null;
  if (state.kind === "loading") return <span data-account-menu="loading" className="inline-block h-9 w-24" aria-hidden="true" />;
  if (state.kind === "signedOut") {
    return (
      <button
        type="button"
        data-account-menu="signedOut"
        onClick={onLogIn}
        className="rounded-full border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-900 hover:bg-gray-50"
      >
        {COPY.logIn.en} / <span className="font-myanmar">{COPY.logIn.mm}</span>
      </button>
    );
  }
  return (
    <div data-account-menu="signedIn" className="relative flex items-center gap-2">
      {/* A plain link: a full page load, like every buyer-page exit. */}
      <a href="/account/tickets" className="rounded-full bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:opacity-90">
        {COPY.myTickets.en} / <span className="font-myanmar">{COPY.myTickets.mm}</span>
      </a>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Account"
        onClick={onToggle}
        className="rounded-full border border-gray-300 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50"
      >
        ▾
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-full z-40 mt-2 w-64 rounded-xl border border-gray-200 bg-white p-3 shadow-lg">
          <p className="break-all text-sm text-gray-700">{state.email}</p>
          <button
            type="button"
            role="menuitem"
            onClick={onLogOut}
            disabled={busy}
            className="mt-3 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-900 hover:bg-gray-50 disabled:opacity-50"
          >
            {COPY.logOut.en} / <span className="font-myanmar">{COPY.logOut.mm}</span>
          </button>
        </div>
      )}
    </div>
  );
}

export default function TenantAccountMenu() {
  const dialog = useAccountDialog();
  const [state, setState] = useState<MenuState>({ kind: "loading" });
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void resolveAccountMenu().then((s) => {
      if (live) setState(s);
    });
    return () => {
      live = false;
    };
  }, []);

  const logIn = () => {
    if (dialog) dialog.open();
    else window.location.assign(accountSignInHref(window.location.pathname, window.location.search));
  };

  const logOut = async () => {
    setBusy(true);
    // Local scope; on a failed /logout it expires the session cookies itself.
    await signOutLocal(createClient(), document);
    window.location.reload();
  };

  return (
    <AccountMenuView
      state={state}
      open={open}
      busy={busy}
      onLogIn={logIn}
      onToggle={() => setOpen((o) => !o)}
      onLogOut={() => void logOut()}
    />
  );
}
```

- [ ] **Step 4: Run it, expect PASS.**
- [ ] **Step 5: Commit** `feat(tenant): header Log in / My tickets control`

---

### Task 7: Wire the layout

**Files:**
- Modify: `src/app/(public)/layout.tsx`
- Test: `src/__tests__/tenant/publicLayoutAccount.test.ts`

- [ ] **Step 1: Write the failing test** (the layout is an async server component reading `headers()`, so it is checked by source, as other layout rules in this repo are)

```ts
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const src = readFileSync(path.join(process.cwd(), "src/app/(public)/layout.tsx"), "utf8");

describe("(public) layout account wiring", () => {
  it("reads the tenant id and asks whether it uses ticket protection", () => {
    expect(src).toMatch(/\.select\("id, name, logo_url, org_type"\)/);
    expect(src).toContain("tenantUsesTicketProtection(");
  });

  it("wraps the header AND main in the provider", () => {
    const open = src.indexOf("<AccountDialogProvider>");
    const close = src.indexOf("</AccountDialogProvider>");
    expect(open).toBeGreaterThan(-1);
    expect(src.indexOf("<header")).toBeGreaterThan(open);
    expect(src.indexOf("<main")).toBeGreaterThan(open);
    expect(src.indexOf("</main>")).toBeLessThan(close);
  });

  it("renders the control only when showAccount", () => {
    expect(src).toContain("{showAccount && <TenantAccountMenu />}");
  });
});
```

- [ ] **Step 2: Run it, expect FAIL.**
- [ ] **Step 3: Edit the layout.**
  - Imports: `import { tenantUsesTicketProtection } from "@/server/tenants/usesTicketProtection";`, `import { AccountDialogProvider } from "@/components/tenant/AccountDialog";`, `import TenantAccountMenu from "@/components/tenant/TenantAccountMenu";`.
  - Add `let tenantId: string | null = null;` and `let showAccount = false;` with the other `let`s.
  - Change the tenant select to `.select("id, name, logo_url, org_type")`, widen its type to include `id: string`, and set `if (tenant?.id) tenantId = tenant.id;`.
  - After the GTM read (still inside `if (slug)`): `if (tenantId) showAccount = await tenantUsesTicketProtection(supabase, tenantId);`
  - In the returned JSX, wrap from `<header …>` through `</main>` in `<AccountDialogProvider>…</AccountDialogProvider>` (the footer may stay outside). Leave `TenantTagManager`, `AdClickCapture` and `WalkInNotice` above it, unchanged.
  - In the header's flex row, after the language-school tagline block, add `{showAccount && <TenantAccountMenu />}`.
- [ ] **Step 4: Run it, expect PASS.** Also run `npx tsc --noEmit` (exit 0).
- [ ] **Step 5: Commit** `feat(tenant): header account control on tenants that use protection`

---

### Task 8: The gate opens the pop-up

**Files:**
- Modify: `src/components/enroll/ProtectedGate.tsx`
- Modify: `src/app/(public)/enroll/form/page.tsx:909`, `src/app/(public)/enroll/[slug]/checkout/page.tsx:536`, `src/app/(public)/enroll/[slug]/checkout/new/page.tsx:96`
- Test: `src/__tests__/enrollment/protectedGate.test.tsx` (add)

- [ ] **Step 1: Add failing tests** to `protectedGate.test.tsx`:

```tsx
import { readFileSync } from "node:fs";
import path from "node:path";
import { signInClickHandler } from "@/components/enroll/ProtectedGate";

describe("ProtectedGate sign-in pop-up", () => {
  it("with onSignIn, the link's click is prevented and opens the pop-up", () => {
    let prevented = false;
    let opened = false;
    const handler = signInClickHandler(() => {
      opened = true;
    });
    handler?.({ preventDefault: () => (prevented = true) });
    expect(prevented).toBe(true);
    expect(opened).toBe(true);
  });

  it("without onSignIn there is no handler: the link works as before", () => {
    expect(signInClickHandler(undefined)).toBeUndefined();
  });

  it("the card keeps its /account href either way", () => {
    const next = "/account?next=%2Fenroll%2Fform";
    const html = renderToStaticMarkup(<ProtectedGate state="signedOut" next={next} onSignIn={() => {}} />);
    expect(html).toContain(`href="${next.replace(/&/g, "&amp;")}"`);
  });

  it.each([
    "src/app/(public)/enroll/form/page.tsx",
    "src/app/(public)/enroll/[slug]/checkout/page.tsx",
    "src/app/(public)/enroll/[slug]/checkout/new/page.tsx",
  ])("%s passes the pop-up opener to the gate", (file) => {
    const src = readFileSync(path.join(process.cwd(), file), "utf8");
    expect(src).toContain("useAccountDialog()");
    expect(src).toMatch(/<ProtectedGate[^>]*onSignIn=\{accountDialog\?\.open\}/);
  });
});
```

- [ ] **Step 2: Run, expect FAIL.** `npx vitest run src/__tests__/enrollment/protectedGate.test.tsx`
- [ ] **Step 3: Edit `ProtectedGate.tsx`.**
  - Add and export:

```tsx
/** The sign-in link's click: opens the pop-up when one is available, else the link navigates. */
export function signInClickHandler(onSignIn?: () => void) {
  return onSignIn
    ? (e: { preventDefault(): void }) => {
        e.preventDefault();
        onSignIn();
      }
    : undefined;
}
```

  - Add `onSignIn?: () => void;` to the props type (with a doc comment: "Opens the header's log-in pop-up; the link stays as the fallback") and destructure it.
  - On the signed-out card's `<a href={next} …>`, add `onClick={signInClickHandler(onSignIn)}`. Update the header comment's `signedOut` line to mention the pop-up.
- [ ] **Step 4: Edit the three pages.** In each page component's body, next to its other hooks (unconditionally, before any early return), add `const accountDialog = useAccountDialog();` and import it from `@/components/tenant/AccountDialog`. Change the gate to `<ProtectedGate state={gate} next={currentSignInHref()} onSignIn={accountDialog?.open} />`. If the `<ProtectedGate` sits in a component other than the page's main one, put the hook in that component.
- [ ] **Step 5: Run, expect PASS.** Then `npx vitest run src/__tests__/enrollment src/__tests__/account src/__tests__/tenant`.
- [ ] **Step 6: Commit** `feat(enroll): the sign-in card opens the log-in pop-up`

---

### Task 9: Verify, PR, hand-over

- [ ] **Step 1: Whole-repo checks — every exit code must be 0:**
  - `npx tsc --noEmit`
  - `npx eslint --no-eslintrc -c .eslintrc.json src`
  - `npm test`
  - `npm run build` (dev env loaded as in "Before you start"; never against a running dev server)
- [ ] **Step 2: Local browser check** (dev server on port 3005 against the dev DB, a private window, `brave.localhost:3005`):
  - `/enroll/plan-2026` header shows **Log in**;
  - Log in → pop-up → email code → page reloads in place, header shows **My tickets**;
  - **My tickets** opens the list; **Log out** → **Log in** again;
  - a staff (admin) window shows no control;
  - `tmf.localhost:3005` header is unchanged.

  Record what was and wasn't checked; Google needs `http://*.localhost:3005/**` in the dev Redirect URLs.
- [ ] **Step 3: Show `git status` and `git diff`, then open a PR into `dev`** titled `feat: header Log in / My tickets with a log-in pop-up (tenants with ticket protection)`. Body: what changed, the checks table with exit codes, what was verified locally and what wasn't, and the three-part status (Claude Code / Codex / Human). Human steps:
  1. **Required:** merge into `dev`.
  2. **Required:** promote to `staging`.
  3. **Required:** staging check on Brave (spec §Testing), including Google from the pop-up.
  4. **Required:** native review of the new Myanmar strings.
  5. **Production:** nothing while the release freeze holds.
- [ ] **Step 4:** Comment `@codex review`, post its result on the PR signed "_Reviewed by Codex · Addressed by Claude Code_", fix real findings. Never merge.
