# My tickets grid Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `/account/tickets` shows each ticket as an image card in a grid, with Share / Manage link opening the existing seat-sharing panel in a pop-up, and the share panel's app buttons become brand icons.

**Architecture:** The API adds one field (`imageUrl`, tier image → event image → tenant logo). `ticketGroups.ts` turns tickets into event sections (with a `past` flag); `TicketList.tsx` renders sections as a card grid and owns the pop-up state; a new `ShareSeatDialog.tsx` wraps the existing `SeatSharing` component, which gains four optional props (auto share, busy reporting, button label, request timeout). No sharing rule, request or migration changes.

**Tech Stack:** Next.js 14 App Router, React 18, TypeScript, Tailwind, Supabase (service-role client in the route), vitest in the node env (no DOM: views via `react-dom/server` `renderToStaticMarkup`, behaviour via pure helpers).

**Spec:** `docs/superpowers/specs/2026-12-01-ticket-grid-design.md` (read it first; section numbers below refer to it).

---

## Working rules (every task)

- Worktree: `C:\YHA\006_Claude_Workspace\EduEnroll\.claude\worktrees\ticket-grid`, branch `feat/ticket-grid`. Run every command from there. Never `cd` to the main checkout.
- Git identity must be `yehtutaung.yha@gmail.com` (`git config user.email`). Show `git status` and `git diff --stat` before each commit. Commit messages end with a blank line and `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never push.
- Single test file: `npx vitest run <path>`. Types: `npx tsc --noEmit`. Lint (nested worktree needs the explicit config): `npx eslint --no-eslintrc -c .eslintrc.json src`. Judge by exit code.
- No `console.*` in client files. Never put the share URL in storage, logs, the page URL or analytics.
- English UI text only (tests assert no Myanmar characters).

## File map

| File | Change |
|---|---|
| `src/app/api/me/tickets/route.ts` | `imageUrl` field; `classes.image_url` in the select; optional tenant logo read |
| `src/__tests__/api/me/tickets.test.ts` | mock `tenants` + `maybeSingle`; image tests; `imageUrl` in the shape test |
| `src/app/(public)/account/tickets/ticketGroups.ts` | `groupTickets(tickets, now)` → event sections with `past`; `ticketCountLabel` |
| `src/__tests__/account/ticketGroups.test.ts` | rewrite the `groupTickets` block |
| `src/app/(public)/account/tickets/[id]/SeatSharing.tsx` | `shouldAutoShare`, `autoShare`, `onBusyChange`, `shareLabel`, `requestTimeoutMs`; icon row |
| `src/app/(public)/account/tickets/[id]/brandIcons.tsx` | **new**: Messenger, Viber, Telegram (Simple Icons, CC0), More, Copy, Ticket icons |
| `src/__tests__/account/SeatSharing.test.tsx` | new prop tests; "Share…" tests rewritten for "More" |
| `src/app/(public)/account/tickets/accountUi.ts` | **new**: `primaryButton`, `linkClass` moved here (breaks a TicketList ↔ SeatSharing import cycle) |
| `src/app/(public)/account/tickets/TicketList.tsx` | grid view, `now`/`onShare` props, `loadTicketList`, `refreshedState`, pop-up wiring, focus after refresh |
| `src/app/(public)/account/tickets/ShareSeatDialog.tsx` | **new**: the share pop-up |
| `src/__tests__/account/accountTickets.test.tsx` | list tests rewritten for the grid; new helper tests |
| `src/__tests__/account/shareSeatDialog.test.tsx` | **new** |
| `AccountTicket` factories in the three account test files | add `imageUrl: null` |

---

### Task 1: API — `imageUrl` per ticket (spec §2)

**Files:**
- Modify: `src/app/api/me/tickets/route.ts`
- Test: `src/__tests__/api/me/tickets.test.ts`

- [ ] **Step 1: Teach the test mock about `tenants` and `maybeSingle`**

In `src/__tests__/api/me/tickets.test.ts`:

```ts
// next to the other results (line ~20)
let tenantResult: Result;
```

Change the method list (line ~29) to include `maybeSingle`:

```ts
  for (const m of ["select", "eq", "in", "is", "order", "maybeSingle"]) {
```

In `result()` add before the `throw`:

```ts
    if (table === "tenants") return tenantResult;
```

In `beforeEach` add:

```ts
  tenantResult = { data: { logo_url: null }, error: null };
```

In the test `"returns the ticket in the documented shape"`, add `imageUrl: null,` after `eventImageUrl: null,` in the expected object.

- [ ] **Step 2: Write the failing tests**

Add inside `describe("GET /api/me/tickets", ...)`:

```ts
  describe("imageUrl (tier image, else event image, else tenant logo)", () => {
    const withImages = (tier: string | null, hero: string | null) =>
      row("t1", {
        classes: { event_date: "2026-12-20", end_time: "2026-12-21", image_url: tier },
        intakes: { name: "Sky Festival", ticket_protection: true, hero_image_url: hero },
      });

    it("selects the tier image with the class", async () => {
      await ok();
      const select = String(calls.tickets.find((c) => c[0] === "select")?.[1]);
      expect(select).toContain("classes(event_date, end_time, image_url)");
    });

    it("the tier image wins, and the logo isn't read", async () => {
      ticketsResult = { data: [withImages("https://x/tier.jpg", "https://x/hero.jpg")], error: null };
      const body = await ok();
      expect(body.tickets[0]).toMatchObject({ imageUrl: "https://x/tier.jpg", eventImageUrl: "https://x/hero.jpg" });
      expect(calls.tenants).toBeUndefined();
    });

    it("no tier image: the event image, and the logo isn't read", async () => {
      ticketsResult = { data: [withImages(null, "https://x/hero.jpg")], error: null };
      expect((await ok()).tickets[0].imageUrl).toBe("https://x/hero.jpg");
      expect(calls.tenants).toBeUndefined();
    });

    it("neither: this tenant's logo, read once", async () => {
      ticketsResult = { data: [withImages(null, null), { ...withImages(null, null), id: "t2", seat_no: 2 }], error: null };
      tenantResult = { data: { logo_url: "https://x/logo.png" }, error: null };
      const body = await ok();
      expect(body.tickets.map((t) => t.imageUrl)).toEqual(["https://x/logo.png", "https://x/logo.png"]);
      expect(queries.filter((q) => q.table === "tenants")).toHaveLength(1);
      expect(calls.tenants).toEqual(
        expect.arrayContaining([["select", "logo_url"], ["eq", "id", TENANT], ["maybeSingle"]]),
      );
    });

    it("nothing at all: null", async () => {
      ticketsResult = { data: [withImages(null, null)], error: null };
      tenantResult = { data: null, error: null };
      expect((await ok()).tickets[0].imageUrl).toBeNull();
    });

    it("a failed logo read is not an error: 200 with no picture", async () => {
      ticketsResult = { data: [withImages(null, null)], error: null };
      tenantResult = { data: null, error: { code: "XX000" } };
      expect((await ok()).tickets[0].imageUrl).toBeNull();
    });

    it("an empty string counts as no image", async () => {
      ticketsResult = { data: [withImages("", "https://x/hero.jpg")], error: null };
      expect((await ok()).tickets[0].imageUrl).toBe("https://x/hero.jpg");
    });
  });
```

- [ ] **Step 3: Run to see them fail**

Run: `npx vitest run src/__tests__/api/me/tickets.test.ts`
Expected: FAIL (`imageUrl` undefined; select string lacks `image_url`).

- [ ] **Step 4: Implement**

In `route.ts`:

1. In `AccountTicket`, after `eventImageUrl`:

```ts
  /**
   * The ticket's picture: the tier image (classes.image_url), else the event
   * image, else the tenant's logo, else null. All are already public on the
   * event pages.
   */
  imageUrl: string | null;
```

2. `Row.classes` becomes `{ event_date: string | null; end_time: string | null; image_url: string | null } | null;`
3. In `SELECT`, `classes(event_date, end_time)` becomes `classes(event_date, end_time, image_url)`.
4. After the `masked` helper (line ~179), add:

```ts
  // The logo is the last fallback: read only when some ticket has neither a
  // tier nor an event image. A failed read means no picture, not an error.
  let logoUrl: string | null = null;
  if (rows.some((r) => !r.classes?.image_url && !r.intakes?.hero_image_url)) {
    const { data: tenant, error: tenantError } = (await admin
      .from("tenants")
      .select("logo_url")
      .eq("id", tenantId)
      .maybeSingle()) as unknown as Read<{ logo_url: string | null }>;
    if (tenantError) console.error("[me/tickets] logo read failed", tenantError.code ?? "");
    else logoUrl = tenant?.logo_url || null;
  }
```

5. In the mapped object, after `eventImageUrl: ...`:

```ts
        imageUrl: r.classes?.image_url || r.intakes?.hero_image_url || logoUrl || null,
```

- [ ] **Step 5: Run the file, then types**

Run: `npx vitest run src/__tests__/api/me/tickets.test.ts` → PASS.
Run: `npx tsc --noEmit` → this FAILS in the three account test files (their `AccountTicket` factories lack `imageUrl`). Fix each factory by adding `imageUrl: null,` after `eventImageUrl: null,`:
- `src/__tests__/account/ticketGroups.test.ts` (the `t` factory, line 9)
- `src/__tests__/account/accountTickets.test.tsx` (the `ticket` factory, line 48)
- `src/__tests__/account/SeatSharing.test.tsx` (the `ticket` factory, line 45)

Re-run `npx tsc --noEmit` → exit 0.

- [ ] **Step 6: Commit**

```bash
git add src/app/api/me/tickets/route.ts src/__tests__/api/me/tickets.test.ts src/__tests__/account
git commit -m "feat(me/tickets): each ticket carries a picture (tier, event, then logo)"
```

---

### Task 2: Event sections with `past` (spec §3)

**Files:**
- Modify: `src/app/(public)/account/tickets/ticketGroups.ts`
- Test: `src/__tests__/account/ticketGroups.test.ts`

`TicketList.tsx` still imports the old `EventGroup` / `TicketRowModel` until Task 5, so this task keeps the build green by updating `TicketList.tsx` minimally (Step 5).

- [ ] **Step 1: Write the failing tests**

Replace the whole `describe("groupTickets", ...)` block in `src/__tests__/account/ticketGroups.test.ts` (keep the `ticketChip` block and the `t` factory) with:

```ts
// 20 Dec 2026, 23:30 in Yangon (UTC+6:30) and, an hour later, 21 Dec 00:30.
const BEFORE_MIDNIGHT = Date.UTC(2026, 11, 20, 17, 0);
const AFTER_MIDNIGHT = Date.UTC(2026, 11, 20, 18, 0);

describe("groupTickets", () => {
  it("one section per event, in API order, cards in API order", () => {
    const s = groupTickets(
      [t({ id: "a", orderRef: "LM-1" }), t({ id: "b", orderRef: "LM-2" }), t({ id: "c", eventId: "e2", eventName: "Other" })],
      BEFORE_MIDNIGHT,
    );
    expect(s.map((e) => e.eventId)).toEqual(["e1", "e2"]);
    expect(s[0].cards.map((c) => c.ticket.id)).toEqual(["a", "b"]);
    expect(s[0].dates).toBe("20 Dec 2026");
    expect(s[0].eventName).toBe("Plan 3 QR Test");
  });

  it("seat lines count per order AND tier for a leader", () => {
    const [ev] = groupTickets(
      [
        t({ id: "v1", tier: "VIP", seatNo: 1 }), t({ id: "v2", tier: "VIP", seatNo: 2 }),
        t({ id: "g1", tier: "GA", seatNo: 1 }), t({ id: "x1", tier: "GA", seatNo: 1, orderRef: "LM-2" }),
      ],
      BEFORE_MIDNIGHT,
    );
    expect(ev.cards.map((c) => c.seatLine)).toEqual(["Ticket 1 of 2", "Ticket 2 of 2", "Ticket 1 of 1", "Ticket 1 of 1"]);
  });

  it("a holder card has no total and doesn't count towards a leader's", () => {
    const [ev] = groupTickets(
      [t({ id: "l1", seatNo: 1 }), t({ id: "h2", seatNo: 2, role: "holder", orderRef: "", leaderEmail: "y***@gmail.com" })],
      BEFORE_MIDNIGHT,
    );
    expect(ev.cards.map((c) => c.seatLine)).toEqual(["Ticket 1 of 1", "Ticket 2"]);
  });

  it("leader rows with an empty order ref are each 'of 1'", () => {
    const [ev] = groupTickets([t({ id: "x1", orderRef: "" }), t({ id: "x2", orderRef: "" })], BEFORE_MIDNIGHT);
    expect(ev.cards.map((c) => c.seatLine)).toEqual(["Ticket 1 of 1", "Ticket 1 of 1"]);
  });

  it("each card carries its chip", () => {
    const [ev] = groupTickets([t({ linkOpen: true })], BEFORE_MIDNIGHT);
    expect(ev.cards[0].chip.text).toBe("Share link sent");
  });

  it("section image: the event image, else the first card's picture, else null", () => {
    expect(groupTickets([t({ eventImageUrl: "hero", imageUrl: "tier" })], BEFORE_MIDNIGHT)[0].imageUrl).toBe("hero");
    expect(groupTickets([t({ imageUrl: "tier1" }), t({ id: "b", imageUrl: "tier2" })], BEFORE_MIDNIGHT)[0].imageUrl).toBe("tier1");
    expect(groupTickets([t({})], BEFORE_MIDNIGHT)[0].imageUrl).toBeNull();
  });

  it("dates span every card's days (multi-day tiers)", () => {
    const [ev] = groupTickets(
      [t({ id: "d2", eventDate: "2026-12-21" }), t({ id: "d1", eventDate: "2026-12-20" }), t({ id: "d3", eventDate: "2026-12-21", endDate: "2026-12-22" })],
      BEFORE_MIDNIGHT,
    );
    expect(ev.dates).toBe("20 Dec 2026 – 22 Dec 2026");
  });

  it("past only after the event's last day has ended in Yangon", () => {
    expect(groupTickets([t({ eventDate: "2026-12-20" })], BEFORE_MIDNIGHT)[0].past).toBe(false);
    expect(groupTickets([t({ eventDate: "2026-12-20" })], AFTER_MIDNIGHT)[0].past).toBe(true);
  });

  it("an event with one day still ahead is not past", () => {
    const [ev] = groupTickets(
      [t({ id: "day1", eventDate: "2026-12-19" }), t({ id: "day2", eventDate: "2026-12-21" })],
      AFTER_MIDNIGHT,
    );
    expect(ev.past).toBe(false);
  });

  it("an event with no date is not past and has no dates", () => {
    const [ev] = groupTickets([t({ eventDate: null })], AFTER_MIDNIGHT);
    expect(ev.past).toBe(false);
    expect(ev.dates).toBeNull();
  });
});

describe("ticketCountLabel", () => {
  it("singular and plural", () => {
    expect(ticketCountLabel(1, 1)).toBe("1 ticket · 1 event");
    expect(ticketCountLabel(5, 2)).toBe("5 tickets · 2 events");
  });
});
```

Update the import line to:

```ts
import { groupTickets, ticketChip, ticketCountLabel } from "@/app/(public)/account/tickets/ticketGroups";
```

- [ ] **Step 2: Run to see it fail**

Run: `npx vitest run src/__tests__/account/ticketGroups.test.ts`
Expected: FAIL (`ticketCountLabel` not exported; sections have no `cards`).

- [ ] **Step 3: Implement**

In `ticketGroups.ts`:

1. Add at the top: `import { DEFAULT_TICKET_TZ, lastEventDate, todayInTz } from "@/lib/tickets/exp";` (`exp.ts` imports nothing, so it is safe in a client bundle).
2. Update the header comment to say: grid layout (spec 2026-12-01 ticket grid §3): event sections, one card per ticket, `past` by the event's last day in Asia/Yangon.
3. Replace `TicketRowModel`, `OrderGroup`, `EventGroup` and `groupTickets` (lines 38–82) with:

```ts
export interface TicketCardModel { ticket: AccountTicket; seatLine: string; chip: TicketChip }
export interface EventSection {
  eventId: string;
  eventName: string;
  dates: string | null;
  imageUrl: string | null;
  /** The event's last day (across all its cards) is before today in Asia/Yangon. */
  past: boolean;
  cards: TicketCardModel[];
}

/** Seat numbers restart per tier inside an order; a row with no ref is its own order. */
const seatKey = (t: AccountTicket) =>
  t.orderRef ? `${t.eventId}\u0000ref\u0000${t.orderRef}\u0000${t.tier}` : `\u0000id\u0000${t.id}`;

const dayOf = (value: string) => value.slice(0, 10);

export function groupTickets(tickets: AccountTicket[], now: number = Date.now()): EventSection[] {
  const today = todayInTz(DEFAULT_TICKET_TZ, new Date(now));
  const totals = new Map<string, number>();
  for (const t of tickets) {
    if (t.role === "leader") totals.set(seatKey(t), (totals.get(seatKey(t)) ?? 0) + 1);
  }
  const sections = new Map<string, { section: EventSection; first: string | null; last: string | null; heroImage: string | null }>();
  for (const t of tickets) {
    let entry = sections.get(t.eventId);
    if (!entry) {
      entry = {
        section: { eventId: t.eventId, eventName: t.eventName, dates: null, imageUrl: null, past: false, cards: [] },
        first: null,
        last: null,
        heroImage: null,
      };
      sections.set(t.eventId, entry);
    }
    if (t.eventDate) {
      const start = dayOf(t.eventDate);
      const end = dayOf(lastEventDate(t.eventDate, t.endDate) ?? t.eventDate);
      if (entry.first === null || start < entry.first) entry.first = start;
      if (entry.last === null || end > entry.last) entry.last = end;
    }
    entry.heroImage = entry.heroImage ?? t.eventImageUrl ?? null;
    const seatLine = t.role === "holder" ? `Ticket ${t.seatNo}` : `Ticket ${t.seatNo} of ${totals.get(seatKey(t)) ?? 1}`;
    entry.section.cards.push({ ticket: t, seatLine, chip: ticketChip(t) });
  }
  return [...sections.values()].map(({ section, first, last, heroImage }) => ({
    ...section,
    dates: eventDateLabel(first, last),
    imageUrl: heroImage ?? section.cards[0]?.ticket.imageUrl ?? null,
    past: last !== null && last < today,
  }));
}

/** "5 tickets · 2 events". */
export function ticketCountLabel(tickets: number, events: number): string {
  return `${tickets} ${tickets === 1 ? "ticket" : "tickets"} · ${events} ${events === 1 ? "event" : "events"}`;
}
```

- [ ] **Step 4: Run the test file**

Run: `npx vitest run src/__tests__/account/ticketGroups.test.ts` → PASS.

- [ ] **Step 5: Keep `TicketList.tsx` compiling until Task 5**

`TicketList.tsx` imports `EventGroup` and `TicketRowModel` and reads `group.orders`. Make the minimum change so it compiles and still renders (Task 5 replaces this view entirely):
- import `type EventSection, type TicketCardModel` instead of `EventGroup, TicketRowModel`;
- `TicketRow` takes `{ row: TicketCardModel }`;
- `EventCard` takes `{ group: EventSection }` and replaces the `group.orders.map(...)` block with one `<ul className="mt-3">{group.cards.map((row) => <TicketRow key={row.ticket.id} row={row} />)}</ul>`.

In `src/__tests__/account/accountTickets.test.tsx`, the test "two orders of one event: one event card, order lines, seat lines, chips, View ticket" asserts the order lines that no longer exist. Delete its two lines `expect(html).toContain("Order LM-1 · 1 ticket<");` and `expect(html).toContain("Order LM-2 · 2 tickets<");` (the rest still holds; Task 5 rewrites the whole block).

Then run: `npx tsc --noEmit` → exit 0. `npx vitest run src/__tests__/account` → exit 0. Every commit stays green.

- [ ] **Step 6: Commit**

```bash
git add "src/app/(public)/account/tickets/ticketGroups.ts" "src/app/(public)/account/tickets/TicketList.tsx" src/__tests__/account/ticketGroups.test.ts src/__tests__/account/accountTickets.test.tsx
git commit -m "feat(account): group tickets into event sections with past events"
```

---

### Task 3: `SeatSharing` — auto share, busy, label, timeout (spec §5)

**Files:**
- Modify: `src/app/(public)/account/tickets/[id]/SeatSharing.tsx`
- Test: `src/__tests__/account/SeatSharing.test.tsx`

All four props are optional; without them the ticket page behaves exactly as today.

- [ ] **Step 1: Write the failing tests**

Add `shouldAutoShare` to the import from `@/app/(public)/account/tickets/[id]/SeatSharing`. Append:

```ts
describe("shouldAutoShare", () => {
  const leader = ticket({ canShare: true });
  it.each([
    ["on, first time, leader who can share, no link, valid", true, leader, false, true],
    ["off", false, leader, false, false],
    ["already ran", true, leader, true, false],
    ["holder", true, ticket({ role: "holder", canShare: true }), false, false],
    ["can't share", true, ticket({ canShare: false }), false, false],
    ["a link is already open", true, ticket({ canShare: true, linkOpen: true }), false, false],
    ["void", true, ticket({ canShare: true, status: "void" }), false, false],
  ])("%s", (_name, autoShare, t, ran, expected) => {
    expect(shouldAutoShare(autoShare as boolean, t as AccountTicket, ran as boolean)).toBe(expected);
  });
});

describe("shareLabel", () => {
  it("replaces the primary button text; the default is Share this seat", () => {
    const t = ticket({ canShare: true });
    const labelled = renderToStaticMarkup(
      <SeatSharingView ticket={t} ui={initialSharingUi(t)} now={BEFORE_CUTOFF} {...actions} shareLabel="Make a new link" />,
    );
    expect(labelled).toContain(">Make a new link<");
    expect(labelled).not.toContain("Share this seat");
    expect(render(t)).toContain(">Share this seat<");
  });
});

describe("the default export with autoShare", () => {
  it("sends nothing while rendering (the request runs after mount)", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderToStaticMarkup(<SeatSharing ticket={ticket({ canShare: true })} autoShare onBusyChange={noop} />);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
```

Inside `describe("sharingRequests", ...)`, add:

```ts
  it("no timeout by default: no abort signal (the ticket page)", async () => {
    const fetchMock = respond(200, { url: URL_SECRET });
    vi.stubGlobal("fetch", fetchMock);
    await harness().reqs.share();
    const init = (fetchMock.mock.calls[0] as unknown[])[1] as RequestInit;
    expect(init.signal).toBeUndefined();
  });

  it("with a timeout, every request carries an abort signal", async () => {
    const fetchMock = respond(200, { url: URL_SECRET });
    vi.stubGlobal("fetch", fetchMock);
    const t = ticket({ canShare: true, linkOpen: true });
    let ui = initialSharingUi(t);
    const reqs = sharingRequests(t.id, (next) => (ui = { ...ui, ...next }), undefined, 15000);
    await reqs.share();
    await reqs.cancelLink();
    for (const call of fetchMock.mock.calls as unknown[][]) {
      expect((call[1] as RequestInit).signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("a timed-out request settles to the generic error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new DOMException("timed out", "TimeoutError"); }));
    const t = ticket({ canShare: true });
    let ui = initialSharingUi(t);
    await sharingRequests(t.id, (next) => (ui = { ...ui, ...next }), undefined, 15000).share();
    expect(ui).toMatchObject({ busy: false, error: "generic", url: null });
  });
```

- [ ] **Step 2: Run to see them fail**

Run: `npx vitest run src/__tests__/account/SeatSharing.test.tsx`
Expected: FAIL (`shouldAutoShare` not exported; `shareLabel` ignored; no signal).

- [ ] **Step 3: Implement**

In `SeatSharing.tsx`:

1. After `shareMessage`, add:

```ts
/** The pop-up's Share: make the link on open, once, only when the button would. */
export function shouldAutoShare(autoShare: boolean, t: AccountTicket, alreadyRan: boolean): boolean {
  return autoShare && !alreadyRan && t.role === "leader" && t.canShare && !t.linkOpen && t.status === "valid";
}
```

2. In `SeatSharingViewProps` add:

```ts
  /** The primary share button's text; defaults to "Share this seat". */
  shareLabel?: string;
```

and in `LeaderSharing` change `{COPY.share}` to `{props.shareLabel ?? COPY.share}`.

3. Replace `post` with a version that takes an optional timeout:

```ts
const send = (url: string, method: "POST" | "DELETE", timeoutMs?: number) =>
  fetch(url, {
    method,
    cache: "no-store",
    credentials: "same-origin",
    ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
  });
```

4. `sharingRequests` gains a fourth parameter and passes it on; update its doc comment ("`requestTimeoutMs`: abort each request after this long; an abort lands in the catch as the generic error. The pop-up sets it; the ticket page doesn't."):

```ts
export function sharingRequests(
  ticketId: string,
  patch: (next: Partial<SharingUi>) => void,
  goTo: (href: string) => void = (href) => window.location.assign(href),
  requestTimeoutMs?: number,
) {
```

and each `post(…)` call becomes `send(…, requestTimeoutMs)`, e.g. `await send(\`${base}/share\`, "POST", requestTimeoutMs)`.

5. The default export:

```tsx
export interface SeatSharingProps {
  ticket: AccountTicket;
  /** Make the link on mount (the pop-up's Share). Default false. */
  autoShare?: boolean;
  /** Told whenever a request starts or settles (the pop-up blocks closing meanwhile). */
  onBusyChange?: (busy: boolean) => void;
  shareLabel?: string;
  /** Abort each request after this many ms (the pop-up's 15 s). Default: never. */
  requestTimeoutMs?: number;
}

export default function SeatSharing({
  ticket,
  autoShare = false,
  onBusyChange,
  shareLabel,
  requestTimeoutMs,
}: SeatSharingProps) {
  const [ui, setUi] = useState<SharingUi>(() => initialSharingUi(ticket));
  const inputRef = useRef<HTMLInputElement>(null);

  const patch = useCallback((next: Partial<SharingUi>) => setUi((u) => ({ ...u, ...next })), []);
  const requests = useMemo(
    () => sharingRequests(ticket.id, patch, undefined, requestTimeoutMs),
    [ticket.id, patch, requestTimeoutMs],
  );

  // A ref so React 18's strict-mode effect re-run sends one request, not two.
  const autoRan = useRef(false);
  useEffect(() => {
    if (!shouldAutoShare(autoShare, ticket, autoRan.current)) return;
    autoRan.current = true;
    void requests.share();
  }, [autoShare, ticket, requests]);

  const onBusyRef = useRef(onBusyChange);
  onBusyRef.current = onBusyChange;
  useEffect(() => {
    onBusyRef.current?.(ui.busy);
  }, [ui.busy]);
```

Keep the rest of the body (`onCopy`, device effect, `onShareSheet`) as is, and pass `shareLabel={shareLabel}` to `<SeatSharingView …>`.

- [ ] **Step 4: Run**

Run: `npx vitest run src/__tests__/account/SeatSharing.test.tsx` → PASS (all old tests too).
Run: `npx tsc --noEmit` → exit 0.

- [ ] **Step 5: Commit**

```bash
git add "src/app/(public)/account/tickets/[id]/SeatSharing.tsx" src/__tests__/account/SeatSharing.test.tsx
git commit -m "feat(sharing): optional auto share, busy report, label and request timeout"
```

---

### Task 4: App icons in the share panel (spec §6)

**Files:**
- Create: `src/app/(public)/account/tickets/[id]/brandIcons.tsx`
- Modify: `src/app/(public)/account/tickets/[id]/SeatSharing.tsx` (`ShareToApps`, the Copy button)
- Test: `src/__tests__/account/SeatSharing.test.tsx`

- [ ] **Step 1: Rewrite the "Share…" tests and add icon tests (failing)**

In `describe("SeatSharingView: share to an app", ...)`:

Replace the test `"Share… only when the browser has a share sheet"` with:

```ts
  it("More (the system share sheet) only when the browser has one; no Share… text", () => {
    expect(renderWith(shown)).not.toContain(">More<");
    const html = renderWith(shown, { shareSheetAvailable: true });
    expect(html).toMatch(/<button type="button" class="[^"]*"><span[^>]*><svg[^>]*>.*?<\/svg><\/span>More<\/button>/);
    expect(html).not.toContain("Share…");
  });

  it("each app is a round brand-coloured icon with its name, in order Messenger, Viber, Telegram, More", () => {
    const html = renderWith(shown, { isPhone: true, shareSheetAvailable: true });
    expect(html).toContain("bg-[#0084FF]");
    expect(html).toContain("bg-[#7360F2]");
    expect(html).toContain("text-[#26A5E4]");
    const order = [">Messenger<", ">Viber<", ">Telegram<", ">More<"].map((s) => html.indexOf(s));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("every icon is hidden from screen readers and can't take focus", () => {
    const html = renderWith(shown, { isPhone: true, shareSheetAvailable: true });
    const svgs = html.match(/<svg[^>]*>/g) ?? [];
    expect(svgs.length).toBeGreaterThanOrEqual(5); // 4 apps + Copy
    for (const s of svgs) {
      expect(s).toContain('aria-hidden="true"');
      expect(s).toContain('focusable="false"');
    }
  });
```

In the test `"no app buttons before a link exists, or when only 'Link sent' is known"`, replace `expect(html).not.toContain("Share…");` with `expect(html).not.toContain(">More<");`.

- [ ] **Step 2: Run to see them fail**

Run: `npx vitest run src/__tests__/account/SeatSharing.test.tsx` → FAIL (no "More", no brand colours, no `<svg`).

- [ ] **Step 3: Create `brandIcons.tsx`**

```tsx
// ─── Icons for My tickets and the share panel ───────────────────────────────
// Messenger, Viber and Telegram are the Simple Icons paths (CC0,
// simpleicons.org, v13.21.0). The rest are drawn here. Every icon is
// decorative: the button beside it carries the name as visible text.

type IconProps = { className?: string };

const hidden = { "aria-hidden": true, focusable: "false" } as const;

export function MessengerIcon({ className }: IconProps) {
  return (
    <svg {...hidden} viewBox="0 0 24 24" fill="currentColor" className={className}>
      <path d="M.001 11.639C.001 4.949 5.241 0 12.001 0S24 4.95 24 11.639c0 6.689-5.24 11.638-12 11.638-1.21 0-2.38-.16-3.47-.46a.96.96 0 00-.64.05l-2.39 1.05a.96.96 0 01-1.35-.85l-.07-2.14a.97.97 0 00-.32-.68A11.39 11.389 0 01.002 11.64zm8.32-2.19l-3.52 5.6c-.35.53.32 1.139.82.75l3.79-2.87c.26-.2.6-.2.87 0l2.8 2.1c.84.63 2.04.4 2.6-.48l3.52-5.6c.35-.53-.32-1.13-.82-.75l-3.79 2.87c-.25.2-.6.2-.86 0l-2.8-2.1a1.8 1.8 0 00-2.61.48z" />
    </svg>
  );
}

export function ViberIcon({ className }: IconProps) {
  return (
    <svg {...hidden} viewBox="0 0 24 24" fill="currentColor" className={className}>
      <path d="M11.4 0C9.473.028 5.333.344 3.02 2.467 1.302 4.187.696 6.7.633 9.817.57 12.933.488 18.776 6.12 20.36h.003l-.004 2.416s-.037.977.61 1.177c.777.242 1.234-.5 1.98-1.302.407-.44.972-1.084 1.397-1.58 3.85.326 6.812-.416 7.15-.525.776-.252 5.176-.816 5.892-6.657.74-6.02-.36-9.83-2.34-11.546-.596-.55-3.006-2.3-8.375-2.323 0 0-.395-.025-1.037-.017zm.058 1.693c.545-.004.88.017.88.017 4.542.02 6.717 1.388 7.222 1.846 1.675 1.435 2.53 4.868 1.906 9.897v.002c-.604 4.878-4.174 5.184-4.832 5.395-.28.09-2.882.737-6.153.524 0 0-2.436 2.94-3.197 3.704-.12.12-.26.167-.352.144-.13-.033-.166-.188-.165-.414l.02-4.018c-4.762-1.32-4.485-6.292-4.43-8.895.054-2.604.543-4.738 1.996-6.173 1.96-1.773 5.474-2.018 7.11-2.03zm.38 2.602c-.167 0-.303.135-.304.302 0 .167.133.303.3.305 1.624.01 2.946.537 4.028 1.592 1.073 1.046 1.62 2.468 1.633 4.334.002.167.14.3.307.3.166-.002.3-.138.3-.304-.014-1.984-.618-3.596-1.816-4.764-1.19-1.16-2.692-1.753-4.447-1.765zm-3.96.695c-.19-.032-.4.005-.616.117l-.01.002c-.43.247-.816.562-1.146.932-.002.004-.006.004-.008.008-.267.323-.42.638-.46.948-.008.046-.01.093-.007.14 0 .136.022.27.065.4l.013.01c.135.48.473 1.276 1.205 2.604.42.768.903 1.5 1.446 2.186.27.344.56.673.87.984l.132.132c.31.308.64.6.984.87.686.543 1.418 1.027 2.186 1.447 1.328.733 2.126 1.07 2.604 1.206l.01.014c.13.042.265.064.402.063.046.002.092 0 .138-.008.31-.036.627-.19.948-.46.004 0 .003-.002.008-.005.37-.33.683-.72.93-1.148l.003-.01c.225-.432.15-.842-.18-1.12-.004 0-.698-.58-1.037-.83-.36-.255-.73-.492-1.113-.71-.51-.285-1.032-.106-1.248.174l-.447.564c-.23.283-.657.246-.657.246-3.12-.796-3.955-3.955-3.955-3.955s-.037-.426.248-.656l.563-.448c.277-.215.456-.737.17-1.248-.217-.383-.454-.756-.71-1.115-.25-.34-.826-1.033-.83-1.035-.137-.165-.31-.265-.502-.297zm4.49.88c-.158.002-.29.124-.3.282-.01.167.115.312.282.324 1.16.085 2.017.466 2.645 1.15.63.688.93 1.524.906 2.57-.002.168.13.306.3.31.166.003.305-.13.31-.297.025-1.175-.334-2.193-1.067-2.994-.74-.81-1.777-1.253-3.05-1.346h-.024zm.463 1.63c-.16.002-.29.127-.3.287-.008.167.12.31.288.32.523.028.875.175 1.113.422.24.245.388.62.416 1.164.01.167.15.295.318.287.167-.008.295-.15.287-.317-.03-.644-.215-1.178-.58-1.557-.367-.378-.893-.574-1.52-.607h-.018z" />
    </svg>
  );
}

/** The whole Telegram mark: a disc with the plane cut out. Colour it with text-*. */
export function TelegramIcon({ className }: IconProps) {
  return (
    <svg {...hidden} viewBox="0 0 24 24" fill="currentColor" className={className}>
      <path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z" />
    </svg>
  );
}

export function MoreIcon({ className }: IconProps) {
  return (
    <svg {...hidden} viewBox="0 0 24 24" fill="currentColor" className={className}>
      <circle cx="5" cy="12" r="2" />
      <circle cx="12" cy="12" r="2" />
      <circle cx="19" cy="12" r="2" />
    </svg>
  );
}

export function CopyIcon({ className }: IconProps) {
  return (
    <svg {...hidden} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <rect x="9" y="9" width="12" height="12" rx="2" />
      <path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" />
    </svg>
  );
}

/** A ticket outline, for cards with no picture. */
export function TicketIcon({ className }: IconProps) {
  return (
    <svg {...hidden} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v3a2 2 0 0 0 0 4v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3a2 2 0 0 0 0-4z" />
      <path d="M14 5v2M14 11v2M14 17v2" />
    </svg>
  );
}
```


- [ ] **Step 4: Rewrite `ShareToApps` and the Copy button**

In `SeatSharing.tsx`:

1. `import { CopyIcon, MessengerIcon, MoreIcon, TelegramIcon, ViberIcon } from "./brandIcons";`
2. In `COPY`, replace `shareSheet: "Share…",` with `more: "More",`.
3. Replace `appButton` and `ShareToApps` with:

```tsx
const appTile =
  "flex w-16 flex-col items-center gap-1 rounded-lg p-1 text-xs font-medium text-gray-700 hover:text-gray-900";
const appCircle = "flex h-11 w-11 items-center justify-center rounded-full";

function ShareToApps({ url, eventName, isPhone, shareSheetAvailable, onShareSheet }: {
  url: string;
  eventName: string;
  isPhone: boolean;
  shareSheetAvailable: boolean;
  onShareSheet?: () => void;
}) {
  const links = shareTargets(url, shareMessage(eventName));
  return (
    <div className="mt-3 flex flex-wrap justify-center gap-3">
      {isPhone ? (
        <>
          <a href={links.messenger} className={appTile}>
            <span className={`${appCircle} bg-[#0084FF]`}>
              <MessengerIcon className="h-6 w-6 text-white" />
            </span>
            Messenger
          </a>
          <a href={links.viber} className={appTile}>
            <span className={`${appCircle} bg-[#7360F2]`}>
              <ViberIcon className="h-6 w-6 text-white" />
            </span>
            Viber
          </a>
        </>
      ) : null}
      <a href={links.telegram} target="_blank" rel="noopener noreferrer" className={appTile}>
        <TelegramIcon className="h-11 w-11 text-[#26A5E4]" />
        Telegram
      </a>
      {shareSheetAvailable && onShareSheet ? (
        <button type="button" onClick={onShareSheet} className={appTile}>
          <span className={`${appCircle} bg-gray-200`}>
            <MoreIcon className="h-6 w-6 text-gray-700" />
          </span>
          {COPY.more}
        </button>
      ) : null}
    </div>
  );
}
```

4. The Copy button: add `inline-flex items-center gap-1.5` to its className and put `<CopyIcon className="h-4 w-4" />` before `{ui.copied ? COPY.copied : COPY.copy}`.
5. Update the comment `Shows "Share…".` on `shareSheetAvailable` to `Shows "More".`, and the comment in the default export `(Telegram only, no Share…)` to `(Telegram only, no More)`.

- [ ] **Step 5: Run**

Run: `npx vitest run src/__tests__/account/SeatSharing.test.tsx src/__tests__/account/shareTargets.test.ts` → PASS.
Run: `npx tsc --noEmit` → exit 0.

- [ ] **Step 6: Commit**

```bash
git add "src/app/(public)/account/tickets/[id]/brandIcons.tsx" "src/app/(public)/account/tickets/[id]/SeatSharing.tsx" src/__tests__/account/SeatSharing.test.tsx
git commit -m "feat(sharing): app buttons as Messenger, Viber, Telegram and More icons"
```

---

### Task 5: The grid view (spec §4, §7)

**Files:**
- Create: `src/app/(public)/account/tickets/accountUi.ts`
- Modify: `src/app/(public)/account/tickets/TicketList.tsx`, `src/app/(public)/account/tickets/[id]/SeatSharing.tsx` (one import)
- Test: `src/__tests__/account/accountTickets.test.tsx`

- [ ] **Step 1: Move the button classes (no behaviour change)**

Task 6's pop-up makes `TicketList` import `SeatSharing`, which imports `primaryButton` from `TicketList`: a cycle. Create `src/app/(public)/account/tickets/accountUi.ts`:

```ts
// Shared button classes for the account pages. Kept out of TicketList so
// SeatSharing can use them without importing TicketList (which imports it).
export const primaryButton =
  "inline-block w-full rounded-lg bg-[#1a6b3c] px-5 py-3 text-center text-sm font-semibold text-white hover:bg-[#155d33] transition-colors disabled:opacity-50 disabled:cursor-not-allowed";
export const linkClass = "text-sm font-medium text-[#1a6b3c] underline hover:text-[#155d33]";
```

In `TicketList.tsx` delete the two `export const` lines and add `import { linkClass, primaryButton } from "./accountUi";` plus `export { linkClass, primaryButton };`. In `SeatSharing.tsx` change `import { primaryButton } from "../TicketList";` to `import { primaryButton } from "../accountUi";`.

Run `npx tsc --noEmit` → exit 0.

- [ ] **Step 2: Write the failing view tests**

In `src/__tests__/account/accountTickets.test.tsx`:

1. Extend the TicketList import with `refreshedState, loadTicketList`.
2. Add a pinned clock and change `renderList`:

```ts
/** 1 Dec 2026, before every event in these tests. */
const NOW = Date.UTC(2026, 11, 1, 0, 0);
const renderList = (state: TicketListState, onShare?: (id: string, mode: "share" | "manage") => void) =>
  renderToStaticMarkup(<TicketListView state={state} onRetry={noop} now={NOW} onShare={onShare} />);
```

3. Rename `describe("TicketListView (layout 3A)"` to `describe("TicketListView (grid)"`. Keep the loading, signed-out (both), error and empty tests as they are. Delete these list tests: "two orders of one event…", "two events: two cards in API order", "the event image as a thumbnail, or a neutral block", "a void ticket…", "a seat a friend claimed…", "a holder's seat…". Add in their place:

```ts
  it("non-list states keep the narrow card; the list drops it for the grid", () => {
    expect(renderList({ kind: "loading" })).toContain("max-w-md");
    const html = renderList({ kind: "list", tickets: [ticket()] });
    expect(html).not.toContain("max-w-md");
    expect(html).toContain("grid-cols-1");
    expect(html).toContain("sm:grid-cols-2");
    expect(html).toContain("lg:grid-cols-3");
  });

  it("heading, summary, event section with dates, one card per ticket", () => {
    const html = renderList({
      kind: "list",
      tickets: [
        ticket({ id: "a1", attendeeName: "Ko Aung" }),
        ticket({ id: "b1", orderRef: "LM-2", seatNo: 1 }),
        ticket({ id: "c1", eventId: "intake-2", eventName: "Beats Run", eventDate: "2026-12-27" }),
      ],
    });
    expect(html).toMatch(/<h1[^>]*id="tickets-heading"[^>]*tabindex="-1"|<h1[^>]*tabindex="-1"[^>]*id="tickets-heading"/i);
    expect(html).toContain("3 tickets · 2 events");
    expect(html.match(/>Sky Festival</g)).toHaveLength(1);
    expect(html).toContain("20 Dec 2026");
    expect(html.indexOf("Sky Festival")).toBeLessThan(html.indexOf("Beats Run"));
    expect(html.match(/<li/g)).toHaveLength(3);
    expect(html).toContain("Ko Aung");
    expect(html).toContain("Order LM-1");
    expect(html).toContain("Order LM-2");
    expect(html).toContain("Ticket 1 of 1");
    expect(html).not.toContain("Order LM-1 ·");
    expect(html).not.toMatch(MYANMAR);
    expect(html).toMatch(LOG_OUT);
  });

  it("the card picture, or the green panel with a ticket icon", () => {
    const withImage = renderList({ kind: "list", tickets: [ticket({ imageUrl: "https://x/tier.jpg" })] });
    expect(withImage).toMatch(/<img[^>]*src="https:\/\/x\/tier.jpg"/);
    expect(withImage).toContain("aspect-[4/3]");
    expect(withImage).toContain("object-cover");
    const without = renderList({ kind: "list", tickets: [ticket()] });
    expect(without).not.toContain('src="');
    expect(without).toContain("bg-[#1a6b3c]/10");
    expect(without).toMatch(/<svg[^>]*aria-hidden="true"/);
  });

  it("the chip sits on the picture; a tear-off line separates the stub", () => {
    const html = renderList({ kind: "list", tickets: [ticket({ linkOpen: true, canShare: true })] });
    expect(html).toMatch(/absolute left-3 top-3[^"]*bg-amber-50 text-amber-800[^"]*">Share link sent</);
    expect(html).toContain("border-dashed");
  });

  it("a leader who can share: View ticket and Share", () => {
    const html = renderList({ kind: "list", tickets: [ticket({ id: "a1", canShare: true })] });
    expect(html).toContain('href="/account/tickets/a1"');
    expect(html).toMatch(/<button type="button" data-share-for="a1"[^>]*>Share<\/button>/);
    expect(html).not.toContain("Manage link");
  });

  it("a leader with an open link: Manage link instead of Share", () => {
    const html = renderList({ kind: "list", tickets: [ticket({ id: "a1", canShare: true, linkOpen: true })] });
    expect(html).toMatch(/data-share-for="a1"[^>]*>Manage link<\/button>/);
    expect(html).not.toContain(">Share<");
  });

  it("sharing closed (canShare false): View ticket only", () => {
    const html = renderList({ kind: "list", tickets: [ticket({ id: "a1", canShare: false })] });
    expect(html).toContain('href="/account/tickets/a1"');
    expect(html).not.toContain("data-share-for");
  });

  it("a holder's seat: From the leader, Shared with you, no total, View ticket, no Share", () => {
    const html = renderList({
      kind: "list",
      tickets: [ticket({ id: "h1", role: "holder", orderRef: "", leaderEmail: "k***@gmail.com", canShare: false })],
    });
    expect(html).toContain("From k***@gmail.com");
    expect(html).toContain("Shared with you");
    expect(html).toContain("Ticket 1<");
    expect(html).not.toContain("Ticket 1 of");
    expect(html).toContain('href="/account/tickets/h1"');
    expect(html).not.toContain("data-share-for");
    expect(html).not.toContain("Order ");
  });

  it("a seat shared away: greyscale, With …, Shared away, no buttons", () => {
    const html = renderList({
      kind: "list",
      tickets: [ticket({ id: "s1", sharedWith: "k***@gmail.com", imageUrl: "https://x/t.jpg" })],
    });
    expect(html).toContain("With k***@gmail.com");
    expect(html).toContain(">Shared away<");
    expect(html).toContain("grayscale");
    expect(html).not.toContain("/account/tickets/s1");
    expect(html).not.toContain("data-share-for");
  });

  it("a void ticket: Cancelled chip and line, greyscale, no buttons", () => {
    const html = renderList({ kind: "list", tickets: [ticket({ id: "v1", status: "void", imageUrl: "https://x/t.jpg" })] });
    expect(html.match(/>Cancelled</g)).toHaveLength(2);
    expect(html).toContain("grayscale");
    expect(html).not.toContain("/account/tickets/v1");
    expect(html).not.toContain("View ticket");
  });

  it("Past events heading only when an event is past; past events come after upcoming ones", () => {
    const upcomingOnly = renderList({ kind: "list", tickets: [ticket()] });
    expect(upcomingOnly).not.toContain("Past events");
    const html = renderList({
      kind: "list",
      tickets: [
        ticket({ id: "old", eventId: "intake-0", eventName: "Old Fest", eventDate: "2026-11-01" }),
        ticket({ id: "new" }),
      ],
    });
    expect(html).toContain(">Past events<");
    expect(html.indexOf("Sky Festival")).toBeLessThan(html.indexOf("Past events"));
    expect(html.indexOf("Past events")).toBeLessThan(html.indexOf("Old Fest"));
  });
```

4. In `describe("list helpers", ...)` add:

```ts
  it("refreshedState: a new list or signed out replaces; loading or an error keeps the old list", () => {
    const prev: TicketListState = { kind: "list", tickets: [ticket()] };
    const next: TicketListState = { kind: "list", tickets: [] };
    expect(refreshedState(prev, next)).toBe(next);
    expect(refreshedState(prev, { kind: "signedOut" })).toEqual({ kind: "signedOut" });
    expect(refreshedState(prev, { kind: "error" })).toBe(prev);
  });

  it("loadTicketList: 200 → list, 401 → signed out, 500 / bad body / network → error", async () => {
    const stub = (r: Response | Error) =>
      vi.stubGlobal("fetch", vi.fn(async () => { if (r instanceof Error) throw r; return r; }));
    stub(new Response(JSON.stringify({ tickets: [ticket()] }), { status: 200 }));
    expect((await loadTicketList()).kind).toBe("list");
    stub(new Response(null, { status: 401 }));
    expect(await loadTicketList()).toEqual({ kind: "signedOut" });
    stub(new Response(null, { status: 500 }));
    expect(await loadTicketList()).toEqual({ kind: "error" });
    stub(new Response("nope", { status: 200 }));
    expect(await loadTicketList()).toEqual({ kind: "error" });
    stub(new Error("offline"));
    expect(await loadTicketList()).toEqual({ kind: "error" });
    vi.unstubAllGlobals();
  });
```

Add `vi` to the vitest import at the top. Also add `imageUrl: null,` to the `ticket` factory if Task 1 hasn't already.

- [ ] **Step 3: Run to see them fail**

Run: `npx vitest run src/__tests__/account/accountTickets.test.tsx` → FAIL.

- [ ] **Step 4: Implement the view**

Rewrite the list part of `TicketList.tsx` (keep `Card`, `signInHref`, `eventDateLabel` re-export, `TicketListState`, `readTicketList`, and the loading / signed-out / error / empty branches of `Body` unchanged). The header comment becomes: "Grid layout (spec 2026-12-01 ticket grid): an event section per event, a ticket card per ticket; Share and Manage link open the share pop-up (ShareSeatDialog). TicketListView renders a state (static-rendered in tests); the default export fetches GET /api/me/tickets and owns the pop-up. The list carries no token, QR or key. Logs nothing."

1. Imports:

```tsx
import { groupTickets, ticketCountLabel, eventDateLabel, type ChipTone, type EventSection, type TicketCardModel } from "./ticketGroups";
import { TicketIcon } from "./[id]/brandIcons";
```

2. `COPY` gains:

```ts
  share: "Share",
  manageLink: "Manage link",
  sharedWithYou: "Shared with you",
  sharedAway: "Shared away",
  cancelled: "Cancelled",
  pastEvents: "Past events",
```

3. Types and helpers:

```ts
export type ShareMode = "share" | "manage";
type OnShare = (ticketId: string, mode: ShareMode) => void;

/** Which share button a card shows, if any (spec §4). */
export function shareModeFor(t: AccountTicket): ShareMode | null {
  if (t.role !== "leader" || t.status !== "valid" || !t.canShare) return null;
  return t.linkOpen ? "manage" : "share";
}
```

4. Replace `TicketRow` and `EventCard` with:

```tsx
const secondaryAction =
  "flex-1 rounded-lg border border-gray-300 px-3 py-2 text-center text-sm font-medium text-gray-800 hover:bg-gray-50";
const primaryAction =
  "flex-1 rounded-lg bg-[#1a6b3c] px-3 py-2 text-center text-sm font-semibold text-white hover:bg-[#155d33]";

/** A dashed rule with a half-circle notch at each edge (the card clips the outer half). */
function TearLine() {
  return (
    <div className="relative my-4" aria-hidden="true">
      <div className="absolute -left-2.5 -top-2.5 h-5 w-5 rounded-full border border-gray-200 bg-white" />
      <div className="mx-4 border-t-2 border-dashed border-gray-200" />
      <div className="absolute -right-2.5 -top-2.5 h-5 w-5 rounded-full border border-gray-200 bg-white" />
    </div>
  );
}

function TicketCard({ card, onShare }: { card: TicketCardModel; onShare?: OnShare }) {
  const { ticket: t, seatLine, chip } = card;
  const muted = !chip.canView;
  const mode = shareModeFor(t);
  const footer = t.role === "holder" ? COPY.sharedWithYou : t.orderRef ? `Order ${t.orderRef}` : null;
  return (
    <li className="flex flex-col overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm">
      <div className="relative aspect-[4/3] bg-[#1a6b3c]/10">
        {t.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={t.imageUrl}
            alt=""
            loading="lazy"
            className={`h-full w-full object-cover${muted ? " grayscale" : ""}`}
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-[#1a6b3c]/60">
            <TicketIcon className="h-12 w-12" />
          </div>
        )}
        <span
          className={`absolute left-3 top-3 max-w-[calc(100%-1.5rem)] truncate rounded-full px-2.5 py-0.5 text-xs font-medium shadow-sm ${CHIP_TONE[chip.tone]}`}
        >
          {chip.text}
        </span>
      </div>
      <div className="px-4 pt-4">
        <p className={`font-semibold ${muted ? "text-gray-500" : "text-gray-900"}`}>{t.tier}</p>
        <p className="text-xs text-gray-500">{seatLine}</p>
        {t.attendeeName ? (
          <p className={`truncate text-sm ${muted ? "text-gray-400" : "text-gray-600"}`}>{t.attendeeName}</p>
        ) : null}
      </div>
      <TearLine />
      <div className="mt-auto px-4 pb-4">
        {footer ? <p className="mb-3 truncate text-xs text-gray-500">{footer}</p> : null}
        {chip.canView ? (
          <div className="flex gap-2">
            <a href={`/account/tickets/${encodeURIComponent(t.id)}`} data-view-for={t.id} className={secondaryAction}>
              {COPY.viewTicket}
            </a>
            {mode ? (
              <button type="button" data-share-for={t.id} onClick={() => onShare?.(t.id, mode)} className={primaryAction}>
                {mode === "share" ? COPY.share : COPY.manageLink}
              </button>
            ) : null}
          </div>
        ) : (
          <p className="text-sm text-gray-500">{t.status === "void" ? COPY.cancelled : COPY.sharedAway}</p>
        )}
      </div>
    </li>
  );
}

function EventSectionView({ section, onShare, level }: { section: EventSection; onShare?: OnShare; level: 2 | 3 }) {
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <section>
      <div className="mb-4 flex items-center gap-3">
        {section.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={section.imageUrl} alt="" className="h-10 w-10 shrink-0 rounded-lg object-cover" />
        ) : null}
        <div className="min-w-0">
          <Heading className="text-lg font-semibold text-gray-900">{section.eventName}</Heading>
          {section.dates ? <p className="text-sm text-gray-500">{section.dates}</p> : null}
        </div>
      </div>
      <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {section.cards.map((card) => (
          <TicketCard key={card.ticket.id} card={card} onShare={onShare} />
        ))}
      </ul>
    </section>
  );
}
```

Note: the section thumbnail is `alt=""` decorative; the "card picture" test checks the card `<img>`, and in that test the ticket has no `eventImageUrl`, so the section shows the same picture too (fine: the test checks `src` appears).

Correction for the "green panel" test: with no images at all, neither the section nor the card renders an `<img>`, so `not.toContain('src="')` holds.

5. `Body` gains `now?: number; onShare?: OnShare` props, and its `"list"` branch (non-empty) becomes:

```tsx
      {
        const sections = groupTickets(state.tickets, now);
        const upcoming = sections.filter((s) => !s.past);
        const past = sections.filter((s) => s.past);
        return (
          <div className="space-y-10">
            {upcoming.map((s) => (
              <EventSectionView key={s.eventId} section={s} onShare={onShare} level={2} />
            ))}
            {past.length > 0 ? (
              <div className="space-y-10 border-t border-gray-200 pt-8">
                <h2 className="text-lg font-semibold text-gray-500">{COPY.pastEvents}</h2>
                {past.map((s) => (
                  <EventSectionView key={s.eventId} section={s} onShare={onShare} level={3} />
                ))}
              </div>
            ) : null}
          </div>
        );
      }
```

(Write it as a normal `case "list": { … }` block with `const`s; the braces above are only to show scope.)

6. `TicketListView`:

```tsx
export function TicketListView({
  state,
  onRetry,
  onLogIn,
  onLogOut,
  now,
  onShare,
}: {
  state: TicketListState;
  onRetry: () => void;
  onLogIn?: () => void;
  onLogOut?: () => void;
  /** ms; tests pin it. Defaults to the current time. */
  now?: number;
  onShare?: OnShare;
}) {
  const grid = state.kind === "list" && state.tickets.length > 0;
  const events = grid ? new Set(state.tickets.map((t) => t.eventId)).size : 0;
  return (
    <div className={grid ? "" : "mx-auto max-w-md"}>
      <div className={grid ? "mb-8" : "mb-8 text-center"}>
        <h1 id="tickets-heading" tabIndex={-1} className="text-2xl font-bold text-gray-900 outline-none">
          {COPY.heading}
        </h1>
        {grid ? <p className="mt-1 text-sm text-gray-500">{ticketCountLabel(state.tickets.length, events)}</p> : null}
      </div>
      <Body state={state} onRetry={onRetry} onLogIn={onLogIn} now={now} onShare={onShare} />
      {state.kind === "list" || state.kind === "error" ? (
        <p className="mt-10 text-center">
          <button type="button" onClick={onLogOut} className={linkClass}>
            {COPY.logOut}
          </button>
        </p>
      ) : null}
    </div>
  );
}
```

7. Extract the fetch and add `refreshedState` (exported, above the default export):

```ts
/** One GET /api/me/tickets, as a list state. */
export async function loadTicketList(): Promise<TicketListState> {
  try {
    const res = await fetch("/api/me/tickets", { cache: "no-store", credentials: "same-origin" });
    if (res.status === 401) return { kind: "signedOut" };
    if (!res.ok) return { kind: "error" };
    const tickets = await readTicketList(res);
    return tickets ? { kind: "list", tickets } : { kind: "error" };
  } catch {
    return { kind: "error" };
  }
}

/**
 * The background refresh after the share pop-up closes: a new list (or being
 * signed out) replaces the screen; a failed refresh keeps the list shown.
 */
export function refreshedState(prev: TicketListState, next: TicketListState): TicketListState {
  return next.kind === "list" || next.kind === "signedOut" ? next : prev;
}
```

The default export's effect uses it: replace the `(async () => { … })()` body with `void loadTicketList().then((next) => { if (!cancelled) setState(next); });`. (The pop-up wiring is Task 6.)

- [ ] **Step 5: Run**

Run: `npx vitest run src/__tests__/account` → PASS.
Run: `npx tsc --noEmit` → exit 0.
Run: `npx eslint --no-eslintrc -c .eslintrc.json "src/app/(public)/account"` → exit 0.

- [ ] **Step 6: Commit**

```bash
git add "src/app/(public)/account/tickets" src/__tests__/account/accountTickets.test.tsx
git commit -m "feat(account): My tickets as a grid of ticket cards with Share"
```

---

### Task 6: The share pop-up and the refresh (spec §5)

**Files:**
- Create: `src/app/(public)/account/tickets/ShareSeatDialog.tsx`
- Modify: `src/app/(public)/account/tickets/TicketList.tsx` (default export)
- Test: `src/__tests__/account/shareSeatDialog.test.tsx` (new)

- [ ] **Step 1: Write the failing tests**

Create `src/__tests__/account/shareSeatDialog.test.tsx`:

```tsx
import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { AccountTicket } from "@/app/api/me/tickets/route";
import { shareCutoffAt } from "@/lib/tickets/exp";
import ShareSeatDialog, { SHARE_TIMEOUT_MS } from "@/app/(public)/account/tickets/ShareSeatDialog";

// Static render: effects (focus, keys, the auto share) don't run, so this
// checks structure and that rendering sends nothing.

const MYANMAR = /[က-႟]/;
const noop = () => {};

function ticket(over: Partial<AccountTicket> = {}): AccountTicket {
  return {
    id: "11111111-2222-4333-8444-555555555555",
    status: "valid",
    eventId: "intake-1",
    eventName: "Sky Festival",
    tier: "VIP",
    seatNo: 2,
    attendeeName: null,
    eventDate: "2026-12-20",
    endDate: null,
    bound: true,
    role: "leader",
    sharedWith: null,
    leaderEmail: null,
    linkOpen: false,
    canShare: true,
    canGiveBack: false,
    shareClosesAt: shareCutoffAt("2026-12-20"),
    orderRef: "LM-1",
    eventImageUrl: null,
    imageUrl: null,
    ...over,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("ShareSeatDialog", () => {
  it("a labelled modal dialog: Share this seat once, the tier and seat line, English only", () => {
    const html = renderToStaticMarkup(
      <ShareSeatDialog ticket={ticket()} seatLine="Ticket 2 of 3" mode="share" onClose={noop} />,
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-labelledby="share-seat-heading"');
    expect(html).toMatch(/<h2[^>]*id="share-seat-heading"[^>]*>Share this seat<\/h2>/);
    expect(html.match(/Share this seat/g)).toHaveLength(1);
    expect(html).toContain("VIP · Ticket 2 of 3");
    expect(html).toContain('aria-label="Close"');
    expect(html).not.toMatch(MYANMAR);
  });

  it("Manage link: Link sent, Cancel link and Make a new link", () => {
    const html = renderToStaticMarkup(
      <ShareSeatDialog ticket={ticket({ linkOpen: true })} seatLine="Ticket 2 of 3" mode="manage" onClose={noop} />,
    );
    expect(html).toContain("Link sent");
    expect(html).toContain("Cancel link");
    expect(html).toContain(">Make a new link<");
  });

  it("rendering sends no request", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderToStaticMarkup(<ShareSeatDialog ticket={ticket()} seatLine="Ticket 2 of 3" mode="share" onClose={noop} />);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("times requests out after 15 seconds", () => {
    expect(SHARE_TIMEOUT_MS).toBe(15_000);
  });

  it("the source keeps the share URL out of storage, the page URL and logs", () => {
    const src = readFileSync(path.resolve(process.cwd(), "src/app/(public)/account/tickets/ShareSeatDialog.tsx"), "utf8");
    expect(src).not.toMatch(/localStorage|sessionStorage|indexedDB/);
    expect(src).not.toMatch(/history\.(push|replace)State|location\.(hash|search)|router\./);
    expect(src).not.toMatch(/console\./);
  });
});
```

- [ ] **Step 2: Run to see it fail**

Run: `npx vitest run src/__tests__/account/shareSeatDialog.test.tsx` → FAIL (module not found).

- [ ] **Step 3: Create `ShareSeatDialog.tsx`**

```tsx
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AccountTicket } from "@/app/api/me/tickets/route";
import SeatSharing from "./[id]/SeatSharing";

// ─── The share pop-up on /account/tickets (spec 2026-12-01 ticket grid §5) ──
//
// Wraps the ticket page's SeatSharing: no new sharing code or request. Share
// opens it with autoShare (the link is made on open); Manage link without.
// It can't close while a request runs, and its requests give up after 15 s.
// The mechanics copy AccountDialog (backdrop mousedown guard, Escape, Tab
// trap, no body scroll, focus the panel on open), except focus on close: the
// list moves focus after its refresh. The share URL lives only in
// SeatSharing's state and goes when this closes. Logs nothing.

export const SHARE_TIMEOUT_MS = 15_000;

const COPY = { heading: "Share this seat", newLink: "Make a new link", close: "Close" } as const;

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export default function ShareSeatDialog({
  ticket,
  seatLine,
  mode,
  onClose,
}: {
  ticket: AccountTicket;
  seatLine: string;
  mode: "share" | "manage";
  onClose: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const downOnBackdrop = useRef(false);
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const close = useCallback(() => {
    if (!busyRef.current) onCloseRef.current();
  }, []);
  const onBusyChange = useCallback((b: boolean) => {
    busyRef.current = b;
    setBusy(b);
  }, []);

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        close();
        return;
      }
      if (e.key === "Tab") {
        const panel = panelRef.current;
        if (!panel) return;
        const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
        if (items.length === 0) {
          e.preventDefault();
          panel.focus();
          return;
        }
        const first = items[0];
        const last = items[items.length - 1];
        const active = document.activeElement;
        const inside = active instanceof Node && panel.contains(active);
        if (e.shiftKey && (!inside || active === first || active === panel)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (!inside || active === last)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [close]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onMouseDown={(e) => {
        downOnBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        const fromBackdrop = downOnBackdrop.current;
        downOnBackdrop.current = false;
        if (fromBackdrop && e.target === e.currentTarget) close();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="share-seat-heading"
        tabIndex={-1}
        className="relative max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl bg-white p-6 shadow-xl outline-none"
      >
        <button
          type="button"
          aria-label={COPY.close}
          onClick={close}
          disabled={busy}
          className="absolute right-3 top-3 rounded p-1 text-xl leading-none text-gray-500 hover:text-gray-900 disabled:opacity-30"
        >
          ×
        </button>
        <h2 id="share-seat-heading" className="pr-8 text-lg font-semibold text-gray-900">
          {COPY.heading}
        </h2>
        <p className="mt-1 text-sm text-gray-500">
          {ticket.tier} · {seatLine}
        </p>
        <SeatSharing
          ticket={ticket}
          autoShare={mode === "share"}
          onBusyChange={onBusyChange}
          shareLabel={COPY.newLink}
          requestTimeoutMs={SHARE_TIMEOUT_MS}
        />
      </div>
    </div>
  );
}
```

Run: `npx vitest run src/__tests__/account/shareSeatDialog.test.tsx` → PASS.

- [ ] **Step 4: Wire the pop-up into the list**

In `TicketList.tsx` default export:

1. Imports: add `import ShareSeatDialog from "./ShareSeatDialog";` (no new React hooks are needed beyond `useCallback`, `useEffect`, `useState`).
2. A focus helper (module level, below `refreshedState`):

```ts
function elementFor(attr: "data-share-for" | "data-view-for", id: string): HTMLElement | null {
  return Array.from(document.querySelectorAll<HTMLElement>(`[${attr}]`)).find((el) => el.getAttribute(attr) === id) ?? null;
}

/** After the pop-up closes and the list has settled: the card's share button, else View ticket, else the heading. */
function focusAfterShare(id: string) {
  const target = elementFor("data-share-for", id) ?? elementFor("data-view-for", id) ?? document.getElementById("tickets-heading");
  target?.focus();
}
```

3. Inside `TicketList()` add state and handlers:

```tsx
  const [sharing, setSharing] = useState<{ id: string; mode: ShareMode } | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);

  const openShare = useCallback((id: string, mode: ShareMode) => {
    setFocusId(null); // a refresh still in flight from an earlier pop-up must not move focus
    setSharing({ id, mode });
  }, []);
  const closeShare = useCallback(() => {
    const closed = sharing;
    setSharing(null);
    if (!closed) return;
    // Background refresh: the list stays on screen; focus moves once it settles.
    void loadTicketList().then((next) => {
      setState((prev) => refreshedState(prev, next));
      setFocusId(closed.id);
    });
  }, [sharing]);

  useEffect(() => {
    if (!focusId || sharing) return;
    focusAfterShare(focusId);
    setFocusId(null);
  }, [focusId, sharing, state]);

  const shared = sharing && state.kind === "list" ? state.tickets.find((t) => t.id === sharing.id) ?? null : null;
  const sharedLine = shared
    ? groupTickets(state.kind === "list" ? state.tickets : []).flatMap((s) => s.cards).find((c) => c.ticket.id === shared.id)?.seatLine ?? ""
    : "";
```

4. Render:

```tsx
  return (
    <>
      <TicketListView
        state={state}
        onRetry={retry}
        onLogIn={logIn}
        onLogOut={() => {
          void logOut();
        }}
        onShare={openShare}
      />
      {sharing && shared ? (
        <ShareSeatDialog key={shared.id} ticket={shared} seatLine={sharedLine} mode={sharing.mode} onClose={closeShare} />
      ) : null}
    </>
  );
```

- [ ] **Step 5: Run everything**

Run: `npm test` → exit 0.
Run: `npx tsc --noEmit` → exit 0.
Run: `npx eslint --no-eslintrc -c .eslintrc.json src` → exit 0.

- [ ] **Step 6: Commit**

```bash
git add "src/app/(public)/account/tickets" src/__tests__/account/shareSeatDialog.test.tsx
git commit -m "feat(account): Share and Manage link open the share pop-up on My tickets"
```

---

### Task 7: Build and browser check

- [ ] **Step 1: Production build** (no dev server may be running from this worktree)

Run (Bash): `( set -a; . ../../../.env.local >/dev/null 2>&1; set +a; npm run build )`
Expected: exit 0.

- [ ] **Step 2: Browser check on the local dev server (dev DB)**

Start the worktree's dev server from `.claude/launch.json` (port 3005, `--env-file` pointing at the main checkout's `.env.local`), on a tenant host with ticket protection, signed in as a test buyer that has tickets. Check, with screenshots:
- desktop width: 3 columns; 768px: 2; 375px: 1; no horizontal scroll;
- pictures load (tier image, else event image, else logo, else green panel);
- Share opens the pop-up with a link ready; × and Escape do nothing while it is making the link; closing shows "Share link sent" without a loading flash, and focus lands on that card's Manage link;
- Manage link → Cancel link → close → the card shows Share again;
- the icon row: Telegram (and More if the browser has `navigator.share`); on the 375px phone emulation, Messenger and Viber appear;
- console: no errors.

Stop the dev server afterwards. Record what was and wasn't checked (a real phone opening the apps is a staging check for the owner).

- [ ] **Step 3: Nothing to commit unless a fix was needed** (a fix goes back through the owning task's tests first).
