import type { AccountTicket } from "@/app/api/me/tickets/route";
import { DEFAULT_TICKET_TZ, lastEventDate, todayInTz } from "@/lib/tickets/exp";

// ─── My tickets, grid layout (spec 2026-12-01 ticket grid §3) ───────────────
// Event sections, one card per ticket, `past` by the event's last day in
// Asia/Yangon. Seat numbers restart per tier (class) inside an order
// (seat_no is unique per enrollment + class), so a leader's "of N" counts the
// same order AND tier. A holder sees only their own seat: no total.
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
