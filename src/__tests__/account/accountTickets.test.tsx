import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { AccountTicket } from "@/app/api/me/tickets/route";
import {
  TicketListView,
  eventDateLabel,
  loadTicketList,
  readTicketList,
  refreshedState,
  shouldRefocus,
  signInHref,
  type TicketListState,
} from "@/app/(public)/account/tickets/TicketList";
import {
  LiveTicketView,
  secondsLeftAt,
  shouldShowHomeScreenHint,
  type LiveTicketState,
} from "@/app/(public)/account/tickets/[id]/LiveTicket";

// ─── /account/tickets and /account/tickets/[id] (plan Task 8) ───────────────
// Effects (fetch, IndexedDB, the 15 s timer) don't run under react-dom/server,
// so each page's view is rendered per state. The k2 round trip is in
// src/__tests__/tickets/deviceKey.test.ts.

const MYANMAR = /[က-႟]/;
const noop = () => {};

function ticket(over: Partial<AccountTicket> = {}): AccountTicket {
  return {
    id: "11111111-2222-4333-8444-555555555555",
    status: "valid",
    eventId: "intake-1",
    eventName: "Sky Festival",
    tier: "VIP",
    seatNo: 1,
    attendeeName: null,
    eventDate: "2026-12-20",
    endDate: null,
    bound: false,
    role: "leader",
    sharedWith: null,
    leaderEmail: null,
    linkOpen: false,
    canShare: false,
    canGiveBack: false,
    shareClosesAt: null,
    orderRef: "LM-1",
    eventImageUrl: null,
    imageUrl: null,
    ...over,
  };
}

/** 1 Dec 2026, before every event in these tests. */
const NOW = Date.UTC(2026, 11, 1, 0, 0);
const renderList = (state: TicketListState, onShare?: (id: string, mode: "share" | "manage") => void) =>
  renderToStaticMarkup(<TicketListView state={state} onRetry={noop} now={NOW} onShare={onShare} />);
const LOG_OUT = />Log out<\/button>/;
const ACCOUNT_LINK = 'href="/account"';

afterEach(() => vi.unstubAllGlobals());

describe("TicketListView (grid)", () => {
  it("loading: English only, no Log out", () => {
    const html = renderList({ kind: "loading" });
    expect(html).toContain("Loading");
    expect(html).toContain("Your tickets");
    expect(html).not.toMatch(MYANMAR);
    expect(html).not.toMatch(LOG_OUT);
    expect(html).not.toContain(ACCOUNT_LINK);
  });

  it("signed out: a Log in link back to this page, no Log out", () => {
    const html = renderList({ kind: "signedOut" });
    expect(html).toContain('href="/account?next=%2Faccount%2Ftickets"');
    expect(html).toContain(">Log in</a>");
    expect(html).not.toMatch(LOG_OUT);
    expect(html).not.toContain(ACCOUNT_LINK);
    expect(html).not.toMatch(MYANMAR);
  });

  it("signed out with onLogIn still keeps the link as the no-JS fallback", () => {
    const html = renderToStaticMarkup(
      <TicketListView state={{ kind: "signedOut" }} onRetry={noop} onLogIn={noop} onLogOut={noop} />,
    );
    expect(html).toContain('href="/account?next=%2Faccount%2Ftickets"');
    expect(html).not.toMatch(LOG_OUT);
  });

  it("error: Try again, and Log out so a signed-in buyer can still leave", () => {
    const html = renderList({ kind: "error" });
    expect(html).toContain("Try again");
    expect(html).toContain('role="alert"');
    expect(html).toMatch(LOG_OUT);
    expect(html).not.toContain(ACCOUNT_LINK);
    expect(html).not.toMatch(MYANMAR);
  });

  it("empty: the no-tickets text and Log out", () => {
    const html = renderList({ kind: "list", tickets: [] });
    expect(html).toContain("No account tickets for this event site.");
    expect(html).toMatch(LOG_OUT);
    expect(html).not.toContain(ACCOUNT_LINK);
    expect(html).not.toMatch(MYANMAR);
  });

  it("non-list states keep the narrow card; the list drops it for the grid", () => {
    expect(renderList({ kind: "loading" })).toContain("max-w-md");
    const html = renderList({ kind: "list", tickets: [ticket()] });
    expect(html).not.toContain("max-w-md");
    expect(html).toContain("grid-cols-1");
    expect(html).toContain("sm:grid-cols-2");
    expect(html).toContain("lg:grid-cols-3");
  });

  it("heading, summary, event section with dates, one card per ticket", () => {
    const html = renderList({
      kind: "list",
      tickets: [
        ticket({ id: "a1", attendeeName: "Ko Aung" }),
        ticket({ id: "b1", orderRef: "LM-2", seatNo: 1 }),
        ticket({ id: "c1", eventId: "intake-2", eventName: "Beats Run", eventDate: "2026-12-27" }),
      ],
    });
    expect(html).toMatch(/<h1[^>]*id="tickets-heading"[^>]*tabindex="-1"|<h1[^>]*tabindex="-1"[^>]*id="tickets-heading"/i);
    expect(html).toContain("3 tickets · 2 events");
    expect(html.match(/>Sky Festival</g)).toHaveLength(1);
    expect(html).toContain("20 Dec 2026");
    expect(html.indexOf("Sky Festival")).toBeLessThan(html.indexOf("Beats Run"));
    expect(html.match(/<li/g)).toHaveLength(3);
    expect(html).toContain("Ko Aung");
    expect(html).toContain("Order LM-1");
    expect(html).toContain("Order LM-2");
    expect(html).toContain("Ticket 1 of 1");
    expect(html).not.toContain("Order LM-1 ·");
    expect(html).not.toMatch(MYANMAR);
    expect(html).toMatch(LOG_OUT);
  });

  it("the card picture, or the green panel with a ticket icon", () => {
    const withImage = renderList({ kind: "list", tickets: [ticket({ imageUrl: "https://x/tier.jpg" })] });
    expect(withImage).toMatch(/<img[^>]*src="https:\/\/x\/tier.jpg"/);
    expect(withImage).toContain("aspect-[4/3]");
    expect(withImage).toContain("object-cover");
    const without = renderList({ kind: "list", tickets: [ticket()] });
    expect(without).not.toContain('src="');
    expect(without).toContain("bg-[#1a6b3c]/10");
    expect(without).toMatch(/<svg[^>]*aria-hidden="true"/);
  });

  it("the chip sits on the picture; a tear-off line separates the stub", () => {
    const html = renderList({ kind: "list", tickets: [ticket({ linkOpen: true, canShare: true })] });
    expect(html).toMatch(/absolute left-3 top-3[^"]*bg-amber-50 text-amber-800[^"]*">Share link sent</);
    expect(html).toContain("border-dashed");
  });

  it("a leader who can share: View ticket and Share", () => {
    const html = renderList({ kind: "list", tickets: [ticket({ id: "a1", canShare: true })] });
    expect(html).toContain('href="/account/tickets/a1"');
    expect(html).toMatch(/<button type="button" data-share-for="a1"[^>]*>Share<\/button>/);
    expect(html).toContain('aria-label="Share – VIP, Ticket 1 of 1"');
    expect(html).not.toContain("Manage link");
  });

  it("a leader with an open link: Manage link instead of Share", () => {
    const html = renderList({ kind: "list", tickets: [ticket({ id: "a1", canShare: true, linkOpen: true })] });
    expect(html).toMatch(/data-share-for="a1"[^>]*>Manage link<\/button>/);
    expect(html).not.toContain(">Share<");
  });

  it("sharing closed (canShare false): View ticket only", () => {
    const html = renderList({ kind: "list", tickets: [ticket({ id: "a1", canShare: false })] });
    expect(html).toContain('href="/account/tickets/a1"');
    expect(html).not.toContain("data-share-for");
  });

  it("a holder's seat: From the leader, Shared with you, no total, View ticket, no Share", () => {
    const html = renderList({
      kind: "list",
      tickets: [ticket({ id: "h1", role: "holder", orderRef: "", leaderEmail: "k***@gmail.com", canShare: false })],
    });
    expect(html).toContain("From k***@gmail.com");
    expect(html).toContain("Shared with you");
    expect(html).toContain("Ticket 1<");
    expect(html).not.toContain("Ticket 1 of");
    expect(html).toContain('href="/account/tickets/h1"');
    expect(html).not.toContain("data-share-for");
    expect(html).not.toContain("Order ");
  });

  it("a seat shared away: greyscale, With …, Shared away, no buttons", () => {
    const html = renderList({
      kind: "list",
      tickets: [ticket({ id: "s1", sharedWith: "k***@gmail.com", imageUrl: "https://x/t.jpg" })],
    });
    expect(html).toContain("With k***@gmail.com");
    expect(html).toContain(">Shared away<");
    expect(html).toContain("grayscale");
    expect(html).not.toContain("/account/tickets/s1");
    expect(html).not.toContain("data-share-for");
  });

  it("a void ticket: Cancelled chip and line, greyscale, no buttons", () => {
    const html = renderList({ kind: "list", tickets: [ticket({ id: "v1", status: "void", imageUrl: "https://x/t.jpg" })] });
    expect(html.match(/>Cancelled</g)).toHaveLength(2);
    expect(html).toContain("grayscale");
    expect(html).not.toContain("/account/tickets/v1");
    expect(html).not.toContain("View ticket");
  });

  it("Past events heading only when an event is past; past events come after upcoming ones", () => {
    const upcomingOnly = renderList({ kind: "list", tickets: [ticket()] });
    expect(upcomingOnly).not.toContain("Past events");
    const html = renderList({
      kind: "list",
      tickets: [
        ticket({ id: "old", eventId: "intake-0", eventName: "Old Fest", eventDate: "2026-11-01" }),
        ticket({ id: "new" }),
      ],
    });
    expect(html).toContain(">Past events<");
    expect(html.indexOf("Sky Festival")).toBeLessThan(html.indexOf("Past events"));
    expect(html.indexOf("Past events")).toBeLessThan(html.indexOf("Old Fest"));
  });
});

describe("list helpers", () => {
  it("eventDateLabel: single day, multi-day, same day twice, none", () => {
    expect(eventDateLabel("2026-12-20", null)).toBe("20 Dec 2026");
    expect(eventDateLabel("2026-12-20", "2026-12-21")).toBe("20 Dec 2026 – 21 Dec 2026");
    expect(eventDateLabel("2026-12-20", "2026-12-20")).toBe("20 Dec 2026");
    expect(eventDateLabel(null, "2026-12-21")).toBeNull();
  });

  it("signInHref encodes next", () => {
    expect(signInHref("/account/tickets/abc")).toBe("/account?next=%2Faccount%2Ftickets%2Fabc");
  });

  it("refreshedState: a new list or signed out replaces; loading or an error keeps the old list", () => {
    const prev: TicketListState = { kind: "list", tickets: [ticket()] };
    const next: TicketListState = { kind: "list", tickets: [] };
    expect(refreshedState(prev, next)).toBe(next);
    expect(refreshedState(prev, { kind: "signedOut" })).toEqual({ kind: "signedOut" });
    expect(refreshedState(prev, { kind: "error" })).toBe(prev);
  });

  it("shouldRefocus: only when focus fell back to the body or nowhere", () => {
    const body = { tagName: "BODY" } as unknown as Element;
    const button = { tagName: "BUTTON" } as unknown as Element;
    expect(shouldRefocus(null, body)).toBe(true);
    expect(shouldRefocus(body, body)).toBe(true);
    expect(shouldRefocus(button, body)).toBe(false);
  });

  it("loadTicketList: 200 → list, 401 → signed out, 500 / bad body / network → error", async () => {
    const stub = (r: Response | Error) =>
      vi.stubGlobal("fetch", vi.fn(async () => { if (r instanceof Error) throw r; return r; }));
    stub(new Response(JSON.stringify({ tickets: [ticket()] }), { status: 200 }));
    expect((await loadTicketList()).kind).toBe("list");
    stub(new Response(null, { status: 401 }));
    expect(await loadTicketList()).toEqual({ kind: "signedOut" });
    stub(new Response(null, { status: 500 }));
    expect(await loadTicketList()).toEqual({ kind: "error" });
    stub(new Response("nope", { status: 200 }));
    expect(await loadTicketList()).toEqual({ kind: "error" });
    stub(new Error("offline"));
    expect(await loadTicketList()).toEqual({ kind: "error" });
  });

  it("readTicketList: the array, or null for anything malformed", async () => {
    expect(await readTicketList(new Response(JSON.stringify({ tickets: [ticket()] })))).toHaveLength(1);
    expect(await readTicketList(new Response(JSON.stringify({ tickets: "x" })))).toBeNull();
    expect(await readTicketList(new Response("not json"))).toBeNull();
  });
});

const ID = "11111111-2222-4333-8444-555555555555";
const QR = "data:image/png;base64,iVBORw0KGgo=";
const renderLive = (state: LiveTicketState) =>
  renderToStaticMarkup(<LiveTicketView ticketId={ID} state={state} onRetry={noop} />);

function ready(over: Partial<Extract<LiveTicketState, { kind: "ready" }>> = {}): LiveTicketState {
  return {
    kind: "ready",
    email: "leader@example.test",
    ticket: ticket({ attendeeName: "Ko Aung", endDate: "2026-12-21" }),
    qrDataUrl: QR,
    secondsLeft: 12,
    notice: null,
    showHomeScreenHint: false,
    ...over,
  };
}

describe("LiveTicketView", () => {
  it("ready: the QR as an image at least 240 px wide, with event, tier, seat, attendee and email", () => {
    const html = renderLive(ready());
    expect(html).toMatch(new RegExp(`<img[^>]+src="${QR.replace(/[+/=.]/g, "\\$&")}"`));
    expect(html).toContain("min-w-[240px]");
    expect(html).toMatch(/<img[^>]+width="300"/);
    expect(html).toContain("Sky Festival");
    expect(html).toContain("20 Dec 2026 – 21 Dec 2026");
    expect(html).toContain("VIP");
    expect(html).toContain("Ticket 1");
    expect(html).toContain("Ko Aung");
    expect(html).toContain("leader@example.test");
  });

  it("ready: a visible countdown and the keep-open notice, English only", () => {
    const html = renderLive(ready({ secondsLeft: 7 }));
    expect(html).toContain("QR changes in 7s");
    expect(html).toContain("Open this page before you arrive and keep it open.");
    expect(html).not.toMatch(MYANMAR);
  });

  it("ready without a QR yet: a placeholder, no image", () => {
    const html = renderLive(ready({ qrDataUrl: null }));
    expect(html).not.toContain("<img");
  });

  it("ready without details: still shows the QR", () => {
    const html = renderLive(ready({ ticket: null }));
    expect(html).toContain("<img");
    expect(html).not.toContain("Sky Festival");
  });

  it("stale: the couldn't-refresh note", () => {
    expect(renderLive(ready({ notice: "stale" }))).toContain("Couldn&#x27;t refresh; showing your saved ticket.");
    expect(renderLive(ready())).not.toContain("Couldn&#x27;t refresh");
  });

  it("the Home Screen hint only when asked", () => {
    expect(renderLive(ready({ showHomeScreenHint: true }))).toContain("Add to Home Screen");
    expect(renderLive(ready())).not.toContain("Add to Home Screen");
  });

  it("the Home Screen hint says to open the page in Safari first (in-app webviews can't add it), English only", () => {
    const html = renderLive(ready({ showHomeScreenHint: true }));
    expect(html).toContain("open this page in Safari first");
    expect(html).not.toMatch(MYANMAR);
  });

  it("signed out: Log in, with next set to this ticket", () => {
    const html = renderLive({ kind: "signedOut" });
    expect(html).toContain("Log in to see your ticket.");
    expect(html).toContain(">Log in</a>");
    expect(html).not.toContain("Sign in");
    expect(html).toContain(`href="/account?next=%2Faccount%2Ftickets%2F${ID}"`);
  });

  it("not available on this account", () => {
    const html = renderLive({ kind: "notAvailable" });
    expect(html).toContain("This ticket isn&#x27;t available on this account.");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("This seat is with someone else now.");
  });

  it("not available because a friend claimed the seat: says it is with someone else", () => {
    const html = renderLive({ kind: "notAvailable", sharedAway: true });
    expect(html).toContain("This ticket isn&#x27;t available on this account.");
    expect(html).toContain("This seat is with someone else now.");
    expect(html).not.toContain("<img");
  });

  it("ready: mounts seat sharing under the QR for a leader who can share", () => {
    const html = renderLive(ready({ ticket: ticket({ canShare: true, shareClosesAt: 1_797_613_200 }) }));
    expect(html).toContain("Share this seat");
    expect(html.indexOf("<img")).toBeLessThan(html.indexOf("Share this seat"));
  });

  it("ready without details: no seat sharing", () => {
    const html = renderLive(ready({ ticket: null }));
    expect(html).not.toContain("Share this seat");
    expect(html).not.toContain("Sharing has closed");
  });

  it("error: Try again", () => {
    const html = renderLive({ kind: "error" });
    expect(html).toContain("Try again");
    expect(html).toContain('role="alert"');
  });

  it("no storage: says why", () => {
    expect(renderLive({ kind: "noStorage" })).toContain("private browsing");
  });

  it("loading, and a link back to the list", () => {
    const html = renderLive({ kind: "loading" });
    expect(html).not.toMatch(MYANMAR);
    expect(html).toContain('href="/account/tickets"');
  });
});

describe("live helpers", () => {
  it("secondsLeftAt counts down to the next 15-s boundary of server time", () => {
    expect(secondsLeftAt(1_800_000_000)).toBe(15); // 1_800_000_000 % 15 === 0
    expect(secondsLeftAt(1_800_000_000.9)).toBe(15);
    expect(secondsLeftAt(1_800_000_001)).toBe(14);
    expect(secondsLeftAt(1_800_000_014)).toBe(1);
  });

  const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1";
  const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36";
  const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15";

  it("shouldShowHomeScreenHint: iOS in the browser only", () => {
    expect(shouldShowHomeScreenHint({ userAgent: IPHONE })).toBe(true);
    expect(shouldShowHomeScreenHint({ userAgent: IPHONE, standalone: true })).toBe(false);
    expect(shouldShowHomeScreenHint({ userAgent: ANDROID })).toBe(false);
    // iPadOS reports a Mac; touch points give it away.
    expect(shouldShowHomeScreenHint({ userAgent: MAC, platform: "MacIntel", maxTouchPoints: 5 })).toBe(true);
    expect(shouldShowHomeScreenHint({ userAgent: MAC, platform: "MacIntel", maxTouchPoints: 0 })).toBe(false);
  });
});

describe("secrets stay out of logs and the page", () => {
  const read = (p: string) => readFileSync(path.resolve(process.cwd(), p), "utf8");
  const files = [
    "src/lib/tickets/deviceKey.ts",
    "src/lib/tickets/liveClock.ts",
    "src/app/(public)/account/tickets/[id]/liveTicketFlow.ts",
    "src/app/(public)/account/tickets/TicketList.tsx",
    "src/app/(public)/account/tickets/[id]/LiveTicket.tsx",
    "src/app/(public)/account/tickets/[id]/SeatSharing.tsx",
    "src/app/api/me/tickets/route.ts",
  ];

  it.each(files)("%s has no console.log / console.warn / console.debug", (f) => {
    expect(read(f)).not.toMatch(/console\.(log|warn|info|debug)\(/);
  });

  it.each([
    "src/app/(public)/account/tickets/TicketList.tsx",
    "src/app/(public)/account/tickets/[id]/LiveTicket.tsx",
    "src/app/(public)/account/tickets/[id]/SeatSharing.tsx",
    "src/app/(public)/t/claim/ClaimSeat.tsx",
    "src/components/enroll/ProtectedGate.tsx",
    "src/components/enroll/OpenMyTickets.tsx",
  ])("%s is English only: no Myanmar text, no font-myanmar", (f) => {
    const src = read(f);
    expect(src).not.toMatch(MYANMAR);
    expect(src).not.toContain("font-myanmar");
    expect(src).not.toContain("NEEDS NATIVE REVIEW");
  });

  it("the ticket page renders the QR text only as an image", () => {
    const src = read("src/app/(public)/account/tickets/[id]/LiveTicket.tsx");
    // The k2 text goes straight from k2Text into QRCode.toDataURL; no state holds it.
    expect(src).toMatch(/k2TextAt\(session\.pair, session, qrTs\(slot\)\)\s*\.then\(\(text\) => QRCode\.toDataURL\(text,/);
    expect(src).not.toMatch(/set\w*\(text\)/);
    expect(src).toContain('errorCorrectionLevel: "L"');
  });
});
