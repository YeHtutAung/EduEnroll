import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { AccountTicket } from "@/app/api/me/tickets/route";
import { shareCutoffAt } from "@/lib/tickets/exp";
import ShareSeatDialog, { SHARE_TIMEOUT_MS, shareStatusText } from "@/app/(public)/account/tickets/ShareSeatDialog";
import { withLinkOpen } from "@/app/(public)/account/tickets/TicketList";

// Static render: effects (focus, keys, the auto share) don't run, so this
// checks structure and that rendering sends nothing.

const MYANMAR = /[က-႟]/;
const noop = () => {};

function ticket(over: Partial<AccountTicket> = {}): AccountTicket {
  return {
    id: "11111111-2222-4333-8444-555555555555",
    status: "valid",
    eventId: "intake-1",
    eventName: "Sky Festival",
    tier: "VIP",
    seatNo: 2,
    attendeeName: null,
    eventDate: "2026-12-20",
    endDate: null,
    bound: true,
    role: "leader",
    sharedWith: null,
    leaderEmail: null,
    linkOpen: false,
    canShare: true,
    canGiveBack: false,
    shareClosesAt: shareCutoffAt("2026-12-20"),
    orderRef: "LM-1",
    eventImageUrl: null,
    imageUrl: null,
    ...over,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("ShareSeatDialog", () => {
  it("a labelled modal dialog: Share this seat once, the tier and seat line, English only", () => {
    const html = renderToStaticMarkup(
      <ShareSeatDialog ticket={ticket()} seatLine="Ticket 2 of 3" mode="share" onClose={noop} />,
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-labelledby="share-seat-heading"');
    expect(html).toMatch(/<h2[^>]*id="share-seat-heading"[^>]*>Share this seat<\/h2>/);
    expect(html.match(/Share this seat/g)).toHaveLength(1);
    expect(html).toContain("VIP · Ticket 2 of 3");
    expect(html).toContain('aria-label="Close"');
    expect(html).toMatch(/<button[^>]*aria-label="Close"[^>]*class="[^"]*\bh-11 w-11\b/);
    expect(html).toContain("max-h-[90dvh] overscroll-contain");
    expect(html).not.toMatch(MYANMAR);
  });

  it("Manage link: Link sent, Cancel link and Make a new link", () => {
    const html = renderToStaticMarkup(
      <ShareSeatDialog ticket={ticket({ linkOpen: true })} seatLine="Ticket 2 of 3" mode="manage" onClose={noop} />,
    );
    expect(html).toContain("Link sent");
    expect(html).toContain("Cancel link");
    expect(html).toContain(">Make a new link<");
  });

  it("rendering sends no request", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderToStaticMarkup(<ShareSeatDialog ticket={ticket()} seatLine="Ticket 2 of 3" mode="share" onClose={noop} />);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("times requests out after 15 seconds", () => {
    expect(SHARE_TIMEOUT_MS).toBe(15_000);
  });

  it.each(["ShareSeatDialog.tsx", "[id]/SeatSharing.tsx"])(
    "%s keeps the share URL out of storage, the page URL and logs",
    (file) => {
      const src = readFileSync(path.resolve(process.cwd(), "src/app/(public)/account/tickets", file), "utf8");
      expect(src).not.toMatch(/localStorage|sessionStorage|indexedDB/);
      expect(src).not.toMatch(/history\.(push|replace)State|location\.(hash|search)|router\./);
      expect(src).not.toMatch(/console\./);
    },
  );

  it("has a screen-reader status line, empty on open", () => {
    const html = renderToStaticMarkup(
      <ShareSeatDialog ticket={ticket({ linkOpen: true })} seatLine="Ticket 2 of 3" mode="manage" onClose={noop} />,
    );
    expect(html).toMatch(/<p role="status" class="sr-only"><\/p>/);
  });
});

describe("shareStatusText", () => {
  it("waits while busy, says Link ready only after a request made a link", () => {
    expect(shareStatusText(true, false, false)).toBe("Please wait…");
    expect(shareStatusText(true, true, true)).toBe("Please wait…");
    expect(shareStatusText(false, true, false)).toBe("");
    expect(shareStatusText(false, true, true)).toBe("Link ready");
    expect(shareStatusText(false, false, true)).toBe("");
  });
});

describe("withLinkOpen (on close, before the refresh)", () => {
  const a = ticket({ id: "a", linkOpen: false });
  const b = ticket({ id: "b", linkOpen: false });

  it("marks the closed ticket's link open, so its card shows Manage link and can't auto-share", () => {
    const next = withLinkOpen({ kind: "list", tickets: [a, b] }, "a", true);
    expect(next).toEqual({ kind: "list", tickets: [{ ...a, linkOpen: true }, b] });
  });

  it("marks it closed after Cancel link", () => {
    const next = withLinkOpen({ kind: "list", tickets: [{ ...a, linkOpen: true }] }, "a", false);
    expect(next).toEqual({ kind: "list", tickets: [a] });
  });

  it("leaves non-list states alone", () => {
    expect(withLinkOpen({ kind: "loading" }, "a", true)).toEqual({ kind: "loading" });
  });
});
