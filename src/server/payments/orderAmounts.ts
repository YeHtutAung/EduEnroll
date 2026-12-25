import {
  displayTotals,
  reconcileLineItems,
  type GatewayLineItem,
  type OrderPaymentRow,
} from "@/server/payments/platformFee";

// ─── What an order costs, once discounts and saved prices exist ─────────────
//
// Pure, so pages, routes and emails can share it. A locked order answers from
// its saved price only: later edits to ticket prices or fee settings must not
// change what the buyer already agreed to.

type Redemption = { code: string; discount_amount: number };

/** The columns every reader selects. PostgREST may embed one row or a list. */
export type OrderPriceRow = {
  price_locked_at?: string | null;
  locked_ticket_subtotal?: number | null;
  locked_discount?: number | null;
  locked_platform_fee?: number | null;
  promo_redemptions?: Redemption | Redemption[] | null;
};

export const ORDER_PRICE_COLUMNS =
  "price_locked_at, locked_ticket_subtotal, locked_discount, locked_platform_fee, promo_redemptions(code, discount_amount)";

export type OrderAmounts = {
  /** Before the discount. */
  ticketSubtotal: number;
  discount: number;
  /** Tickets after the discount, without the fee. */
  netTickets: number;
  platformFee: number;
  total: number;
  promoCode: string | null;
  locked: boolean;
};

export function heldRedemption(row: OrderPriceRow): Redemption | null {
  const held = row.promo_redemptions;
  return (Array.isArray(held) ? held[0] : held) ?? null;
}

export function orderAmounts(
  row: OrderPriceRow,
  live: { ticketSubtotal: number; feeIfUnpaid: number },
  orderPayment: OrderPaymentRow | null = null,
): OrderAmounts {
  const held = heldRedemption(row);
  const promoCode = held?.code ?? null;

  if (row.price_locked_at) {
    const ticketSubtotal = row.locked_ticket_subtotal ?? 0;
    const discount = row.locked_discount ?? 0;
    const platformFee = row.locked_platform_fee ?? 0;
    const netTickets = ticketSubtotal - discount;
    return { ticketSubtotal, discount, netTickets, platformFee, total: netTickets + platformFee, promoCode, locked: true };
  }

  const discount = Math.min(held?.discount_amount ?? 0, live.ticketSubtotal);
  const { platformFee, total } = displayTotals(live.ticketSubtotal, orderPayment, live.feeIfUnpaid, discount);
  return {
    ticketSubtotal: live.ticketSubtotal,
    discount,
    netTickets: live.ticketSubtotal - discount,
    platformFee,
    total,
    promoCode,
    locked: false,
  };
}

/** The lines a gateway is sent. They always add up to `charge`. */
export function linesForCharge(
  ticketLines: GatewayLineItem[],
  price: {
    ticketSubtotal: number;
    discount: number;
    platformFee: number;
    promoCode: string | null;
    charge: number;
    isRemainder: boolean;
  },
  balanceLabel = "Remaining balance",
): GatewayLineItem[] {
  if (price.isRemainder) return [{ name: balanceLabel, amount: price.charge, quantity: 1 }];

  const net = price.ticketSubtotal - price.discount;
  const tickets =
    price.discount > 0
      ? [{
          name: price.promoCode ? `Tickets (promo ${price.promoCode})` : "Tickets (discounted)",
          amount: net,
          quantity: 1,
        }]
      : reconcileLineItems(ticketLines, net, "Tickets");

  return price.platformFee > 0
    ? [...tickets, { name: "Online platform fee", amount: price.platformFee, quantity: 1 }]
    : tickets;
}
