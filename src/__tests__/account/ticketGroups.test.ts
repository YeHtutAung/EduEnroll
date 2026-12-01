import { describe, expect, it } from "vitest";
import { groupTickets, ticketChip } from "@/app/(public)/account/tickets/ticketGroups";
import type { AccountTicket } from "@/app/api/me/tickets/route";

const t = (over: Partial<AccountTicket>): AccountTicket => ({
  id: "t", status: "valid", eventId: "e1", eventName: "Plan 3 QR Test", tier: "GA", seatNo: 1,
  attendeeName: null, eventDate: "2026-12-20", endDate: null, bound: false, role: "leader",
  sharedWith: null, leaderEmail: null, linkOpen: false, canShare: true, canGiveBack: false,
  shareClosesAt: null, orderRef: "LM-1", eventImageUrl: null, imageUrl: null, ...over,
});

describe("groupTickets", () => {
  it("groups by event, then order, keeping API order", () => {
    const g = groupTickets([
      t({ id: "a", orderRef: "LM-1" }),
      t({ id: "b", orderRef: "LM-2" }),
      t({ id: "c", eventId: "e2", eventName: "Other", orderRef: "LM-3" }),
    ]);
    expect(g.map((e) => e.eventId)).toEqual(["e1", "e2"]);
    expect(g[0].orders.map((o) => o.orderRef)).toEqual(["LM-1", "LM-2"]);
    expect(g[0].dates).toBe("20 Dec 2026");
  });

  it("counts every row on the order line, and seats per order AND tier for a leader", () => {
    const [ev] = groupTickets([
      t({ id: "v1", tier: "VIP", seatNo: 1 }), t({ id: "v2", tier: "VIP", seatNo: 2 }),
      t({ id: "g1", tier: "GA", seatNo: 1 }), t({ id: "g2", tier: "GA", seatNo: 2 }), t({ id: "g3", tier: "GA", seatNo: 3 }),
    ]);
    expect(ev.orders[0].count).toBe(5);
    expect(ev.orders[0].rows.map((r) => r.seatLine)).toEqual([
      "Ticket 1 of 2", "Ticket 2 of 2", "Ticket 1 of 3", "Ticket 2 of 3", "Ticket 3 of 3",
    ]);
  });

  it("a holder row has no total, even in an order that also has leader rows", () => {
    const [ev] = groupTickets([
      t({ id: "l1", seatNo: 1 }),
      t({ id: "h2", seatNo: 2, role: "holder", leaderEmail: "y***@gmail.com" }),
    ]);
    expect(ev.orders[0].count).toBe(2);
    expect(ev.orders[0].rows.map((r) => r.seatLine)).toEqual(["Ticket 1 of 1", "Ticket 2"]);
  });

  it("a held seat (no order ref: the API never sends a holder the leader's ref) is labelled 'Shared with you'", () => {
    const [ev] = groupTickets([t({ id: "h", role: "holder", orderRef: "", leaderEmail: "y***@gmail.com" })]);
    expect(ev.orders[0].label).toBe("Shared with you");
    expect(ev.orders[0].rows[0].seatLine).toBe("Ticket 1");
  });

  it("an empty order ref still groups, labelled 'Order'", () => {
    const [ev] = groupTickets([t({ orderRef: "" })]);
    expect(ev.orders[0].label).toBe("Order");
  });

  it("rows with an empty order ref are each their own order", () => {
    const [ev] = groupTickets([t({ id: "x1", orderRef: "", seatNo: 1 }), t({ id: "x2", orderRef: "", seatNo: 1 })]);
    expect(ev.orders).toHaveLength(2);
    expect(ev.orders.map((o) => o.label)).toEqual(["Order", "Order"]);
    expect(ev.orders.map((o) => o.rows.map((r) => r.ticket.id))).toEqual([["x1"], ["x2"]]);
    expect(ev.orders.map((o) => o.count)).toEqual([1, 1]);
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
