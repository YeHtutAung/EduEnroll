import type { AccountTicket } from "@/app/api/me/tickets/route";

// ─── My tickets, layout 3A (spec 2026-11-29 buyer UI §6) ────────────────────
// Event → order → ticket rows. Seat numbers restart per tier (class) inside an
// order (seat_no is unique per enrollment + class), so a leader's "of N"
// counts the same order AND tier. A holder sees only their own seat: no total.
// Pure: imports nothing from TicketList or any React or client module.

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function formatDay(value: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m) return value;
  const month = MONTHS[Number(m[2]) - 1];
  return month ? `${Number(m[3])} ${month} ${m[1]}` : value;
}

/** "20 Dec 2026", or "20 Dec 2026 – 21 Dec 2026" for a multi-day event. Fixed format, no locale. */
export function eventDateLabel(eventDate: string | null, endDate: string | null): string | null {
  if (!eventDate) return null;
  const start = formatDay(eventDate);
  if (!endDate) return start;
  const end = formatDay(endDate);
  return end === start ? start : `${start} – ${end}`;
}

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
  const orderByKey = new Map<string, OrderGroup>();
  const orderRows = new Map<OrderGroup, AccountTicket[]>();
  for (const t of tickets) {
    let ev = events.get(t.eventId);
    if (!ev) {
      ev = {
        eventId: t.eventId, eventName: t.eventName, dates: eventDateLabel(t.eventDate, t.endDate),
        imageUrl: t.eventImageUrl, orders: [],
      };
      events.set(t.eventId, ev);
    }
    // A row without an order ref is its own order: keyed on the ticket id.
    const key = t.orderRef ? `${t.eventId}\u0000ref\u0000${t.orderRef}` : `${t.eventId}\u0000id\u0000${t.id}`;
    let order = orderByKey.get(key);
    if (!order) {
      // A holder's row carries no order ref (the API keeps the leader's ref from them).
      const label = t.orderRef ? `Order ${t.orderRef}` : t.role === "holder" ? "Shared with you" : "Order";
      order = { orderRef: t.orderRef, label, count: 0, rows: [] };
      orderByKey.set(key, order);
      orderRows.set(order, []);
      ev.orders.push(order);
    }
    orderRows.get(order)!.push(t);
  }
  for (const ev of events.values()) {
    for (const o of ev.orders) {
      const rows = orderRows.get(o) ?? [];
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
