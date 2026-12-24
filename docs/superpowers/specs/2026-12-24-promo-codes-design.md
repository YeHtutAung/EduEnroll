# Promo codes: design

- **Date:** 2026-12-24
- **Status:** design approved by the owner on 2026-12-24; this written spec awaits review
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
| R10 | Dates, pause and the use limit are checked when the code is applied. An order that already holds a discount keeps it, even if the code then ends or is paused. |
| R11 | An order holds one use until it is rejected, which includes automatic expiry. Rejection is already final in the database, so the use can be given back safely. |
| R12 | Archived internal test orders do not count as uses or sales. |
| R13 | Once a code has ever been applied, its text, discount, event and start date are locked. Its end date, use limit and pause can still change. A code can be deleted only if it was never applied. |
| R14 | Only the owner can create, edit, pause or delete codes. Staff can view them. |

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
| `created_by`, `created_at`, `updated_at` | |

Deleting an event deletes its unused codes. It must never turn a one-event code
into an all-events code, so `ON DELETE SET NULL` is not allowed here. An event
with orders already cannot be deleted.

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

### `enrollments.price_locked_at`

Set when payment first starts. Null means the code can still change.

### Access

- Row-level security is on for all three tables. The tenant's owner and staff can
  read their own tenant's rows. Buyers and anonymous users have no access.
- Only the owner can write `promo_codes`, and only for their own tenant.
- Nobody writes redemptions directly; only the functions in §5 do.
- A trigger on `promo_codes` enforces R13, so it does not depend on the screen.

## 5. Applying a code and locking the price

Three database functions, callable only by `service_role`. Each takes the tenant
ID resolved by the server from the request's host, never from the request body.
Each locks the order row first, and `apply_promo_code` then locks the code row.
That fixed order prevents deadlocks.

### `apply_promo_code(enrollment, tenant, code)`

1. Lock the order. It must belong to the tenant and be `pending_payment`.
2. Refuse if `price_locked_at` is set **or any payment row exists**. The second
   check covers orders whose payment started before this release.
3. Find the code by tenant and text, and lock its row.
4. Check pause, dates and event.
5. Count its uses: redemptions on orders that are not rejected or archived,
   leaving out this order. Refuse if the limit is reached.
6. Work out the discount and its split, then insert or replace the redemption.

Because step 3 locks the code row before step 5 counts, two buyers cannot both
take the last use. The count is read from orders each time, so there is no stored
counter to drift and expired orders give their use back with no extra code.

If a replacement code is refused, the order keeps its current code.

### `remove_promo_code(enrollment, tenant)`

Deletes the redemption, under the same order checks.

### `lock_order_price(enrollment, tenant)`

Sets `price_locked_at` if it is empty and returns the saved discount. It accepts
`pending_payment` and `partial_payment` orders. Every payment route calls it
**before** working out an amount or calling a provider.

This is needed because several routes call the provider first and save the
payment row afterwards. Without the lock, a buyer could change the code between
those two steps, and the QR amount would differ from the order.

The lock stays even if the provider call fails, because a timed-out call may
still have created a payable QR. That buyer can retry payment at the same price
but can no longer change the code.

If the lock or the discount cannot be read, the route returns a retryable error
and starts no payment. It must never fall back to the full price.

## 6. Amounts

`src/server/payments/platformFee.ts` remains the one place that works out totals:

```
total = ticket subtotal − discount + platform fee
```

`computeOrderTotal` and `resolveOrderTotal` take the discount and return
`ticketSubtotal`, `discount`, `platformFee` and `total`.

- The fee is calculated exactly as today, from the undiscounted order (R7).
- If a price edit made the discount equal to or larger than the subtotal, the
  route refuses payment instead of charging zero or less.
- `payments.amount` stays the full amount charged and `payments.platform_fee`
  stays the fee. No column is added to `payments`.

### Payment routes

All nine use the shared total: `abank`, `cbmmqr`, `hitpay`, `kbzpay`, `mmpay`,
`paypay`, `stripe`, `stripe/intent` and `upload` (bank transfer). Seven of them
add up ticket prices themselves today and then add the fee; that hand-written sum
is replaced by `total`.

- **MMPay and Stripe Checkout** receive line items that must add up to the
  amount. A discounted order sends one combined line,
  `Tickets (promo SKY10)`, plus the fee line. Undiscounted orders are unchanged.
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

- The box is shown only if the tenant has a code that is active, in date and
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
| Ended | This promo code has ended. |
| Limit reached | This promo code has been fully used. |
| Fixed amount too large, or discount rounds to 0 | This promo code can't be used on this order amount. |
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
  tier table keeps the original ticket price.
- **Dashboard revenue (`get_tenant_revenue`)** adds up verified payments. It is
  already net and does not change.
- **Meta, TikTok and GA4 purchase value** is payment amount minus fee, so it is
  already net. The GA4 item prices are not, so they must be reduced by the line
  discount to agree with the purchase value.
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
- Locked fields after first use; delete only when never applied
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

**By hand on staging:** one discounted order through each active payment method,
checking the QR amount, payment page, email, admin pages and Sales Analytics.

## 10. Release

1. The migration goes to each database **before** its code. The new code reads
   tables that would not exist otherwise, and payment would stop.
2. Then the usual path: `dev` → `staging` → `main`. The owner applies the
   production migration.
3. Nothing changes for buyers until a tenant creates a code. Create the first
   production code only after the deployment has finished.

**Rollback:** pause all codes first, then let unpaid discounted orders be paid or
expire. Older code ignores discounts and would charge those buyers full price.
The new tables can stay.

### Suggested pull requests

1. Migration, functions, shared totals, payment routes and all amount displays
2. Admin page and API
3. Buyer code box and API
4. Sales Analytics and GA4 item prices

Codes can't be used until PR 3, so amounts are correct everywhere first. PR 4
must be released together with PR 3, or sales reports would be overstated.
