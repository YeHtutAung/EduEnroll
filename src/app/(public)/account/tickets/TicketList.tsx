"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { AccountTicket } from "@/app/api/me/tickets/route";
import { createClient } from "@/lib/supabase/client";
import { useAccountDialog } from "@/components/tenant/AccountDialog";
import { signOutLocal } from "../signOutLocal";
import { groupTickets, ticketCountLabel, eventDateLabel, type ChipTone, type EventSection, type TicketCardModel } from "./ticketGroups";
import { TicketIcon } from "./[id]/brandIcons";
import { linkClass, primaryButton } from "./accountUi";
import ShareSeatDialog from "./ShareSeatDialog";

// ─── /account/tickets: the buyer's account tickets on this site ─────────────
//
// Grid layout (spec 2026-12-01 ticket grid): an event section per event, a
// ticket card per ticket; Share and Manage link open the share pop-up
// (ShareSeatDialog). TicketListView renders a state (static-rendered in
// tests); the default export fetches GET /api/me/tickets and owns the pop-up.
// The list carries no token, QR or key. Logs nothing.

const COPY = {
  heading: "Your tickets",
  loading: "Loading…",
  signInPrompt: "Log in to see your tickets.",
  logIn: "Log in",
  logOut: "Log out",
  empty: "No account tickets for this event site.",
  somethingWrong: "Something went wrong.",
  tryAgain: "Try again",
  viewTicket: "View ticket",
  share: "Share",
  manageLink: "Manage link",
  sharedWithYou: "Shared with you",
  sharedAway: "Shared away",
  cancelled: "Cancelled",
  pastEvents: "Past events",
} satisfies Record<string, string>;

export { linkClass, primaryButton };

export function Card({ children }: { children: ReactNode }) {
  return <div className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm">{children}</div>;
}

/** Where the sign-in button goes; `next` takes effect once /account reads it (plan Task 11). */
export const signInHref = (next: string) => `/account?next=${encodeURIComponent(next)}`;

export { eventDateLabel };

export type TicketListState =
  | { kind: "loading" }
  | { kind: "signedOut" }
  | { kind: "error" }
  | { kind: "list"; tickets: AccountTicket[] };

const CHIP_TONE: Record<ChipTone, string> = {
  success: "bg-green-50 text-green-800",
  warning: "bg-amber-50 text-amber-800",
  accent: "bg-blue-50 text-blue-800",
  neutral: "bg-gray-100 text-gray-700",
};

export type ShareMode = "share" | "manage";
type OnShare = (ticketId: string, mode: ShareMode) => void;

/** Which share button a card shows, if any (spec §4). */
export function shareModeFor(t: AccountTicket): ShareMode | null {
  if (t.role !== "leader" || t.status !== "valid" || !t.canShare) return null;
  return t.linkOpen ? "manage" : "share";
}

const secondaryAction =
  "flex-1 rounded-lg border border-gray-300 px-3 py-2 text-center text-sm font-medium text-gray-800 hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1a6b3c]";
const primaryAction =
  "flex-1 rounded-lg bg-[#1a6b3c] px-3 py-2 text-center text-sm font-semibold text-white hover:bg-[#155d33] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1a6b3c]";

/** A dashed rule with a half-circle notch at each edge (the card clips the outer half). */
function TearLine() {
  return (
    <div className="relative my-4" aria-hidden="true">
      <div className="absolute -left-2.5 -top-2.5 h-5 w-5 rounded-full border border-gray-200 bg-white" />
      <div className="mx-4 border-t-2 border-dashed border-gray-200" />
      <div className="absolute -right-2.5 -top-2.5 h-5 w-5 rounded-full border border-gray-200 bg-white" />
    </div>
  );
}

function TicketCard({ card, onShare }: { card: TicketCardModel; onShare?: OnShare }) {
  const { ticket: t, seatLine, chip } = card;
  const muted = !chip.canView;
  const mode = shareModeFor(t);
  const footer = t.role === "holder" ? COPY.sharedWithYou : t.orderRef ? `Order ${t.orderRef}` : null;
  return (
    <li className="flex flex-col overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm">
      <div className="relative aspect-[4/3] bg-[#1a6b3c]/10">
        {t.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={t.imageUrl}
            alt=""
            loading="lazy"
            className={`absolute inset-0 h-full w-full object-cover${muted ? " grayscale" : ""}`}
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-[#1a6b3c]/60">
            <TicketIcon className="h-12 w-12" />
          </div>
        )}
        <span
          className={`absolute left-3 top-3 max-w-[calc(100%-1.5rem)] truncate rounded-full px-2.5 py-0.5 text-xs font-medium shadow-sm ${CHIP_TONE[chip.tone]}`}
        >
          {chip.text}
        </span>
      </div>
      <div className="px-4 pt-4">
        <p className={`break-words font-semibold ${muted ? "text-gray-500" : "text-gray-900"}`}>{t.tier}</p>
        <p className="text-xs text-gray-500">{seatLine}</p>
        {t.attendeeName ? (
          <p className={`truncate text-sm ${muted ? "text-gray-400" : "text-gray-600"}`}>{t.attendeeName}</p>
        ) : null}
      </div>
      <TearLine />
      <div className="mt-auto px-4 pb-4">
        {footer ? <p className="mb-3 truncate text-xs text-gray-500">{footer}</p> : null}
        {chip.canView ? (
          <div className="flex gap-2">
            <a href={`/account/tickets/${encodeURIComponent(t.id)}`} data-view-for={t.id} className={secondaryAction}>
              {COPY.viewTicket}
            </a>
            {mode ? (
              <button
                type="button"
                data-share-for={t.id}
                aria-label={`${mode === "share" ? COPY.share : COPY.manageLink} – ${t.tier}, ${seatLine}`}
                onClick={() => onShare?.(t.id, mode)}
                className={primaryAction}
              >
                {mode === "share" ? COPY.share : COPY.manageLink}
              </button>
            ) : null}
          </div>
        ) : (
          <p className="text-sm text-gray-500">{t.status === "void" ? COPY.cancelled : COPY.sharedAway}</p>
        )}
      </div>
    </li>
  );
}

function EventSectionView({ section, onShare, level }: { section: EventSection; onShare?: OnShare; level: 2 | 3 }) {
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <section>
      <div className="mb-4 flex items-center gap-3">
        {section.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={section.imageUrl} alt="" className="h-10 w-10 shrink-0 rounded-lg object-cover" />
        ) : null}
        <div className="min-w-0">
          <Heading className="break-words text-lg font-semibold text-gray-900">{section.eventName}</Heading>
          {section.dates ? <p className="text-sm text-gray-500">{section.dates}</p> : null}
        </div>
      </div>
      <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {section.cards.map((card) => (
          <TicketCard key={card.ticket.id} card={card} onShare={onShare} />
        ))}
      </ul>
    </section>
  );
}

function Body({
  state,
  onRetry,
  onLogIn,
  now,
  onShare,
}: {
  state: TicketListState;
  onRetry: () => void;
  onLogIn?: () => void;
  now?: number;
  onShare?: OnShare;
}) {
  switch (state.kind) {
    case "loading":
      return (
        <Card>
          <p className="text-center text-sm text-gray-500">{COPY.loading}</p>
        </Card>
      );
    case "signedOut":
      return (
        <Card>
          <p className="mb-4 text-center text-sm text-gray-700">{COPY.signInPrompt}</p>
          <a
            href={signInHref("/account/tickets")}
            onClick={
              onLogIn
                ? (e) => {
                    e.preventDefault();
                    onLogIn();
                  }
                : undefined
            }
            className={primaryButton}
          >
            {COPY.logIn}
          </a>
        </Card>
      );
    case "error":
      return (
        <Card>
          <div role="alert" className="mb-4 text-center text-sm text-gray-700">
            {COPY.somethingWrong}
          </div>
          <button type="button" onClick={onRetry} className={primaryButton}>
            {COPY.tryAgain}
          </button>
        </Card>
      );
    case "list": {
      if (state.tickets.length === 0) {
        return (
          <Card>
            <p className="text-center text-sm text-gray-600">{COPY.empty}</p>
          </Card>
        );
      }
      const sections = groupTickets(state.tickets, now);
      const upcoming = sections.filter((s) => !s.past);
      const past = sections.filter((s) => s.past);
      return (
        <div className="space-y-10">
          {upcoming.map((s) => (
            <EventSectionView key={s.eventId} section={s} onShare={onShare} level={2} />
          ))}
          {past.length > 0 ? (
            <div className="space-y-10 border-t border-gray-200 pt-8">
              <h2 className="text-lg font-semibold text-gray-500">{COPY.pastEvents}</h2>
              {past.map((s) => (
                <EventSectionView key={s.eventId} section={s} onShare={onShare} level={3} />
              ))}
            </div>
          ) : null}
        </div>
      );
    }
  }
}

export function TicketListView({
  state,
  onRetry,
  onLogIn,
  onLogOut,
  now,
  onShare,
}: {
  state: TicketListState;
  onRetry: () => void;
  onLogIn?: () => void;
  onLogOut?: () => void;
  /** ms; tests pin it. Defaults to the current time. */
  now?: number;
  onShare?: OnShare;
}) {
  const grid = state.kind === "list" && state.tickets.length > 0;
  const events = state.kind === "list" ? new Set(state.tickets.map((t) => t.eventId)).size : 0;
  return (
    <div className={grid ? "" : "mx-auto max-w-md"}>
      <div className={grid ? "mb-8" : "mb-8 text-center"}>
        <h1 id="tickets-heading" tabIndex={-1} className="text-2xl font-bold text-gray-900 outline-none">
          {COPY.heading}
        </h1>
        {state.kind === "list" && grid ? (
          <p className="mt-1 text-sm text-gray-500">{ticketCountLabel(state.tickets.length, events)}</p>
        ) : null}
      </div>
      <Body state={state} onRetry={onRetry} onLogIn={onLogIn} now={now} onShare={onShare} />
      {state.kind === "list" || state.kind === "error" ? (
        <p className="mt-10 text-center">
          <button type="button" onClick={onLogOut} className={linkClass}>
            {COPY.logOut}
          </button>
        </p>
      ) : null}
    </div>
  );
}

/** Reads a GET /api/me/tickets body; anything malformed is null. */
export async function readTicketList(res: Response): Promise<AccountTicket[] | null> {
  try {
    const body: unknown = await res.json();
    const list = (body as { tickets?: unknown } | null)?.tickets;
    return Array.isArray(list) ? (list as AccountTicket[]) : null;
  } catch {
    return null;
  }
}

/** One GET /api/me/tickets, as a list state. */
export async function loadTicketList(): Promise<TicketListState> {
  try {
    const res = await fetch("/api/me/tickets", { cache: "no-store", credentials: "same-origin" });
    if (res.status === 401) return { kind: "signedOut" };
    if (!res.ok) return { kind: "error" };
    const tickets = await readTicketList(res);
    return tickets ? { kind: "list", tickets } : { kind: "error" };
  } catch {
    return { kind: "error" };
  }
}

/**
 * The background refresh after the share pop-up closes: a new list (or being
 * signed out) replaces the screen; a failed refresh keeps the list shown.
 */
export function refreshedState(prev: TicketListState, next: TicketListState): TicketListState {
  return next.kind === "list" || next.kind === "signedOut" ? next : prev;
}

/**
 * On close, before the refresh: the closed ticket shows the link state the
 * pop-up ended with, so a failed or slow refresh can't leave a stale Share
 * that would auto-make a new link and break the one already sent.
 */
export function withLinkOpen(state: TicketListState, id: string, linkOpen: boolean): TicketListState {
  if (state.kind !== "list") return state;
  return { ...state, tickets: state.tickets.map((t) => (t.id === id ? { ...t, linkOpen } : t)) };
}

function elementFor(attr: "data-share-for" | "data-view-for", id: string): HTMLElement | null {
  return Array.from(document.querySelectorAll<HTMLElement>(`[${attr}]`)).find((el) => el.getAttribute(attr) === id) ?? null;
}

/**
 * After the refresh that follows the pop-up: move focus again only if the
 * element that had it is gone (focus fell back to the body, or nowhere), so a
 * late refresh never takes focus from where the buyer moved it.
 */
export function shouldRefocus(active: Element | null, body: Element): boolean {
  return active === null || active === body;
}

/** On close, and after the refresh if needed: the card's share button, else View ticket, else the heading. */
function focusAfterShare(id: string) {
  const target = elementFor("data-share-for", id) ?? elementFor("data-view-for", id) ?? document.getElementById("tickets-heading");
  target?.focus();
}

export default function TicketList() {
  const dialog = useAccountDialog();
  const [state, setState] = useState<TicketListState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });
    void loadTicketList().then((next) => {
      if (!cancelled) setState(next);
    });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const logIn = useCallback(() => {
    if (dialog) dialog.open({ after: "tickets" });
    else window.location.assign(signInHref("/account/tickets"));
  }, [dialog]);
  const logOut = useCallback(async () => {
    await signOutLocal(createClient(), document);
    window.location.assign("/account");
  }, []);

  // The ticket and its seat line are a snapshot taken on open, so a background
  // refresh that drops the ticket can't unmount the pop-up mid-request.
  const [sharing, setSharing] = useState<{ ticket: AccountTicket; seatLine: string; mode: ShareMode } | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  // Bumped on every open and close: only the latest close's refresh may update the list or move focus.
  const refreshSeq = useRef(0);

  const openShare = useCallback(
    (id: string, mode: ShareMode) => {
      if (state.kind !== "list") return;
      const card = groupTickets(state.tickets).flatMap((s) => s.cards).find((c) => c.ticket.id === id);
      if (!card) return;
      refreshSeq.current += 1;
      setFocusId(null); // a refresh still in flight from an earlier pop-up must not move focus
      setSharing({ ticket: card.ticket, seatLine: card.seatLine, mode });
    },
    [state],
  );
  const closeShare = useCallback((linkOpen: boolean) => {
    const closed = sharing;
    setSharing(null);
    if (!closed) return;
    const id = closed.ticket.id;
    setState((prev) => withLinkOpen(prev, id, linkOpen));
    // Focus goes back to the card now (the list is still on screen) ...
    focusAfterShare(id);
    const seq = (refreshSeq.current += 1);
    // ... and the background refresh may move it again only if that element went away.
    void loadTicketList().then((next) => {
      // A pop-up opened or closed since: this answer is older than the screen's state, drop it.
      if (seq !== refreshSeq.current) return;
      setState((prev) => refreshedState(prev, next));
      setFocusId(id);
    });
  }, [sharing]);

  useEffect(() => {
    if (!focusId || sharing) return;
    if (shouldRefocus(document.activeElement, document.body)) focusAfterShare(focusId);
    setFocusId(null);
  }, [focusId, sharing, state]);

  return (
    <>
      <TicketListView
        state={state}
        onRetry={retry}
        onLogIn={logIn}
        onLogOut={() => {
          void logOut();
        }}
        onShare={openShare}
      />
      {sharing ? (
        <ShareSeatDialog
          key={sharing.ticket.id}
          ticket={sharing.ticket}
          seatLine={sharing.seatLine}
          mode={sharing.mode}
          onClose={closeShare}
        />
      ) : null}
    </>
  );
}
