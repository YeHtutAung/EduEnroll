# Tenant header: Log in / My tickets, with a log-in pop-up — design

**Status:** approved by the owner in chat, 2026-11-29. Builds on the account-bound tickets design (`2026-11-20-account-bound-tickets-design.md`), Plans 2–4.

## Problem

A buyer of a protected (account-bound) event has no way back to their tickets from the tenant's site. Nothing on the event page (`/enroll/<slug>`), the checkout or the shared header links to `/account` or `/account/tickets`. The only ways in are the confirmation email's "Open My Tickets" link, the `/account` page (which they must know to type), and the claim page for a friend. Signing in also means leaving the page for `/account` and coming back.

Found by the owner on staging, 2026-11-29, on Brave's protected event `plan-2026`.

## Reference

eventickat.com (looked at 2026-11-29, signed out only): every page carries the same header with search, "Let's Get Started!" and **Log in**; Log in opens a small pop-up on the current page (Email → Continue); their help centre says bought tickets are under **My Tickets** after logging in. We copy the header + pop-up pattern, not their ticket transfer (they send PDFs around, which is what account-bound tickets exist to stop).

## Decisions (owner, 2026-11-29)

1. **Header + pop-up.** A header control on every tenant page; signing in happens in a pop-up on the current page.
2. **Only on tenants that use protection.** The control shows only when the tenant has at least one intake with `ticket_protection = true`, now or in the past. Other tenants' headers don't change, so nobody signs in to an empty My Tickets (guest orders are not in it).
3. **Out of scope:** share / claim / give back, the My Tickets list and live-QR pages (beyond gaining the header control), and guest orders in My Tickets.

## Design

### 1. Where

`src/app/(public)/layout.tsx` already renders one header on every public page of a tenant host, including `/enroll/<slug>`, `/enroll/form`, the checkout and payment pages, `/account`, `/account/tickets` and `/t/claim` (checked on staging: the event page and My Tickets both render it). The control goes on the right of that header. One change covers every page.

### 2. Which tenants (server)

The layout already reads the tenant by subdomain (`name, logo_url, org_type`); it adds `id` to that select. It then asks:

```sql
select 1 from intakes where tenant_id = $tenant_id and ticket_protection = true limit 1
```

through the admin client (as the GTM read and `tenantHasLiveProtectedEvent` already do), and passes `showAccount: boolean` to the control. A read error or no tenant → `false`: the header stays as it is today and `/account` still works by URL. This is a separate query, like the GTM read, so a failure can't break the header.

### 3. The header control (client)

New client component `TenantAccountMenu` (`src/components/tenant/TenantAccountMenu.tsx`), rendered only when `showAccount` is true. On mount it calls the existing `GET /api/account/profile` (no new route), `cache: "no-store"`:

| Profile answer | Shows |
|---|---|
| 200 with an email | **My tickets** (link to `/account/tickets`) and a menu with the email and **Log out** |
| 401 | **Log in** button → opens the pop-up |
| 403 (a staff session on this host) | nothing; the control never signs a staff session out (it is their admin session) |
| 503, network error, anything else | **Log in** button; the pop-up reports its own errors |

While the answer is pending the control renders a fixed-width placeholder, so the header doesn't jump.

**Log out** runs the existing `signOutLocal` (`src/app/(public)/account/signOutLocal.ts`, local scope, expires the cookies if `/logout` fails), then reloads the page.

Text is bilingual like the rest of the buyer pages (`Log in / အကောင့်ဝင်ရန်`, `My tickets / ကျွန်ုပ်၏ လက်မှတ်များ`, `Log out / ထွက်ရန်`); new Myanmar strings are marked NEEDS NATIVE REVIEW.

### 4. The log-in pop-up

**One dialog per page, shared through a provider.** A client `AccountDialogProvider` (`src/components/tenant/AccountDialog.tsx`) wraps the layout's whole body, the `<header>` and the `<main>` together (they are siblings in `layout.tsx`, so wrapping only `<main>` would leave the header control outside it), on every tenant host, whether or not `showAccount` is true (so a protected event's gate can still open it if the protection read failed). It owns the single dialog and exposes `useAccountDialog(): { open(): void } | null`. The header control and the gate cards both call `open()`. Outside the provider the hook returns `null`, and callers fall back to their link.

The dialog is a modal (`role="dialog"`, `aria-modal`, focus moved in and returned on close) that renders the **existing** sign-in flow: `AccountSignIn` gains a `mode: "page" | "dialog"` prop (default `"page"`, so `/account` is unchanged). **The `AccountSignIn` instance is mounted when the dialog opens and unmounted when it closes**, so each open boots fresh (its `bootOnce` and other refs are per instance).

In dialog mode:
- the flow and its text are the same as `/account`: email → 6-digit code, or **Continue with Google**; the in-app-browser note for Google stays;
- the boot step **does not read the host page's URL**: no `?next=`, no `?notice=`, and no URL rewrite. It always starts with the profile load (`initialAccount(null)`);
- `next` (used only for Google) is the current page, path + query, through `safeNext()`;
- **reload on reaching the signed-in state.** Dialog mode gets an `onSignedIn` callback, and the component calls it whenever its state becomes `signedIn`, by any path, including a 200 on the profile load when the dialog opens. The callback reloads the current page (`window.location.reload()`). This doesn't hang off the `goNext` effect, which `signedIn()` emits only when `next !== "/account"` (`accountFlow.ts:116-121`), so a reload still happens on `/account` itself or when `safeNext()` falls back. In dialog mode the `goNext` effect is ignored. A full reload lets the header and the gate re-check the session the normal way, and nothing carries across a soft navigation;
- **closing while busy.** Esc and the close button are disabled from the moment a code is submitted until the flow settles (signed in, an error notice, or back to the email step), so the profile POST that creates a first-time buyer's profile can't be cut off by an unmount. If the dialog closes at any point after a code was verified (a session may exist), closing reloads the page instead of just hiding the dialog;
- **Google** leaves the page and returns through `/auth/callback` with `next` = the current page (existing `googleRedirectTo(origin, next)`), so on success the buyer comes back to where they were. A very long current page address can exceed `safeNext()`'s length limit; then Google returns to `/account` instead (the existing `safeNext()` rule). **Failures and retries keep `next` (2026-12-22, was a known limitation):** `/auth/callback` now sends `/account?notice=…&next=…` for `google_failed`, `retry_profile` and `sign_in_again` when the `safeNext()`-checked `next` isn't `/account`, so `/account`'s `bootPlan` resumes the checkout or `/t/claim` page after a successful automatic profile retry or the next sign-in. `staff` and `deleting` never carry `next`: that identity can't be a buyer here, and a checkout or seat claim isn't silently resumed under whichever other account the buyer signs in with next;
- if the profile load on open answers 403 (staff), the dialog shows the existing staff screen and its existing rules (a password session is never signed out from here).

### 5. Buying a protected event

`ProtectedGate`'s **signed-out** card ("Sign in to continue") gets an optional `onSignIn` handler. The three pages that render the gate pass `useAccountDialog()?.open`: `src/app/(public)/enroll/form/page.tsx`, `src/app/(public)/enroll/[slug]/checkout/page.tsx` and `src/app/(public)/enroll/[slug]/checkout/new/page.tsx`. When a handler is given, the card's link calls `preventDefault()` and opens the dialog. When it isn't (no provider), the link works as today. The card always keeps its `href` to `/account?next=…`, so it still works without JavaScript. After signing in, the reload shows the form with the account email filled in and read-only (existing behaviour).

### 6. Security notes

- No new API route and no new data exposure: the control reads the same profile route the gate already reads, and the server stays the control for orders (`POST /api/public/enroll`).
- Tag scripts: the pop-up runs on tenant pages, where tenant tags may run once no protected event is live (decision 8). That is the same exposure `/account` already has (same host, same layout), so nothing changes; while a protected event is live, tags are off on the host anyway.
- The staff case never calls sign-out, so a staff member browsing their own tenant's site keeps their admin session.

## Error handling

- Protection read fails → no control (header as today).
- Profile read fails → **Log in** button; the pop-up's own load step shows "Something went wrong / try again" as `/account` does.
- Dialog chunk fails to load → the gate's link still goes to `/account?next=…`.
- Protection read fails on a protected event's page → no header control, but the provider is still mounted, so the gate card still opens the dialog.

## Testing

- **Unit (vitest, node):**
  - the control's state from each profile answer (200, 401, 403, 503, network error), and `showAccount` false renders nothing;
  - the layout's protection check maps rows / no rows / error to true / false / false;
  - in dialog mode, `AccountSignIn`:
    - calls `onSignedIn` on reaching `signedIn` by each path (code then profile POST, and the profile load on open), including when the current page is `/account`;
    - ignores `goNext`;
    - never reads or rewrites the host URL;
    - blocks dismissal while a code or profile request is in flight;
    - reloads on close after a verify;
  - a second open boots fresh;
  - the gate card calls `onSignIn` (with `preventDefault`) when given, falls back to the link when not, and keeps its `href`;
  - `useAccountDialog()` returns `null` outside the provider;
  - inside the layout, both the header control and a gate card get a non-null `useAccountDialog()`.
- **Unchanged:** existing `/account`, `accountFlow`, gate and checkout tests still pass.
- **Staging (owner, Brave `plan-2026`):** signed out → header shows Log in; sign in with a code in the pop-up → page stays, header shows My tickets; My tickets opens the list; Log out → Log in again; Google from the pop-up returns to the event page; the Brave admin window shows no control; a tenant with no protected event (e.g. `tmf`) shows no change.

## Rollout

Feature branch from `dev` → PR into `dev` → promote to `staging` → owner's staging check. No migration. Production: nothing while the release freeze holds.
