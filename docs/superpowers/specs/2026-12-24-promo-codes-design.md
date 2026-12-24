# Promo codes: design

- **Date:** 2026-12-24
- **Status:** design approved by the owner on 2026-12-24; this written spec revised after Codex review, awaits owner review
- **Base:** `dev` at `31a66fd1`

## 1. Goal

Each tenant's owner creates promo codes in their own admin portal. A buyer enters
a code before paying and the ticket price goes down. A code works only on orders
of the tenant that created it.

### In the first version

- Percentage or fixed-amount discounts
- A code for all of the tenant's events, or for one event
- Start and end date, a limit on total uses, and pause
- Results per code: uses, paid orders, sales, discount given

### Not in the first version

- 100% off (free) orders
- Bulk generation of single-use codes (a code limited to 1 use already works)
- Limits per buyer
- Codes for selected ticket types
- More than one code on an order
- Promo code entry in the mobile app or Messenger

## 2. Rules

| # | Rule |
|---|---|
| R1 | A code belongs to one tenant. Two tenants may both have `SKY10`. |
| R2 | Codes are stored in capitals and matched without regard to case or surrounding spaces. Allowed: 3–30 characters from `A–Z 0–9 - _`. |
| R3 | Percentage codes are whole numbers from 1 to 99. Fixed codes are a whole amount in the tenant's currency. |
| R4 | The discount applies to eligible tickets only. For a one-event code, that means the order's tickets for that event. |
| R5 | A percentage discount is rounded down to a whole currency unit. |
| R6 | The discount must be above 0 and below the eligible ticket subtotal. Otherwise the code is refused; it is never reduced to fit. |
| R7 | The platform fee is the same with or without a code. The tenant pays for the discount, not KuuNyi. |
| R8 | One code per order. Applying another code replaces the first. |
| R9 | A code can be applied, changed or removed only before payment starts (§5). |
| R10 | Dates, pause and the use limit are checked when the code is applied. An order that already holds a discount keeps it, even if the code then ends or is paused. One exception: if the ticket price is edited before payment starts, the buyer must apply the code again (§5). |
| R11 | An order holds one use until it is rejected, which includes automatic expiry. Rejection is already final in the database, so the use can be given back safely. |
| R12 | Archived internal test orders do not count as uses or sales. |
| R13 | Once a code has ever been applied, its text, discount, event and start date are locked. Its end date, use limit and pause can still change. A code can be deleted only if it was never applied. |
| R14 | Once payment starts, the order's whole price is fixed: tickets, discount and platform fee. Later edits to ticket prices or fee settings do not change it. This applies to every order created after promo codes are turned on (§10), with or without a code. Older orders behave as they do today. |
| R15 | Only the owner can create, edit, pause or delete codes. Staff can view them. |

## 3. Approach

The app creates the order, and reserves its seats, before the payment step. The
code is applied to that **existing order** and the discount is saved with it.

Rejected alternatives:

- **Apply the code while creating the order.** This changes `submit_enrollment`
  and `submit_cart_enrollment`, which own seat reservation, priority links and
  idempotency. More risk for no benefit to the buyer.
- **Lower the saved ticket prices.** Orders for a single ticket type do not save
  a price; they read `classes.fee_amount`. It would also lose the original price
  and the reason for the reduction.

## 4. Data

One migration adds the following.

### `promo_codes`

| Column | Notes |
|---|---|
| `id`, `tenant_id` | `UNIQUE (id, tenant_id)` for the tenant-safe foreign key |
| `code` | `UNIQUE (tenant_id, code)`, format check from R2 |
| `discount_type` | `percent` or `fixed` |
| `discount_value` | integer; 1–99 for `percent`, above 0 for `fixed` |
| `intake_id` | null means all events; `(intake_id, tenant_id)` references `intakes` |
| `starts_at`, `ends_at` | both optional; the end must be after the start |
| `max_uses` | null means unlimited; otherwise at least 1 |
| `is_active` | pause switch |
| `first_applied_at` | set the first time the code is applied; never cleared |
| `created_by`, `created_at`, `updated_at` | |

Deleting an event deletes its unused codes. It must never turn a one-event code
into an all-events code, so `ON DELETE SET NULL` is not allowed here. An event
with orders already cannot be deleted.

`first_applied_at` is what R13 checks. Redemptions can't be used for that: they
are deleted when a buyer removes or replaces a code, or when an order is deleted.

### `promo_redemptions`

One row per order that holds a discount.

| Column | Notes |
|---|---|
| `enrollment_id` | unique, deleted with the order |
| `promo_code_id`, `tenant_id` | see tenant isolation below |
| `code`, `discount_type`, `discount_value` | copy taken when applied |
| `ticket_subtotal` | whole order before the discount |
| `discount_amount` | whole currency units, above 0 and below `ticket_subtotal` |
| `applied_at` | |

**Tenant isolation:** both `(promo_code_id, tenant_id)` and
`(enrollment_id, tenant_id)` are composite foreign keys. The database therefore
refuses to link one tenant's code to another tenant's order, even if application
code is wrong. `enrollments` gets a `UNIQUE (id, tenant_id)` constraint for this.

The foreign key to `promo_codes` uses `NO ACTION`, which protects used codes and
still lets a whole-tenant delete cascade.

### `promo_redemption_lines`

`(redemption_id, class_id, discount_amount)`: how the discount is split across
ticket types, for sales reports. The split is in proportion to each eligible
line's price. Units left over from rounding go to the largest remainders, then by
`class_id`. The lines always add up to `discount_amount`.

### Price snapshot on `enrollments`

| Column | Notes |
|---|---|
| `price_locked_at` | set when payment first starts; null means the code can still change |
| `locked_ticket_subtotal` | before the discount |
| `locked_discount` | 0 without a code |
| `locked_platform_fee` | |

The four are set together, once, by `lock_order_price`. A trigger refuses any
later change. The amount to pay is always
`locked_ticket_subtotal − locked_discount + locked_platform_fee`.

### `promo_settings`

One row for the whole platform, with `enabled_at`. Null, the default, means promo
codes and price locking are off. Only `service_role` can read or write it. See §10 for why it is a
time and not a yes/no switch.

### Access

- Row-level security is on for all new tables. The tenant's owner and staff can
  read their own tenant's rows. Buyers and anonymous users have no access.
- Only the owner can write `promo_codes`, and only for their own tenant.
- Nobody writes redemptions directly; only the functions in §5 do.
- A trigger on `promo_codes` enforces R13 from `first_applied_at`, so it does not
  depend on the screen. Owners can't write `first_applied_at`.

## 5. Applying a code and locking the price

Three database functions, callable only by `service_role`. Each takes the tenant
ID resolved by the server from the request's host, never from the request body.
Each locks the order row first, and `apply_promo_code` then locks the code row.
That fixed order prevents deadlocks.

### `apply_promo_code(enrollment, tenant, code)`

1. Lock the order. It must belong to the tenant and be `pending_payment`.
2. Refuse if promo codes are off, or if the order was created before
   `promo_settings.enabled_at` (§10). Refuse if `price_locked_at` is set or any
   payment row exists.
3. Find the code by tenant and text, and lock its row.
4. Check pause, dates and event.
5. Count its uses: redemptions on orders that are not rejected or archived,
   leaving out this order. Refuse if the limit is reached.
6. Work out the discount and its split, then insert or replace the redemption.
   Set the code's `first_applied_at` if it is empty, in the same transaction.

Because step 3 locks the code row before step 5 counts, two buyers cannot both
take the last use. The count is read from orders each time, so there is no stored
counter to drift and expired orders give their use back with no extra code.

If a replacement code is refused, the order keeps its current code.

### `remove_promo_code(enrollment, tenant)`

Deletes the redemption. The order must be `pending_payment` and not locked, with
no payment row. This still works when promo codes are off or the code has ended.

### `lock_order_price(enrollment, tenant, subtotal, discount, fee, expected_total)`

Every payment route calls this **before** calling a provider or saving a payment.
The route works out the subtotal, discount and fee with the shared calculator (§6) and passes
them in. The platform fee is therefore still calculated in one place only. The
function locks the order row, then:

1. **Already locked:** ignore the figures passed in and return the saved
   snapshot. Retries, reused QRs and replacement Stripe attempts all get the
   original price, whichever provider they use.
2. **Not covered:** the order holds no code, and it was created before
   `enabled_at` or promo codes are off. Save nothing and return `not_covered`.
   The route carries on exactly as it does today.
3. **Covered, but a payment row exists without a snapshot:** this should be
   impossible, because every route locks first. Return an error, log it and start
   no payment.
4. If the discount passed in differs from the saved redemption, the code changed
   while the route was working. Return `quote_changed`.
5. If the subtotal differs from the redemption's `ticket_subtotal`, a ticket
   price was edited after the code was applied. Return `price_changed`. The page
   shows the new price and asks the buyer to apply the code again or remove it.
6. If `expected_total` was sent and differs from subtotal − discount + fee, return
   `quote_changed`.
7. Otherwise save the snapshot and return it.

An order that holds a code is always covered, even if promo codes are turned off
before the buyer pays.

When a snapshot is returned, the route charges it, never its own figures. The
function accepts `pending_payment` and `partial_payment` orders. For a part-paid
order the charge is still the remaining balance, worked out from the first
payment as today.

#### The buyer always agrees to the amount

The payment page sends the total it is showing (`expected_total`) with each
payment request. For a part-paid order, that is the remaining balance. The server
uses it only to compare, never as the amount to charge.

For an order not yet locked, step 6 compares it under the order's row lock. For an
order already locked, the route compares it with the amount it is about to
charge: the snapshot total, or the remaining balance. If either differs, the
route answers 409 with the new amounts. It saves no new snapshot and calls no provider. The page shows the
new total, and the buyer must press Pay again. The route never recalculates and
carries on by itself.

For a bank transfer the buyer may already have sent the money. The chosen receipt
stays selected and is sent when they confirm. Staff handle any difference with
the existing part-payment review.

A request without `expected_total`, for example from a page that was open during
the release, is accepted without this comparison.

The lock is needed because several routes call the provider first and save the
payment row afterwards. Without it, a code, ticket price or fee setting could
change between those two steps or before a retry, and two payable amounts could
exist for one order.

The lock stays even if the provider call fails, because a timed-out call may
still have created a payable QR. That buyer can retry payment at the same price
but can no longer change the code.

If the order, discount or fee settings can't be read, the route returns a
retryable error, saves no snapshot and starts no payment. Today an unreadable fee
setting charges no fee; that must not be frozen onto an order.

## 6. Amounts

`src/server/payments/platformFee.ts` remains the one place that works out totals:

```
total = ticket subtotal − discount + platform fee
```

`computeOrderTotal` and `resolveOrderTotal` take the discount and return
`ticketSubtotal`, `discount`, `platformFee` and `total`.

- The fee is calculated exactly as today, from the undiscounted order (R7).
- Once an order is locked, its snapshot is used everywhere: the charge, pages,
  emails, admin screens and reports. Current ticket prices and fee settings are
  used only for orders that are not locked.
- Orders that are not covered have no snapshot and keep today's behaviour,
  including how they are paid.
- `payments.amount` stays the full amount charged and `payments.platform_fee`
  stays the fee. No column is added to `payments`.

### Payment routes

All nine use the shared total: `abank`, `cbmmqr`, `hitpay`, `kbzpay`, `mmpay`,
`paypay`, `stripe`, `stripe/intent` and `upload` (bank transfer). Seven of them
add up ticket prices themselves today and then add the fee; that hand-written sum
is replaced by `total`.

- **MMPay and Stripe Checkout** receive line items that must add up to the
  amount. A discounted order sends one combined line,
  `Tickets (promo SKY10)`, plus the fee line. Undiscounted orders are
  unchanged, unless a price edit means the lines no longer add up to the locked
  amount; then they also use one combined line.
- **Part payments** need no new rule. The remaining balance already comes from
  the amount saved on the first payment, which includes the discount.
- **Bank transfer** locks the price when the receipt is uploaded.

### `displayTotals`

This function treats any payment below the ticket subtotal as a remaining
balance, not an order total. Every discounted order would match that test and
show the wrong amount. It must compare against `ticket subtotal − discount`, and
its fallback for rows with no recorded fee must use the same figure.

### Everywhere an amount is shown

| Area | Files | Change |
|---|---|---|
| Order and status APIs | `api/public/enrollment/[ref]`, `api/public/status` | Add `discount_amount`, `promo_code`, `price_locked`, `promo_available`. Existing fields keep their meaning; totals become net. |
| Buyer pages | checkout, checkout payment, success, payment page, receipt, status pages | Show the discount line |
| Confirmation email | `notifyEnrollmentConfirmed.ts`, `resend-email` | Show the discount line; total paid is net |
| Payment review | `verifyPayment.ts` | Use net amounts in messages |
| Payment notifications | `abank`, `hitpay`, `mmpay`, `paypay` webhooks; `abank`, `paypay` status routes | Use net amounts in messages |
| Messenger order status | `src/lib/messenger/responses.ts` | Use the net amount in the status reply; ticket price lists stay as they are |
| Admin | `api/admin/students`, `students/[id]`, `payments/pending` and their pages | Show code, discount and net amount |

## 7. Screens

### Admin: Promo codes

A new sidebar item, `/admin/promo-codes`.

- **List:** code, discount, event, dates, uses (`12 / 100`), and a status of
  Active, Scheduled, Ended, Fully used or Paused.
- **Results per code:** uses held, paid orders, net ticket sales and discount
  given. Paid means the order is `confirmed`.
- **Create and edit form:** the settings in §2. Locked fields are disabled, with
  a short reason.
- Dates are entered and shown in Myanmar time, matching Sales Analytics. The end
  date is inclusive: the code works until the end of that day.
- API: `GET` and `POST /api/admin/promo-codes`, `PATCH` and `DELETE
  /api/admin/promo-codes/[id]`. `GET` allows staff; the others use `requireOwner`.

### Buyer: code box

It appears in the order summary, before the payment action, in both flows:

- `/enroll/[slug]/checkout` (order summary, before Continue to Payment)
- `/enroll/payment/[ref]` (above the payment methods and bank details)

Behaviour:

- The box is shown only if promo codes are on for this order (§10) and the tenant has a code that is active, in date and
  valid for an event in the order. Tenants without codes see no change.
- Applying a code refreshes the summary from the server. The browser never
  calculates the discount.
- After payment starts, the code is shown but can't be changed.
- API: `POST` and `DELETE /api/public/enrollment/[ref]/promo`. They use the same
  failed-reference throttling as the existing order lookup.

### Messages

| Case | English message |
|---|---|
| Unknown, paused, not started, or another event | This promo code isn't valid for this order. |
| Promo codes off, or an order created before they were turned on | This promo code isn't valid for this order. |
| Ended | This promo code has ended. |
| Limit reached | This promo code has been fully used. |
| Fixed amount too large, or discount rounds to 0 | This promo code can't be used on this order amount. |
| Ticket price edited after the code was applied | The ticket price has changed. Please apply your promo code again. |
| Amount changed since the page was shown | The total has changed. Please check the new amount and try again. |
| Payment already started | Payment has started, so the promo code can't be changed. |
| Too many tries | Too many tries. Please wait and try again. |

Another tenant's code gives the first message, so the reply never shows that it
exists elsewhere. Each message also needs Burmese text, reviewed by a native
speaker before release.

### Guessing

Attempts are counted with the existing `consumeRateLimit`: 10 per order and 60
per address in 15 minutes. The address limit is higher because many buyers can
share one mobile network address. Keys are hashed. If the limiter is
unavailable, applying a code is refused, but buying without one still works.

## 8. Reports

- **Sales Analytics (`sales_analytics`)** adds up ticket prices, so it would
  overstate revenue. Revenue, daily sales, ticket mix and rejected value become
  net, using `promo_redemption_lines`. A `discounts` figure is added. The price
  tier table keeps the original ticket price. Single-type orders
  with a snapshot use its subtotal instead of the current ticket price.
- **Dashboard revenue (`get_tenant_revenue`)** adds up verified payments. It is
  already net and does not change.
- **Meta, TikTok and GA4 purchase value** is payment amount minus fee, so it is
  already net. The GA4 item prices are not. For an order with a snapshot,
  `readGa4Order` takes a single-type order's base price from
  `locked_ticket_subtotal` instead of the current `classes.fee_amount`; carts
  already save their prices. It then subtracts the line discount. Items must add
  up to the locked subtotal minus the discount, before currency conversion, even
  if the ticket price changes before the event is sent or retried. When a line
  can't be divided evenly by its quantity, it is sent as quantity 1 with the
  quantity in its name.
- **`/api/admin/analytics`** and **`sales_payment_wallets`** add up payments.
  They are already net and do not change.
- **`sales_not_converted`** (the follow-up list) shows ticket prices. Its order
  value becomes net.

## 9. Tests

**Database**

- A code from tenant A can't be applied to tenant B's order, through the function
  or by direct insert
- Two tenants can use the same code text independently
- Two buyers competing for the last use: exactly one succeeds
- Expired and rejected orders give their use back; deleted orders too
- Every refusal in §7, and a refused replacement keeps the old code
- Apply and remove are refused after the lock, and when a payment row exists
- Apply racing with `lock_order_price`: the locked amount matches the saved one
- Fields stay locked, and deletion stays refused, after the only redemption is
  removed, replaced or deleted with its order
- Each `lock_order_price` outcome in §5; a snapshot can't be changed once saved
- An order created before `enabled_at`, or while promo codes are off, is refused
- Staff, buyers and anonymous users can't write codes; tenants can't read each
  other's codes
- Line splits add up exactly, including mixed-event carts
- `sales_analytics` and `sales_not_converted` return net amounts and are
  unchanged without discounts

**Application**

- Totals: percentage, fixed, rounding, per-ticket fee, packs, no discount
- Each of the nine payment routes sends and saves the same net total. The
  existing `orderTotalCoverage` test is extended to require the lock and reject
  hand-written sums.
- MMPay and Stripe lines add up to the charged amount
- `displayTotals` for a discounted full payment and a discounted part payment
- A failed lock starts no payment
- After the lock, editing the ticket price or fee setting does not change the
  amount on a retry, a reused QR or a replacement Stripe attempt, with and
  without a code
- An order that is not covered is paid exactly as today, with no snapshot, even
  with several older payment attempts from different providers
- A code removed in another tab: the paying tab gets the new total, and nothing
  is locked or charged until the buyer confirms
- An order holding a code is still locked and discounted after codes are turned
  off
- GA4 items add up to the net ticket value after a later price edit, with and
  without a code

**By hand on staging:** one discounted order through each active payment method,
checking the QR amount, payment page, email, admin pages and Sales Analytics.

## 10. Release

1. Apply the migration to each database **before** its code. The new code reads
   tables that would not exist otherwise, and payment would stop. Promo codes
   and price locking both start switched off, so payments work as they do today.
2. Follow the usual path: `dev` → `staging` → `main`. The owner applies the
   production migration.
3. After the new code is live, wait 15 minutes, so that payment requests still
   running on the old code finish. Then set `promo_settings.enabled_at` to the
   current time.

**Why a time:** an old request can call a provider before it saves a payment row,
and it knows nothing about the lock. The database can't see that request. Orders
created after `enabled_at` can't have one, because the old code has stopped by
then. So both codes and price locking cover only those orders. Older orders are
never locked, so an old request and a new one can't disagree about a saved price.
`enabled_at` must always be the current time, never a past one.

The `dev` and `staging` sites share one database. Turn this on there only after
**both** run the new code, and do not take test payments from older preview
deployments afterwards.

### Turning it off

The normal way back is a switch, not a code rollback: set `enabled_at` to null.
The code box disappears, no code can be applied and ordinary orders are no longer
locked. Orders already locked keep their price. Orders that already hold a
discount keep it, and their pages, emails and reports stay correct. To turn it on
again, set a new time.

**Never go back to code from before PR 1 once any order has a discount.** That
code would charge unpaid orders the full price. It would also show paid orders,
resent emails and Sales Analytics at the full price. If a later pull request has
to be reverted, keep PR 1 and the Sales Analytics changes from PR 4. The new
tables always stay.

### Suggested pull requests

1. Migration, functions, price snapshot, shared totals, payment routes and all
   amount displays
2. Admin page and API
3. Buyer code box and API
4. Sales Analytics and GA4 item prices

Turning promo codes on also starts fixing the price of ordinary orders, so test
those on staging as well. Promo codes are turned on only after all four are live;
otherwise sales reports would be overstated.
