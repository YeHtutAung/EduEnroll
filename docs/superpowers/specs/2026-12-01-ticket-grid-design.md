# My tickets as a ticket grid, with Share on the card

Date: 2026-12-01. Status: design approved by the owner in chat (grid, Share button, app icons).
Follows the buyer UI redesign (spec 2026-11-29, #511), which the owner tested on staging and found
too plain: no ticket image and a list layout.

## 1. Goal

`/account/tickets` shows each ticket as a card in a grid, with the ticket type's own picture, a
status chip, a ticket-stub tear-off line, and buttons to Share and View the ticket. Sharing opens
in a pop-up on the same page. The share pop-up's app buttons get the apps' own icons.

Out of scope: the ticket page `/account/tickets/[id]` layout, the claim page, give-back from the
list, any sharing rule, any migration.

## 2. Data: `GET /api/me/tickets`

One new field per ticket, no migration (both columns exist):

- `imageUrl: string | null` — the ticket's picture: `classes.image_url` (the tier image buyers
  see when they buy), else `intakes.hero_image_url`, else the tenant's `tenants.logo_url`, else
  null. The select adds `classes(event_date, end_time, image_url)`. The logo is one extra read
  (`tenants.select("logo_url").eq("id", tenantId).maybeSingle()`), done only when some ticket
  has neither image; a failed logo read is not an error (logo treated as null, logged as a code).
- `eventImageUrl` stays (hero image only).

These images are already public on the event pages, so a holder may receive them. Nothing else in
the response changes; the `orderRef` rule (leader rows only) stays.

## 3. Grouping and order (`ticketGroups.ts`)

- Events keep the API order (event date, then event). Each event becomes a section with
  `{ eventId, eventName, dates, imageUrl, past, cards }`. The section image is the event's
  `eventImageUrl`, else the first card's `imageUrl`.
- One event can have tiers on different days (Sky Festival's day tiers), so the section's dates
  run from the earliest `eventDate` to the latest `endDate ?? eventDate` across its cards
  (`eventDateLabel(first, last)`), not from the first card alone.
- Cards keep the API order inside an event (order ref, tier, seat). The order grouping lines go
  away; each card carries its order ref instead. `seatLine` is unchanged ("Ticket n of N" for a
  leader; "Ticket n" for a holder). N counts the leader rows with the same key
  `(eventId, orderRef, tier)`; a row with an empty order ref is keyed on its own ticket id, so it
  is "Ticket n of 1", as today.
- `past`: the event's latest day across all its cards (`endDate ?? eventDate`, date part) is
  before today's date in Asia/Yangon. An event with one day still ahead is upcoming. `groupTickets(tickets, now)` takes `now` (ms) so tests pin it. An event with no date
  is not past.
- The page shows upcoming sections first, then a "Past events" heading and the past sections.
  Both keep the API order.

## 4. The card

A card per ticket, in a grid: 1 column under 640px, 2 columns from 640px, 3 from 1024px. The grid
fills the `(public)` layout's `<main>`, which is already `max-w-4xl` (896px), so 3 columns are
about 280px each; the layout is not changed. The list's container drops its `max-w-md`; the
signed-out, loading, error and empty states stay `max-w-md` cards.

Top to bottom:

1. **Image**, 4:3, `object-cover`, with the status chip over its top-left corner. No image: a
   panel in the tenant green (`#1a6b3c` at low opacity) with a ticket icon. Cards that can't be
   viewed (cancelled, shared away) show the image in greyscale and their text muted.
2. **Body**: tier name (bold), the seat line, then the attendee name if there is one.
3. **Tear-off line**: a dashed rule with a half-circle notch cut at each side (the notches take
   the page background colour).
4. **Footer**: the order ref in small muted text (leader rows), or "Shared with you" (holder
   rows); then the buttons.

Chips are unchanged (`ticketChip`): Cancelled, With x, From x, Share link sent, Ready.

Buttons:

- **View ticket**: when `chip.canView`, as today (`/account/tickets/<id>`). The whole card is not
  a link (it holds a second button); View ticket is the link.
- **Share**: when `role === "leader" && canShare && !linkOpen`.
- **Manage link**: when `role === "leader" && canShare && linkOpen`.
- Neither on holder rows, seats shared away, cancelled tickets, or seats whose sharing has closed
  (the API's `canShare` is already false then).
- Cards with no button (shared away, cancelled) show a short muted line instead: "Shared away" or
  "Cancelled".

## 5. The share pop-up

Tapping Share or Manage link opens a modal on `/account/tickets`, in a new
`ShareSeatDialog.tsx` beside `TicketList.tsx`. It copies the log-in dialog's mechanics
(`AccountDialog.tsx` is left unchanged, since it is wired to log-in only): backdrop click with the
mousedown guard, Escape and × close it, Tab is trapped in the panel, the body does not scroll
behind it, focus goes to the panel on open. Unlike the log-in dialog it does not restore focus
itself on close: the list does that (below). The panel is `role="dialog"`, `aria-modal="true"`,
`aria-labelledby` the heading. Inside: the "Share this seat" heading, the tier and seat line, then
the existing `SeatSharing` component for that ticket. No new sharing code and no new request:

- **Share** opens it with `autoShare`: `SeatSharing` calls its existing `share()` request once on
  mount, so the link is ready without a second tap. (A share request was the next thing the buyer
  would tap anyway; it replaces an earlier link exactly as the button does today.)
- **Manage link** opens it without `autoShare`: it shows "Link sent", Cancel link, and the button
  for a new link, as the ticket page does.
- The pop-up can't be closed while a request is in flight (`busy`): ×, Escape and the backdrop do
  nothing until it settles, as the log-in dialog does with `canDismiss`. `SeatSharing` reports its
  busy state through a new optional `onBusyChange?: (busy: boolean) => void`.
  So that a stalled request can't trap the buyer, the pop-up's requests time out after 15 seconds
  (`AbortSignal.timeout`) and settle to the existing "Something went wrong. Try again." error. A
  share that timed out may still have made a link on the server; the refresh on close then shows
  "Share link sent", which is correct. The ticket page keeps its current requests with no timeout.
- Closing the pop-up refreshes the list in the background: the same fetch, but the current list
  stays on screen (no loading state) and is swapped when the answer arrives; a failed refresh keeps
  the old list. Only after the refresh has settled (new list rendered, or old list kept) does the
  list move focus, by ticket id: to that card's Share or Manage link button, found by ticket id;
  if the card no longer has one, to the card's View ticket link, else to the "Your tickets"
  heading (`tabIndex={-1}`).
- The share URL lives only in the pop-up's React state and is gone when it closes, as on the
  ticket page. Opening the pop-up changes no URL, query string or storage.

`SeatSharing` gains three optional props, all with today's behaviour as the default, so the ticket
page is unchanged:

- `autoShare?: boolean` (default false). On mount it runs `share()` once when
  `shouldAutoShare(autoShare, ticket, alreadyRan)` is true, where
  `shouldAutoShare = (autoShare, t, ran) => autoShare && !ran && t.role === "leader" && t.canShare && !t.linkOpen && t.status === "valid"`.
  A `useRef` holds `alreadyRan`, so React 18's strict-mode remount sends one request.
- `onBusyChange?` as above.
- `requestTimeoutMs?: number` (default none). `sharingRequests` takes it as an optional fourth
  argument and passes `signal: AbortSignal.timeout(ms)` to each fetch when set; an abort lands in
  the existing `catch` (generic error). The pop-up passes 15000.
- `shareLabel?: string`, the primary button's text (default "Share this seat"). The pop-up passes
  "Make a new link", so the button never repeats the pop-up's heading.

## 6. App icons in the share panel

`ShareToApps` (used by the pop-up and the ticket page) changes from text buttons to a row of round
icon buttons with the app name under each:

- **Messenger** (#0084FF), **Viber** (#7360F2): phones only, as today.
- **Telegram** (#26A5E4): every device, new tab, `noopener noreferrer`, as today.
- **More** (three dots, grey): the system share sheet, only where `navigator.share` exists. It
  replaces the "Share…" button.
- Messenger and Viber stay `<a>` links, Telegram an `<a>` with `target="_blank"`, More a
  `<button type="button">`.
- The hrefs are unchanged (`shareTargets`).

The logos are inline SVG paths from Simple Icons (CC0), white on the brand colour, in a new
`brandIcons.tsx`. Nothing loads from another site. Every icon button has the app name as visible
text, so it needs no extra label; every SVG has `aria-hidden="true"` and `focusable="false"`.
**Copy** gains a copy icon (also `aria-hidden`).

## 7. Wording (English only)

"Your tickets"; "{n} tickets · {m} events" summary under the heading ("1 ticket", "1 event");
"Past events"; "Share"; "Manage link"; "Share this seat" (pop-up heading); "Shared with you";
"Shared away"; "Cancelled"; "More". Others unchanged.

## 8. Testing

Node env, no DOM (as today):

- API: `imageUrl` fallback order (tier, hero, logo, null); the logo read happens only when needed;
  a failed logo read still returns 200; a holder row still has `orderRef: ""`.
- `groupTickets`: sections, section image fallback, `past` around midnight Yangon, no-date events
  not past, card order kept, seat lines unchanged.
- `TicketListView` takes `now?: number` (passed to `groupTickets`) and
  `onShare?: (ticketId: string, mode: "share" | "manage") => void`, so the view renders without
  the stateful default export and tests pin the date. Static render: a card has the image (or the icon panel), chip, seat line, order
  ref; Share / Manage link / no button per the rules in §4; "Past events" heading only when there
  are past events; holder card shows "Shared with you" and no Share.
- `SeatSharingView`: Telegram always, Messenger and Viber on phones, More only with a share sheet;
  each is an icon button with its name; no "Share…" text. The existing "Share…" tests in
  `SeatSharing.test.tsx` are rewritten for "More" (an intended change, not a regression).
  `shareLabel` replaces the primary button text; without it the text is "Share this seat".
- `shouldAutoShare`: every branch (off, already ran, holder, can't share, link open, void).
- The list refresh: a pure `refreshedState(prev, result)` keeps the previous list when the
  refresh fails and swaps it when it succeeds.
- Manual on staging: grid on desktop and phone, Share opens the pop-up with a link ready, closing
  it shows "Share link sent", Manage link cancels, icons open the apps on a phone.
