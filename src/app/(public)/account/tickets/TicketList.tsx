"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { AccountTicket } from "@/app/api/me/tickets/route";
import { createClient } from "@/lib/supabase/client";
import { useAccountDialog } from "@/components/tenant/AccountDialog";
import { signOutLocal } from "../signOutLocal";
import { eventDateLabel, groupTickets, type ChipTone, type EventGroup, type TicketRowModel } from "./ticketGroups";

// ─── /account/tickets: the buyer's account tickets on this site ─────────────
//
// Layout 3A (spec 2026-11-29 buyer UI §6): one card per event, then a line per
// order, then a row per ticket with its status chip. TicketListView renders a
// state (static-rendered in tests); the default export only fetches
// GET /api/me/tickets and wires Log in / Log out. The list carries no token,
// QR or key: each ticket's live QR is on /account/tickets/<id>. Logs nothing.

// Still imported by LiveTicket, SeatSharing and ClaimSeat; removed in plan Task 7.
export type Bilingual = { en: string; mm: string };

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
} satisfies Record<string, string>;

export const primaryButton =
  "inline-block w-full rounded-lg bg-[#1a6b3c] px-5 py-3 text-center text-sm font-semibold text-white hover:bg-[#155d33] transition-colors disabled:opacity-50 disabled:cursor-not-allowed";
export const linkClass = "text-sm font-medium text-[#1a6b3c] underline hover:text-[#155d33]";

export function Text({ copy, className = "" }: { copy: Bilingual; className?: string }) {
  return (
    <>
      <span className={className}>{copy.en}</span>
      <span className={`font-myanmar block ${className}`}>{copy.mm}</span>
    </>
  );
}

export function Inline({ copy }: { copy: Bilingual }) {
  return (
    <>
      {copy.en} / <span className="font-myanmar">{copy.mm}</span>
    </>
  );
}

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

function TicketRow({ row }: { row: TicketRowModel }) {
  const { ticket: t, seatLine, chip } = row;
  return (
    <li className="flex items-center justify-between gap-3 border-t border-gray-200 px-4 py-3">
      <div className="min-w-0">
        <p className="font-medium text-gray-900">{t.tier}</p>
        <p className="text-xs text-gray-500">{seatLine}</p>
        {t.attendeeName ? <p className="truncate text-sm text-gray-600">{t.attendeeName}</p> : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${CHIP_TONE[chip.tone]}`}>{chip.text}</span>
        {chip.canView ? (
          <a
            href={`/account/tickets/${encodeURIComponent(t.id)}`}
            className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm font-medium hover:bg-gray-50"
          >
            {COPY.viewTicket}
          </a>
        ) : null}
      </div>
    </li>
  );
}

function EventCard({ group }: { group: EventGroup }) {
  return (
    <section className="overflow-hidden rounded-xl border border-gray-200 bg-white p-0 shadow-sm">
      <div className="flex gap-3 border-b border-gray-200 p-4">
        {group.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={group.imageUrl} alt="" className="h-14 w-14 shrink-0 rounded-lg object-cover" />
        ) : (
          <div className="h-14 w-14 shrink-0 rounded-lg bg-gray-100" aria-hidden="true" />
        )}
        <div className="min-w-0">
          <h2 className="font-semibold text-gray-900">{group.eventName}</h2>
          {group.dates ? <p className="text-sm text-gray-500">{group.dates}</p> : null}
        </div>
      </div>
      {group.orders.map((o) => (
        <div key={o.orderRef}>
          <p className="px-4 pt-3 text-xs text-gray-500">
            {o.label} · {o.count} {o.count === 1 ? "ticket" : "tickets"}
          </p>
          <ul className="mt-3">
            {o.rows.map((row) => (
              <TicketRow key={row.ticket.id} row={row} />
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

function Body({
  state,
  onRetry,
  onLogIn,
}: {
  state: TicketListState;
  onRetry: () => void;
  onLogIn?: () => void;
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
    case "list":
      if (state.tickets.length === 0) {
        return (
          <Card>
            <p className="text-center text-sm text-gray-600">{COPY.empty}</p>
          </Card>
        );
      }
      return (
        <div className="space-y-6">
          {groupTickets(state.tickets).map((g) => (
            <EventCard key={g.eventId} group={g} />
          ))}
        </div>
      );
  }
}

export function TicketListView({
  state,
  onRetry,
  onLogIn,
  onLogOut,
}: {
  state: TicketListState;
  onRetry: () => void;
  onLogIn?: () => void;
  onLogOut?: () => void;
}) {
  return (
    <div className="mx-auto max-w-md">
      <div className="mb-8 text-center">
        <h1 className="text-2xl font-bold text-gray-900">{COPY.heading}</h1>
      </div>
      <Body state={state} onRetry={onRetry} onLogIn={onLogIn} />
      {state.kind === "list" ? (
        <p className="mt-6 text-center">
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

export default function TicketList() {
  const dialog = useAccountDialog();
  const [state, setState] = useState<TicketListState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });
    (async () => {
      let next: TicketListState;
      try {
        const res = await fetch("/api/me/tickets", { cache: "no-store", credentials: "same-origin" });
        if (res.status === 401) next = { kind: "signedOut" };
        else if (!res.ok) next = { kind: "error" };
        else {
          const tickets = await readTicketList(res);
          next = tickets ? { kind: "list", tickets } : { kind: "error" };
        }
      } catch {
        next = { kind: "error" };
      }
      if (!cancelled) setState(next);
    })();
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

  return (
    <TicketListView
      state={state}
      onRetry={retry}
      onLogIn={logIn}
      onLogOut={() => {
        void logOut();
      }}
    />
  );
}
