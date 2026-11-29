# Buyer Account UI Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** English-only buyer screens, no smartphone notice, a cleaner header and log-in pop-up, My tickets after a header log-in, and a My tickets list grouped by event and order with status chips.

**Architecture:** Pure helpers carry the logic so vitest (node, no DOM) can test it: ticket grouping and chips, the page-mode `next`, and the dialog destination. Views change copy and markup only. The tickets API gains two read-only fields from the existing select.

**Tech Stack:** Next.js 14 App Router, React 18, TypeScript, Tailwind, Supabase JS, vitest (node env, `react-dom/server`).

**Spec:** `docs/superpowers/specs/2026-11-29-buyer-ui-redesign-design.md` (owner approved 2026-11-29). Read it before you start; this plan follows its section numbers.

---

## Before you start

- Branch `feat/buyer-ui-redesign` (cut from `origin/dev`) in worktree `.claude/worktrees/buyer-ui-redesign`. Check `git config user.email` is the personal address. Run `npm ci` if `node_modules` is missing.
- **Tests:** vitest runs in node. Test views with `renderToStaticMarkup`, and behaviour through pure helpers.
- **Myanmar check:** `/[က-႟]/`, the Myanmar Unicode block.
- **Lint:** `npx eslint --no-eslintrc -c .eslintrc.json src`. Plain `npm run lint` fails in a nested worktree.
- **Build:** loads the dev env without printing it: `( set -a; . ../../../.env.local >/dev/null 2>&1; set +a; npm run build )`. Never build while a dev server runs from this worktree.
- **Copy rules (spec §1):** sentence case; verb-first buttons; no "please"; short errors that say what to do. When a `{ en, mm }` object becomes English-only, keep the `en` text unless this plan gives new text.
- **Commits:** end every commit message with a blank line and `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never stage `public/mockServiceWorker.js` or `.env*`.

## File map

| File | Change |
|---|---|
| `src/app/api/me/tickets/route.ts` | add `orderRef`, `eventImageUrl` (§6) |
| `src/app/(public)/account/tickets/ticketGroups.ts` | **new**, pure: group by event, then order; seat line; status chip (§6) |
| `src/app/(public)/account/tickets/TicketList.tsx` | 3A layout, English, Log out button, sign-in opens the pop-up (§6, §5) |
| `src/app/(public)/account/accountFlow.ts` | `bootPlan` page default `next` = `/account/tickets` (§5) |
| `src/app/(public)/account/AccountSignIn.tsx` | English; email step restyled; page `goNext` does a full load (§1, §4, §5) |
| `src/components/tenant/AccountDialog.tsx` | `open({ after })`, the destination (§5) |
| `src/components/tenant/accountDialogPolicy.ts` | pure `dialogDestination(after, currentPage)` (§5) |
| `src/components/tenant/TenantAccountMenu.tsx` | restyle, English, open with `after: "tickets"` (§3) |
| `src/app/(public)/account/tickets/[id]/LiveTicket.tsx`, `SeatSharing.tsx`, `src/app/(public)/t/claim/ClaimSeat.tsx`, `src/components/enroll/ProtectedGate.tsx` | English only (§1) |
| 6 enroll pages + `src/components/enroll/ProtectedNotice.tsx` | remove the notice (§2) |
| tests under `src/__tests__/{api/me,account,tenant,enrollment}` | new and updated |

---

### Task 1: Tickets API, order number and event image

**Files:** modify `src/app/api/me/tickets/route.ts`; test `src/__tests__/api/me/tickets.test.ts`.

- [ ] **Step 1: Read the existing test** to see how it fakes the admin client's ticket rows. Add a test:
  - one leader row whose fake `enrollments` has `enrollment_ref: "LM-1129-68HJ52"` and whose `intakes` has `hero_image_url: "https://x/img.jpg"`;
  - another row with `hero_image_url: null`.

  Assert each ticket's `orderRef` and `eventImageUrl` (`"LM-1129-68HJ52"` / `"https://x/img.jpg"`, and `null` for the image). If the test asserts the exact `select` string, update it to the new string.
- [ ] **Step 2: Run it.** `npx vitest run src/__tests__/api/me/tickets.test.ts` should FAIL.
- [ ] **Step 3: Implement.**
  - In `SELECT`, change `enrollments!inner(buyer_id, status)` to `enrollments!inner(buyer_id, status, enrollment_ref)`, and `intakes!inner(name, ticket_protection)` to `intakes!inner(name, ticket_protection, hero_image_url)`.
  - Extend `Row` to match.
  - In `AccountTicket` add:

    ```ts
      /** The order's reference (enrollments.enrollment_ref); "" if somehow missing. */
      orderRef: string;
      /** The event's image (intakes.hero_image_url), or null. */
      eventImageUrl: string | null;
    ```

  - In the mapping add `orderRef: r.enrollments?.enrollment_ref ?? ""` and `eventImageUrl: r.intakes?.hero_image_url ?? null`.
  - In the sort, add `a.orderRef.localeCompare(b.orderRef) ||` right after the `eventId` comparison, so a sorted list keeps each order's rows together.
- [ ] **Step 4: Update the existing fixtures.** These three break once the fields exist:
  - `src/__tests__/api/me/tickets.test.ts`: the exact-shape `toEqual` near line 145 gets `orderRef: "", eventImageUrl: null`, because the `row()` fixture near lines 71-72 has no `enrollment_ref` or `hero_image_url`. Leave that fixture as it is.
  - `src/__tests__/account/accountTickets.test.tsx`: the typed `AccountTicket` fixture near line 29 gets `orderRef: "LM-1", eventImageUrl: null`.
  - `src/__tests__/account/SeatSharing.test.tsx`: the typed fixture near line 25 gets the same two fields.
- [ ] **Step 5: Run it and expect PASS.** Run `npx vitest run src/__tests__/api/me src/__tests__/account`, then `npx tsc --noEmit` (exit 0).
- [ ] **Step 6: Commit** `feat(tickets): order number and event image on account tickets`.

---

### Task 2: Ticket grouping and status chips (pure)

**Files:** create `src/app/(public)/account/tickets/ticketGroups.ts`; test `src/__tests__/account/ticketGroups.test.ts`.

- [ ] **Step 1: Write the failing test.**

```ts
import { describe, expect, it } from "vitest";
import { groupTickets, ticketChip } from "@/app/(public)/account/tickets/ticketGroups";
import type { AccountTicket } from "@/app/api/me/tickets/route";

const t = (over: Partial<AccountTicket>): AccountTicket => ({
  id: "t", status: "valid", eventId: "e1", eventName: "Plan 3 QR Test", tier: "GA", seatNo: 1,
  attendeeName: null, eventDate: "2026-12-20", endDate: null, bound: false, role: "leader",
  sharedWith: null, leaderEmail: null, linkOpen: false, canShare: true, canGiveBack: false,
  shareClosesAt: null, orderRef: "LM-1", eventImageUrl: null, ...over,
});

describe("groupTickets", () => {
  it("groups by event, then order, keeping API order", () => {
    const g = groupTickets([
      t({ id: "a", orderRef: "LM-1" }),
      t({ id: "b", orderRef: "LM-2" }),
      t({ id: "c", eventId: "e2", eventName: "Other", orderRef: "LM-3" }),
    ]);
    expect(g.map((e) => e.eventId)).toEqual(["e1", "e2"]);
    expect(g[0].orders.map((o) => o.orderRef)).toEqual(["LM-1", "LM-2"]);
    expect(g[0].dates).toBe("20 Dec 2026");
  });

  it("counts every row on the order line, and seats per order AND tier for a leader", () => {
    const [ev] = groupTickets([
      t({ id: "v1", tier: "VIP", seatNo: 1 }), t({ id: "v2", tier: "VIP", seatNo: 2 }),
      t({ id: "g1", tier: "GA", seatNo: 1 }), t({ id: "g2", tier: "GA", seatNo: 2 }), t({ id: "g3", tier: "GA", seatNo: 3 }),
    ]);
    expect(ev.orders[0].count).toBe(5);
    expect(ev.orders[0].rows.map((r) => r.seatLine)).toEqual([
      "Ticket 1 of 2", "Ticket 2 of 2", "Ticket 1 of 3", "Ticket 2 of 3", "Ticket 3 of 3",
    ]);
  });

  it("a holder row has no total, even in an order that also has leader rows", () => {
    const [ev] = groupTickets([
      t({ id: "l1", seatNo: 1 }),
      t({ id: "h2", seatNo: 2, role: "holder", leaderEmail: "y***@gmail.com" }),
    ]);
    expect(ev.orders[0].count).toBe(2);
    expect(ev.orders[0].rows.map((r) => r.seatLine)).toEqual(["Ticket 1 of 1", "Ticket 2"]);
  });

  it("an empty order ref still groups, labelled 'Order'", () => {
    const [ev] = groupTickets([t({ orderRef: "" })]);
    expect(ev.orders[0].label).toBe("Order");
  });
});

describe("ticketChip (first match wins)", () => {
  it.each([
    [{ status: "void" as const, sharedWith: "x" }, { text: "Cancelled", tone: "neutral", canView: false }],
    [{ sharedWith: "y***@gmail.com" }, { text: "With y***@gmail.com", tone: "neutral", canView: false }],
    [{ role: "holder" as const, leaderEmail: "z***@gmail.com" }, { text: "From z***@gmail.com", tone: "accent", canView: true }],
    [{ linkOpen: true }, { text: "Share link sent", tone: "warning", canView: true }],
    [{}, { text: "Ready", tone: "success", canView: true }],
  ])("%o", (over, chip) => {
    expect(ticketChip(t(over))).toEqual(chip);
  });
});
```

- [ ] **Step 2: Run it and expect FAIL.**
- [ ] **Step 3: Implement.**

```ts
import type { AccountTicket } from "@/app/api/me/tickets/route";

// ─── My tickets, layout 3A (spec 2026-11-29 buyer UI §6) ────────────────────
// Event → order → ticket rows. Seat numbers restart per tier (class) inside an
// order (seat_no is unique per enrollment + class), so a leader's "of N"
// counts the same order AND tier. A holder sees only their own seat: no total.

export type ChipTone = "success" | "warning" | "accent" | "neutral";
export interface TicketChip { text: string; tone: ChipTone; canView: boolean }

export function ticketChip(t: AccountTicket): TicketChip {
  if (t.status === "void") return { text: "Cancelled", tone: "neutral", canView: false };
  if (t.sharedWith) return { text: `With ${t.sharedWith}`, tone: "neutral", canView: false };
  if (t.role === "holder") return { text: `From ${t.leaderEmail ?? "***"}`, tone: "accent", canView: true };
  if (t.linkOpen) return { text: "Share link sent", tone: "warning", canView: true };
  return { text: "Ready", tone: "success", canView: true };
}

export interface TicketRowModel { ticket: AccountTicket; seatLine: string; chip: TicketChip }
export interface OrderGroup { orderRef: string; label: string; count: number; rows: TicketRowModel[] }
export interface EventGroup {
  eventId: string; eventName: string; dates: string | null; imageUrl: string | null; orders: OrderGroup[];
}

export function groupTickets(tickets: AccountTicket[]): EventGroup[] {
  const events = new Map<string, EventGroup>();
  const orderRows = new Map<string, AccountTicket[]>();
  for (const t of tickets) {
    let ev = events.get(t.eventId);
    if (!ev) {
      ev = {
        eventId: t.eventId, eventName: t.eventName, dates: eventDateLabel(t.eventDate, t.endDate),
        imageUrl: t.eventImageUrl, orders: [],
      };
      events.set(t.eventId, ev);
    }
    const key = `${t.eventId}\u0000${t.orderRef}`;
    let rows = orderRows.get(key);
    if (!rows) {
      rows = [];
      orderRows.set(key, rows);
      ev.orders.push({ orderRef: t.orderRef, label: t.orderRef ? `Order ${t.orderRef}` : "Order", count: 0, rows: [] });
    }
    rows.push(t);
  }
  for (const ev of events.values()) {
    for (const o of ev.orders) {
      const rows = orderRows.get(`${ev.eventId}\u0000${o.orderRef}`) ?? [];
      o.count = rows.length;
      o.rows = rows.map((t) => {
        const total = rows.filter((r) => r.role === "leader" && r.tier === t.tier).length;
        const seatLine = t.role === "holder" ? `Ticket ${t.seatNo}` : `Ticket ${t.seatNo} of ${total}`;
        return { ticket: t, seatLine, chip: ticketChip(t) };
      });
    }
  }
  return [...events.values()];
}
```

**No circular import:** move `MONTHS`, `formatDay` and `eventDateLabel` verbatim from `TicketList.tsx` into `ticketGroups.ts` (exported). In `TicketList.tsx`, replace them with `export { eventDateLabel } from "./ticketGroups";` so `LiveTicket.tsx` and `ClaimSeat.tsx` keep importing it from `TicketList`. `ticketGroups.ts` must import nothing from `TicketList` or any React or client module.

- [ ] **Step 4: Run it and expect PASS.** Also run `npx vitest run src/__tests__/account` and `npx tsc --noEmit`.
- [ ] **Step 5: Commit** `feat(tickets): group account tickets by event and order, with status chips`.

---

### Task 3: Where the pop-up and `/account` land (pure + wiring)

**Files:**
- modify `src/app/(public)/account/accountFlow.ts` (`bootPlan`);
- modify `src/components/tenant/accountDialogPolicy.ts`;
- modify `src/components/tenant/AccountDialog.tsx`;
- modify `src/app/(public)/account/AccountSignIn.tsx` (the `goNext` case only);
- tests: `src/__tests__/account/accountFlowDialog.test.ts`, `src/__tests__/tenant/accountDialogPolicy.test.ts`, `src/__tests__/tenant/accountDialog.test.tsx`.

- [ ] **Step 1: Failing tests.**
  - In `accountFlowDialog.test.ts`, replace the page-mode expectation `bootPlan("page", "")` → `next: "/account"` with:

    ```ts
    expect(bootPlan("page", "")).toEqual({ next: "/account/tickets", notice: null, stripNotice: false });
    expect(bootPlan("page", "?next=%2F%2Fevil").next).toBe("/account/tickets");   // unsafe → My tickets
    expect(bootPlan("page", "?next=%2Fenroll%2Fx").next).toBe("/enroll/x");       // explicit safe next kept
    expect(bootPlan("page", "?next=%2Faccount").next).toBe("/account");          // explicit /account kept
    ```

    Add a source assertion that the `goNext` case in page mode calls `window.location.assign(effect.to)` and no longer calls `router.replace(effect.to)`:

    ```ts
    expect(src).toContain("window.location.assign(effect.to)");
    expect(src).not.toContain("router.replace(effect.to)");
    ```

  - In `accountDialogPolicy.test.ts` add:

    ```ts
    import { dialogDestination } from "@/components/tenant/accountDialogPolicy";
    it("tickets: Google returns to My tickets and signed-in goes there", () => {
      expect(dialogDestination("tickets", "/enroll/x?a=1")).toEqual({ next: "/account/tickets", onSignedIn: "assign" });
    });
    it("stay (default): Google returns here and signed-in reloads", () => {
      expect(dialogDestination("stay", "/enroll/x?a=1")).toEqual({ next: "/enroll/x?a=1", onSignedIn: "reload" });
    });
    ```

  - In `accountDialog.test.tsx`, extend the provider test: `typeof seen.value.open` is still `"function"`, and a source check finds `open: (options` and `dialogDestination(` in `AccountDialog.tsx`.
- [ ] **Step 2: Run them and expect FAIL.**
- [ ] **Step 3: Implement.**
  - `accountFlow.ts` `bootPlan` page branch:

    ```ts
      const raw = new URLSearchParams(search).get("next");
      const safe = nextFromSearch(search);
      // No ?next=, or an unsafe one: land on My tickets (spec 2026-11-29 buyer UI §5).
      // An explicit safe ?next= (including /account itself) is kept.
      const next = raw && (safe !== DEFAULT_NEXT || raw === DEFAULT_NEXT) ? safe : "/account/tickets";
      const notice = noticeFromSearch(search);
      return { next, notice, stripNotice: notice !== null };
    ```

    `DEFAULT_NEXT` is already imported there. Check `safeNext("/account")` returns `"/account"`.
  - `accountDialogPolicy.ts`:

    ```ts
    export type DialogAfter = "tickets" | "stay";
    export function dialogDestination(after: DialogAfter, currentPage: string): { next: string; onSignedIn: "assign" | "reload" } {
      return after === "tickets"
        ? { next: "/account/tickets", onSignedIn: "assign" }
        : { next: currentPage, onSignedIn: "reload" };
    }
    ```

  - `AccountDialog.tsx`:
    - `type AccountDialogApi = { open: (options?: { after?: DialogAfter }) => void }`.
    - The provider keeps `const [after, setAfter] = useState<DialogAfter | null>(null)`. Its `open` is `open: (options) => setAfter(options?.after ?? "stay")`, it renders `{after && <AccountDialog after={after} onClose={() => setAfter(null)} />}`, and `isOpen` is replaced by `after !== null`.
    - **Keep the string `{isOpen && <AccountDialog`** satisfied or update that source test: change the test to look for `<AccountDialog` rendered conditionally (`/\{after && <AccountDialog/`).
    - In `AccountDialog`, compute once:

      ```ts
      const [dest] = useState(() => dialogDestination(after, `${window.location.pathname}${window.location.search}`))
      ```

      Pass `next={dest.next}` and `onSignedIn={() => (dest.onSignedIn === "assign" ? window.location.assign("/account/tickets") : window.location.reload())}`.
  - `AccountSignIn.tsx` `goNext` case:

    ```tsx
          case "goNext": {
            if (mode === "dialog") return;
            // A full load, so the header (which checks the session once, on mount)
            // re-checks after sign-in. effect.to passed safeNext(): same-origin.
            window.location.assign(effect.to);
            return;
          }
    ```

    Remove `useRouter` and `router` if nothing else uses them, because an unused import fails lint.
- [ ] **Step 4: Run them and expect PASS.** Run `npx vitest run src/__tests__/account src/__tests__/tenant`, then `npx tsc --noEmit`.
- [ ] **Step 5: Commit** `feat(account): log-in destinations — header to My tickets, /account to My tickets, full-load goNext`.

---

### Task 4: Header control restyle (§3)

**Files:** modify `src/components/tenant/TenantAccountMenu.tsx`; test `src/__tests__/tenant/tenantAccountMenu.test.tsx`.

- [ ] **Step 1: Update the tests.**
  - Signed out renders `Log in`, contains `rounded-full`, and has no Myanmar character.
  - Signed in renders `My tickets`, `href="/account/tickets"`, and the initial `A` for `a@b.co`, with no Myanmar character.
  - When the menu is open it shows the email and `Log out`.
  - The existing `hideLogIn` and staff tests stay.
  - Add a source check that `logIn` calls `dialog.open({ after: "tickets" })`.
- [ ] **Step 2: Run and expect FAIL.**
- [ ] **Step 3: Implement.**
  - **COPY** becomes plain strings: `"Log in"`, `"My tickets"`, `"Log out"`.
  - **Signed out:** a pill button.

    ```
    inline-flex items-center gap-2 rounded-full border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-900 hover:bg-gray-50
    ```

    Put a 16 px inline-SVG user icon (`aria-hidden="true"`) before "Log in".
  - **Signed in:**
    - a link `href="/account/tickets"`:

      ```
      inline-flex items-center gap-2 rounded-full px-3 py-2 text-sm font-medium text-gray-900 hover:bg-gray-100
      ```

      with a 16 px inline-SVG ticket icon;
    - then the menu toggle, a round button `h-8 w-8 rounded-full bg-[#1a6b3c]/10 text-sm font-semibold text-[#1a6b3c]`, showing `state.email.charAt(0).toUpperCase()`, keeping `aria-haspopup`, `aria-expanded` and `aria-label="Account"`.
    - The menu itself is unchanged apart from the copy.
  - **`logIn`:** `dialog ? dialog.open({ after: "tickets" }) : window.location.assign("/account?next=%2Faccount%2Ftickets")`. The header always aims at My tickets (spec §5). Remove the now-unused `accountSignInHref` import if nothing else uses it.
  - **Remove** the "NEEDS NATIVE REVIEW" comment.
- [ ] **Step 4: Run and expect PASS.**
- [ ] **Step 5: Commit** `feat(tenant): header Log in pill and My tickets with account initial`.

---

### Task 5: `/account` and the pop-up, English only and the new email step (§1, §4)

**Files:** modify `src/app/(public)/account/AccountSignIn.tsx`; test `src/__tests__/account/AccountSignIn.test.tsx`.

- [ ] **Step 1: Update the tests.**
  - **Every** `render(state)` in this file must produce no Myanmar character. Replace each `expect(html).toMatch(MYANMAR)` with `.not.toMatch(MYANMAR)`. **Delete** the assertions on literal Myanmar strings (around lines 49, 70, 78, 86, 97, 99, 114 and 122). Also change any source test that requires "native review" to require its absence.
  - The `Log in` heading appears **only** on the email step. The code step, the staff screen and the signed-in screen don't contain `Log in` as a heading.
  - The email step renders:
    - the heading `Log in`;
    - `See and manage your tickets.`;
    - `Continue with Google` **before** `Email me a code` (check with `indexOf`);
    - the placeholder `name@example.com`;
    - the word `or` between them.
  - Update assertions on old English strings ("My account", "Sign in with your email", "Send code") to the new copy.
- [ ] **Step 2: Run and expect FAIL.**
- [ ] **Step 3: Implement.**
  - **`COPY`:** every `{ en, mm }` becomes a plain string. `Text` and `Inline` uses become the string; `BusyLabel` takes a string.
  - **Delete** the `font-myanmar` spans.
  - **New copy:**
    - **the email step's** card heading becomes "Log in" with the subtitle "See and manage your tickets." (replacing "Sign in with your email" and its help line);
    - `AccountView`'s page-level heading, which renders above every step, becomes "Your account" with no subtitle, so the code, staff and signed-in steps aren't titled "Log in". In the pop-up, the email step's own "Log in" is the visible title;
    - field label "Email";
    - placeholder `name@example.com`;
    - button "Email me a code" (busy "Sending…");
    - the divider word "or".
  - **`GoogleSignIn`:** render it first. A full-width button:

    ```
    flex w-full items-center justify-center gap-3 rounded-lg border border-gray-300 bg-white px-4 py-3 text-sm font-medium text-gray-900 hover:bg-gray-50
    ```

    with the four-colour Google "G" as an 18 px inline SVG on the left and one line of text, "Continue with Google". Keep its existing busy, in-app-browser and copy-link behaviour, in English.
  - **Divider:** after the Google button, `<div className="my-4 flex items-center gap-3 text-xs text-gray-400"><span className="h-px flex-1 bg-gray-200" />or<span className="h-px flex-1 bg-gray-200" /></div>`.
  - Remove the "Myanmar text … needs native review" header comments.
- [ ] **Step 4: Run and expect PASS.** Run `npx vitest run src/__tests__/account`.
- [ ] **Step 5: Commit** `feat(account): English-only sign-in with the new Log in step`.

---

### Task 6: My tickets, layout 3A (§6)

**Files:** modify `src/app/(public)/account/tickets/TicketList.tsx`; test `src/__tests__/account/accountTickets.test.tsx`.

- [ ] **Step 1: Update the tests.**
  - With two orders of one event, the list renders:
    - the heading `Your tickets`;
    - the event name once;
    - `Order LM-1 · 1 ticket` and `Order LM-2 · 2 tickets`;
    - `Ticket 1 of 2`;
    - the chips `Ready` and `Share link sent`;
    - `View ticket` links to `/account/tickets/<id>`.
  - A `sharedWith` row has no `View ticket` link.
  - When the event has an image, an `<img` with its URL appears.
  - A `Log out` button is present in the `list` state, including an empty list, and absent in the signed-out, loading and error states. There is no `href="/account"` link in any state.
  - No Myanmar characters appear.
  - The signed-out state renders a `Log in` button.
  - The existing `renderList` helper (around line 52, `state` and `onRetry` only) still compiles. The new props are optional.
  - Update or remove assertions on the old `groupByEvent` and the old copy.
- [ ] **Step 2: Run and expect FAIL.**
- [ ] **Step 3: Implement.**
  - **Shared helpers:**
    - `COPY` becomes plain strings;
    - **delete** `Bilingual`, `Text` and `Inline`, and switch their importers (Task 7 handles those files; for this task, keep them exported until Task 7 if removing them would break compilation, and remove them in Task 7);
    - delete `groupByEvent` and `EventGroup` (replaced by `groupTickets`);
    - keep `Card`, `primaryButton`, `linkClass`, `signInHref`, `eventDateLabel` and `readTicketList`.
  - **List.** Under the heading, render each event as `Card`-like markup with `overflow-hidden p-0`:
    - **head:** `flex gap-3 border-b p-4`. A 56 px rounded thumbnail: `<img src={imageUrl} alt="" className="h-14 w-14 rounded-lg object-cover" />`, preceded by `{/* eslint-disable-next-line @next/next/no-img-element */}` as in `LiveTicket.tsx`. When there's no image, a `bg-gray-100` block. Then the name (`font-semibold`) and dates (`text-sm text-gray-500`).
    - **each order:** a muted `px-4 pt-3 text-xs text-gray-500` line, `{label} · {count} ticket` (plural "tickets" when count ≠ 1).
    - **each row:** an `li` with `flex items-center justify-between gap-3 border-t px-4 py-3`.
      - left: the tier (`font-medium`), the seat line (`text-xs text-gray-500`), and the attendee name if any;
      - right: the chip `rounded-full px-2.5 py-0.5 text-xs font-medium` with tone classes `success: bg-green-50 text-green-800`, `warning: bg-amber-50 text-amber-800`, `accent: bg-blue-50 text-blue-800`, `neutral: bg-gray-100 text-gray-700`;
      - then, when `chip.canView`, `<a href={`/account/tickets/${encodeURIComponent(id)}`} className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm font-medium hover:bg-gray-50">View ticket</a>`.
  - **Footer:** remove the "My account" link. In the **`list` state only** (an empty list included), render a **Log out** text button below the list, styled with `linkClass`. It runs `await signOutLocal(createClient(), document)` and then `window.location.assign("/account")`. Give `TicketListView` **optional** `onLogOut?: () => void` and `onLogIn?: () => void` props, which the default export wires.
  - **Signed-out state:**
    - a **Log in** button;
    - in the default export, `const dialog = useAccountDialog()`. The button calls `dialog?.open({ after: "tickets" })` when a provider exists, else navigates to `signInHref("/account/tickets")`.
    - `TicketListView` takes `onLogIn`; keep the `href` on an `<a>` as the no-JS fallback, with an `onClick` that prevents default when a handler is given (like `signInClickHandler`).
- [ ] **Step 4: Run and expect PASS.** Run `npx vitest run src/__tests__/account`, then `npx tsc --noEmit`.
- [ ] **Step 5: Commit** `feat(tickets): My tickets grouped by event and order, English only, Log out`.

---

### Task 7: English only on the ticket, sharing, claim and gate screens (§1)

**Files:**
- `src/app/(public)/account/tickets/[id]/LiveTicket.tsx`
- `src/app/(public)/account/tickets/[id]/SeatSharing.tsx`
- `src/app/(public)/t/claim/ClaimSeat.tsx`
- `src/components/enroll/ProtectedGate.tsx`
- `src/components/enroll/OpenMyTickets.tsx`: the "Open My Tickets" box on the order success and payment pages. It's part of the buyer account entry, so it goes English only too.
- the last uses of `Text`, `Inline` and `Bilingual` from `TicketList.tsx`
- tests:
  - `src/__tests__/account/SeatSharing.test.tsx`
  - `src/__tests__/account/ClaimSeat.test.tsx`
  - `src/__tests__/account/accountTickets.test.tsx`: the `LiveTicket` tests around lines 172-283, with Myanmar checks near 202, 230 and 279. Task 6 also edits this file.
  - `src/__tests__/enrollment/protectedGate.test.tsx`
  - `src/__tests__/enrollment/openMyTickets.test.tsx`
  - `claimFlow.test.ts`

- [ ] **Step 1: Update the tests.** Each view's renders must not match Myanmar. Replace `.toMatch(MYANMAR)` with `.not.toMatch(MYANMAR)`, and update assertions on removed Myanmar strings. Add a source check that none of these four files contains a Myanmar character or `font-myanmar`.
- [ ] **Step 2: Run and expect FAIL.**
- [ ] **Step 3: Implement.**
  - Convert each `{ en, mm }` to its English string, and delete the `font-myanmar` elements.
  - **`SeatSharing`:** the share message sent through the share sheet, Telegram, Viber and Messenger becomes English only (keep the link whole, as now).
  - **`ProtectedGate`:** the signed-out card, the staff message, the unavailable message and the `AccountEmailField` note (drop `ACCOUNT_EMAIL_NOTE_MM` and every use of it).
  - Then remove `Bilingual`, `Text` and `Inline` from `TicketList.tsx` if not already removed. Remove "NEEDS NATIVE REVIEW" comments in these files.
- [ ] **Step 4: Run and expect PASS.** Run `npx vitest run src/__tests__/account src/__tests__/enrollment src/__tests__/api/me`, then `npx tsc --noEmit`.
- [ ] **Step 5: Commit** `feat(account): English-only ticket, sharing, claim and sign-in gate screens`.

---

### Task 8: Remove the smartphone notice (§2)

**Files:**
- `src/app/(public)/enroll/[slug]/page.tsx:19,458`
- `src/app/(public)/enroll/[slug]/tickets/page.tsx:9,196`
- `src/app/(public)/enroll/form/page.tsx:19,911,916`
- `src/app/(public)/enroll/[slug]/checkout/page.tsx:13,537,566`
- `src/app/(public)/enroll/[slug]/checkout/new/page.tsx:12,97`
- delete `src/components/enroll/ProtectedNotice.tsx`
- test `src/__tests__/enrollment/protectedGate.test.tsx`

- [ ] **Step 1: Test.** In `protectedGate.test.tsx`:
  - delete the `ProtectedNotice` import and its `describe` block;
  - add a test that walks `src` (`node:fs` `readdirSync` recursive over `.ts` and `.tsx`, excluding `src/__tests__`) and asserts no file contains `ProtectedNotice`.
- [ ] **Step 2: Run and expect FAIL** (the pages still import it).
- [ ] **Step 3: Implement.** Remove each import and each `<ProtectedNotice …/>`. Where a variable held it (`form/page.tsx:916`, `const protectedNotice = …`), remove the variable and its uses. In `[slug]/page.tsx:458`, remove the expression and whatever renders it. Delete `ProtectedNotice.tsx`. Keep the surrounding layout intact.
- [ ] **Step 4: Run and expect PASS.** Run `npx vitest run src/__tests__/enrollment`, then `npx tsc --noEmit`.
- [ ] **Step 5: Commit** `feat(enroll): remove the smartphone notice`.

---

### Task 9: Verify, PR, hand-over

- [ ] **Step 1: Whole-repo checks; every exit code must be 0.**
  - `npx tsc --noEmit`
  - `npx eslint --no-eslintrc -c .eslintrc.json src`
  - `npm test`
  - `npm run build` (env loaded as in "Before you start")
- [ ] **Step 2: Local browser check** on the dev server against the dev DB, in a signed-out window on `brave.localhost`.
  - **Check:**
    - the Log in pill;
    - the pop-up layout: Google first, then the divider, then email;
    - no smartphone notice on the event, tier, form and checkout pages;
    - `tmf` is unchanged.
  - **Signed-in checks** need the owner's code sign-in; leave them for staging.
- [ ] **Step 3: Open a PR into `dev`.** Show `git status` and `git diff` first.
  - **Body:** the checks table with exit codes, what was and wasn't verified, and the three-part status.
  - **Human steps:**
    1. merge;
    2. promote to `staging`;
    3. the staging check from spec §Testing;
    4. production: nothing while the freeze holds.
- [ ] **Step 4: Codex.** Comment `@codex review`, post the result signed "_Reviewed by Codex · Addressed by Claude Code_", and fix real findings. Never merge.
