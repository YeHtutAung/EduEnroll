# Buyer account UI redesign — design

**Status:** approved by the owner in chat, 2026-11-29, after testing the header Log in / My tickets on staging (#509, #510). Builds on `2026-11-29-tenant-header-login-design.md`.

## Why

The owner tested the full flow on staging (Brave, `plan-2026`) and found the UI weak:

- the bilingual button labels are cluttered;
- the "Smartphone required" banner isn't needed;
- the header button and the "Continue with Google" button look poor;
- after logging in, a buyer wants to see their tickets first;
- the My tickets list is hard to read. Two orders both show "Ticket 1", and nothing says which order a ticket belongs to.

## Decisions (owner, 2026-11-29)

1. **English only** on every buyer account screen.
2. **Remove the "Smartphone required" notice everywhere.**
3. **Where you land after logging in:**
   - from the header → **My tickets**;
   - from the "Sign in to continue" card while buying → stay on the form;
   - `/account` with no `?next=` → My tickets.
4. **My tickets uses layout 3A**, grouped by event, then by order.
5. Header and pop-up as in the approved mockup.

## Design

### 1. English only

Remove the Myanmar strings and their `font-myanmar` lines. The English text stays, lightly edited to the copy rules below. The `{ en, mm }` copy objects become plain strings. Shared helpers `Text`, `Inline` and `Bilingual` in `TicketList.tsx` are removed or reduced to English once no caller needs Myanmar.

Files:

| File | What it covers |
|---|---|
| `src/app/(public)/account/AccountSignIn.tsx` | `/account` and the log-in pop-up |
| `src/app/(public)/account/tickets/TicketList.tsx` | My tickets |
| `src/app/(public)/account/tickets/[id]/LiveTicket.tsx` | the ticket/QR page |
| `src/app/(public)/account/tickets/[id]/SeatSharing.tsx` | the share controls; includes the share message text sent through Telegram, Viber, Messenger and the share sheet |
| `src/app/(public)/t/claim/ClaimSeat.tsx` | the claim page |
| `src/components/tenant/TenantAccountMenu.tsx` | the header control |
| `src/components/enroll/ProtectedGate.tsx` | the "Sign in to continue" card, the staff message, the "couldn't check" message and the read-only account-email note |
| `src/components/enroll/OpenMyTickets.tsx` | the "Open My Tickets" box on the order success and payment pages |

Not changed: the event page, tier, form and checkout layouts (apart from §2), `WalkInNotice`, and emails.

Copy rules: sentence case, verb-first buttons, no "please", short errors that say what to do.

### 2. Remove the smartphone notice

Delete every `<ProtectedNotice … />` and its import from:
- `src/app/(public)/enroll/[slug]/page.tsx`
- `src/app/(public)/enroll/[slug]/tickets/page.tsx`
- `src/app/(public)/enroll/form/page.tsx` (two places)
- `src/app/(public)/enroll/[slug]/checkout/page.tsx` (two places)
- `src/app/(public)/enroll/[slug]/checkout/new/page.tsx`

Then delete `src/components/enroll/ProtectedNotice.tsx`. Its tests live inside the shared `src/__tests__/enrollment/protectedGate.test.tsx` (import, plus a `describe` block): delete only those parts, not the file. Nothing else uses it.

### 3. Header control

`AccountMenuView` restyled per mockup 1:
- **Signed out:** a pill button (rounded-full, hairline border, white) with a user icon and **Log in**.
- **Signed in:** a **My tickets** link with a ticket icon, then a round button showing the first letter of the email. It opens the existing menu, which shows the email and **Log out**. The `aria-label` "Account" stays.
- **Loading placeholder and staff case:** unchanged.

Icons are inline SVGs: the repo has no icon font. Keep them small (16 px), with `aria-hidden`.

### 4. Log-in pop-up and `/account`

The sign-in email step in `AccountSignIn`, the same view for the page and the pop-up, per mockup 2:
- **Title:** "Log in". **Subtitle:** "See and manage your tickets." This replaces "My account" / "Sign in with your email".
- **Continue with Google** comes first: full width, white, hairline border, the Google "G" mark as inline SVG on the left, one line of text.
- Then an "or" divider, the **Email** field (placeholder `name@example.com`) and a primary **Email me a code** button.
- The code step, errors and other steps keep their behaviour; only the copy (§1) and spacing change. The in-app-browser note for Google stays, in English.

### 5. Where you land after logging in

**The pop-up gets a destination.** `useAccountDialog().open(options?)` takes `{ after?: "tickets" | "stay" }`, default `"stay"`:
- The **header** calls `open({ after: "tickets" })`.
- The **gate card** calls `open()`, which means stay.
- With `"tickets"`:
  - on reaching signed-in, the dialog goes to `/account/tickets` (`window.location.assign`) instead of reloading;
  - the Google `next` passed to `AccountSignIn` is `/account/tickets` instead of the current page.
- With `"stay"`, behaviour is unchanged (reload in place; Google returns to the current page).

**`/account` with no `?next=`.** In page mode, `bootPlan` uses `/account/tickets` as `next` when the URL has no `?next=` (or `safeNext` falls back). So:
- after an email code, `signedIn()` emits `goNext` to `/account/tickets`;
- a buyer already signed in who opens `/account` is sent on to My tickets;
- Google from `/account` returns to My tickets.

**Page-mode `goNext` becomes a full page load.** `AccountSignIn`'s `goNext` effect in page mode uses `window.location.assign(effect.to)` instead of `router.replace`. The header control checks the session once, on mount. A soft navigation from `/account` to `/account/tickets` would therefore leave the header in its stale signed-out state, showing **Log in** to a signed-in buyer. A full load re-checks. Every `goNext` target already passed `safeNext()`, so it's a same-origin path.

**Consequence:** the `/account` signed-in screen (email, My tickets, Sign out) is normally not reached. It stays in the code unchanged, apart from English copy, because an explicit `/account?next=/account` still lands on it.

**Remove** My tickets' "My account" link, which would now bounce straight back. **Add** a **Log out** text button at the bottom of My tickets in its place. It runs the same `signOutLocal`, then loads `/account`. This keeps a way to sign out on hosts where the header control isn't shown: no tenant slug, or a failed protection read.

`/auth/callback`'s own default stays `/account` (`safeNext`'s `DEFAULT_NEXT` is unchanged). `/account` then forwards to My tickets.

### 6. My tickets, layout 3A

**API.** `GET /api/me/tickets` adds two read-only fields to each `AccountTicket`:
- `orderRef: string`, from `enrollments.enrollment_ref`, **on the order's own rows only** (role leader). A holder row gets `""` and is labelled "Shared with you": the reference opens the order's details elsewhere, so it must never reach someone who only holds a seat (Codex P1 on #511). The column is non-null and the join is `enrollments!inner`; if it is somehow empty, the row is grouped under its own order with the line "Order";
- `eventImageUrl: string | null`, from `intakes.hero_image_url`.

Both come in the existing select. No other query, and no migration.

**View.** Heading **Your tickets**. Tickets are grouped by event (`eventId`, existing order), then by order (`orderRef`, in API order). Per event, one card:
- **Head:** the event image, 56 px rounded thumbnail, or a neutral block when there's none; then the event name and the date (existing `eventDateLabel`).
- **Per order:** a small muted line "Order {orderRef} · {n} ticket(s)". `n` is the number of rows listed under that order, in any role.
- **Per ticket:** a row with the tier (bold) and a seat line, plus the attendee name if set. On the right, one status chip, then a **View ticket** button linking to `/account/tickets/{id}`.
- **The seat line:** seat numbers restart in each tier (class) of an order, because `seat_no` is unique per `(enrollment_id, class_id, seat_no)`.
  - A **leader** row reads "Ticket {seatNo} of {m}", where `m` counts the leader rows with the same `orderRef` **and** tier.
  - A **holder** row reads "Ticket {seatNo}". It only sees its own seat, so it has no total. This also covers an order that holds both roles after an order move.

**Status chip, first match wins:**

| Condition | Chip | View ticket |
|---|---|---|
| `status === "void"` | **Cancelled**, neutral | no |
| `sharedWith` set | **With {sharedWith}**, neutral | no |
| `role === "holder"` | **From {leaderEmail}**, accent | yes |
| `linkOpen` | **Share link sent**, warning | yes |
| otherwise | **Ready**, success | yes |

"Phone linked" is no longer shown. **Empty, signed-out and error states** keep their behaviour, with English copy. The signed-out state's sign-in button opens the pop-up with `after: "tickets"` when a provider is present, else it falls back to the link.

### 7. Styling

- Use the existing Tailwind palette; the brand green `#1a6b3c` stays the primary colour.
- Chips are rounded-full, `text-xs`, with tinted backgrounds:
  - success green-50/green-800;
  - warning amber-50/amber-800;
  - accent blue-50/blue-800;
  - neutral gray-100/gray-700.
- No new dependencies.

## Out of scope

- how the ticket/QR page and sharing behave (only their copy changes);
- event, tier, form and checkout layout beyond removing the notice;
- emails;
- `/auth/callback`'s failure paths, still the known limitation from the previous spec.

## Testing

**Unit tests (vitest, node):**
- **No Myanmar text:** renders of `AccountView` (each step), `TicketListView`, `AccountMenuView` and `ProtectedGate` contain no Myanmar characters (`/[က-႟]/`). The same source check covers `LiveTicket`, `SeatSharing` and `ClaimSeat`.
- **No notice:** no source file under `src` imports `ProtectedNotice`.
- **Header view:** signed out renders "Log in" and a pill class; signed in renders a "My tickets" link and the initial.
- **Pop-up destination:** `open({ after: "tickets" })` makes signed-in go to `/account/tickets` and Google's `next` become `/account/tickets`; the default keeps reload and the current page. Pure helpers make this testable.
- **`bootPlan("page", "")`** gives `next` `/account/tickets`; an explicit safe `?next=` is kept.
- **API:** `orderRef` and `eventImageUrl` are mapped, including nulls.
- **Grouping:**
  - group by event, then order;
  - a mixed-tier order (2 VIP + 3 GA) reads "Ticket 1 of 2" … and "Ticket 1 of 3" …;
  - a holder reads "Ticket n";
  - an order with both roles counts all its rows on the order line;
  - the chip precedence from the table.
- **Full-load `goNext`:** page mode's `goNext` uses `window.location.assign`, checked by source.
- **My tickets Log out:** the list renders a **Log out** button and no "My account" link.
- **Updated tests:** existing tests that assert Myanmar text or the "My account" link are updated to the new copy.

**Staging check (owner, Brave):**
- the header pill, and log in from the header lands on My tickets;
- log in from the form's card stays on the form;
- Google from the header lands on My tickets;
- the My tickets layout with two orders;
- no smartphone notice on the event, tier, form or checkout pages;
- a phone check.

## Rollout

Feature branch from `dev` → PR into `dev` → promote to `staging` → owner's staging check. No migration. Production: nothing while the release freeze holds.
