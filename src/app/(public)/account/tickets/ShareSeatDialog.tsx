"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AccountTicket } from "@/app/api/me/tickets/route";
import SeatSharing from "./[id]/SeatSharing";

// ─── The share pop-up on /account/tickets (spec 2026-12-01 ticket grid §5) ──
//
// Wraps the ticket page's SeatSharing: no new sharing code or request. Share
// opens it with autoShare (the link is made on open); Manage link without.
// It can't close while a request runs, and its requests give up after 15 s.
// The mechanics copy AccountDialog (backdrop mousedown guard, Escape, Tab
// trap, no body scroll, focus the panel on open), except focus on close: the
// list moves focus after its refresh. The share URL lives only in
// SeatSharing's state and goes when this closes. Logs nothing.

export const SHARE_TIMEOUT_MS = 15_000;

const COPY = {
  heading: "Share this seat",
  newLink: "Make a new link",
  close: "Close",
  working: "Please wait…",
  linkReady: "Link ready",
} as const;

/** The screen-reader status line: waiting while a request runs, then "Link ready" when one made a link. */
export function shareStatusText(busy: boolean, linkOpen: boolean, settledOnce: boolean): string {
  if (busy) return COPY.working;
  return settledOnce && linkOpen ? COPY.linkReady : "";
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export default function ShareSeatDialog({
  ticket,
  seatLine,
  mode,
  onClose,
}: {
  ticket: AccountTicket;
  seatLine: string;
  mode: "share" | "manage";
  /** Called with whether a link is open now, so the list can show Manage link before its refresh lands. */
  onClose: (linkOpen: boolean) => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const downOnBackdrop = useRef(false);
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const linkOpenRef = useRef(ticket.linkOpen);
  const [linkOpen, setLinkOpen] = useState(ticket.linkOpen);
  // A request has run and settled in this pop-up (so "Link ready" is news, not the state on open).
  const [settledOnce, setSettledOnce] = useState(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const close = useCallback(() => {
    if (!busyRef.current) onCloseRef.current(linkOpenRef.current);
  }, []);
  const onBusyChange = useCallback((b: boolean) => {
    if (busyRef.current && !b) setSettledOnce(true);
    busyRef.current = b;
    setBusy(b);
  }, []);
  const onLinkOpenChange = useCallback((open: boolean) => {
    linkOpenRef.current = open;
    setLinkOpen(open);
  }, []);

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        close();
        return;
      }
      if (e.key === "Tab") {
        const panel = panelRef.current;
        if (!panel) return;
        const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
        if (items.length === 0) {
          e.preventDefault();
          panel.focus();
          return;
        }
        const first = items[0];
        const last = items[items.length - 1];
        const active = document.activeElement;
        const inside = active instanceof Node && panel.contains(active);
        if (e.shiftKey && (!inside || active === first || active === panel)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (!inside || active === last)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [close]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onMouseDown={(e) => {
        downOnBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        const fromBackdrop = downOnBackdrop.current;
        downOnBackdrop.current = false;
        if (fromBackdrop && e.target === e.currentTarget) close();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="share-seat-heading"
        tabIndex={-1}
        className="relative max-h-[90dvh] overscroll-contain w-full max-w-md overflow-y-auto rounded-2xl bg-white p-6 shadow-xl outline-none"
      >
        <button
          type="button"
          aria-label={COPY.close}
          onClick={close}
          disabled={busy}
          className="absolute right-1 top-1 flex h-11 w-11 items-center justify-center rounded text-xl leading-none text-gray-500 hover:text-gray-900 disabled:opacity-30"
        >
          ×
        </button>
        <h2 id="share-seat-heading" className="pr-8 text-lg font-semibold text-gray-900">
          {COPY.heading}
        </h2>
        <p className="mt-1 text-sm text-gray-500">
          {ticket.tier} · {seatLine}
        </p>
        <p role="status" className="sr-only">
          {shareStatusText(busy, linkOpen, settledOnce)}
        </p>
        <SeatSharing
          ticket={ticket}
          autoShare={mode === "share"}
          onBusyChange={onBusyChange}
          onLinkOpenChange={onLinkOpenChange}
          shareLabel={COPY.newLink}
          requestTimeoutMs={SHARE_TIMEOUT_MS}
        />
      </div>
    </div>
  );
}
