import { describe, expect, it } from "vitest";
import { groupTickets, ticketChip, ticketCountLabel } from "@/app/(public)/account/tickets/ticketGroups";
import type { AccountTicket } from "@/app/api/me/tickets/route";

const t = (over: Partial<AccountTicket>): AccountTicket => ({
  id: "t", status: "valid", eventId: "e1", eventName: "Plan 3 QR Test", tier: "GA", seatNo: 1,
  attendeeName: null, eventDate: "2026-12-20", endDate: null, bound: false, role: "leader",
  sharedWith: null, leaderEmail: null, linkOpen: false, canShare: true, canGiveBack: false,
  shareClosesAt: null, orderRef: "LM-1", eventImageUrl: null, imageUrl: null, ...over,
});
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
