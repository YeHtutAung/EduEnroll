"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Card,
  eventDateLabel,
  linkClass,
  primaryButton,
  signInHref,
} from "@/app/(public)/account/tickets/TicketList";
import {
  decide,
  finishClaim,
  readClaimToken,
  readPreview,
  submitClaim,
  takeClaimToken,
  type ClaimSeatState,
} from "./claimFlow";

// ─── /t/claim: a friend claims a shared seat (plan 4, Task 12) ──────────────
//
// ClaimSeatView renders a state (static-rendered in tests) and is never handed
// the token. The default export reads the token that STRIP_FRAGMENT_JS stored
// (running the same strip as a backup if the fragment is still there),
// previews the seat, and claims it on "Claim this seat". The token is sent
// only to the two claim endpoints and forgotten as soon as the claim answers,
// except a 401, which keeps it for the sign-in round trip (or as soon as the
// preview says the link no longer works). Logs nothing.

const COPY = {
  heading: "Claim a seat",
  loading: "Loading…",
  ticket: "Ticket",
  claim: "Claim this seat",
  claiming: "Claiming…",
  signInTitle: "Sign in to claim this seat",
  signIn: "Sign in",
  explain: "Sign in with the email you want this seat on. The seat moves to your account and works only on your phone.",
  gone: "This link no longer works.",
  goneHelp: "Ask the person who shared it for a new link. If you shared it, it's still your seat.",
  noToken: "Open the link again from the message you received.",
  limited: "Too many tries. Try again later.",
  somethingWrong: "Something went wrong. Try again.",
  reopenLink: "Open the link again to try again.",
  tryAgain: "Try again",
  myTickets: "My tickets",
} as const;

function Problem({ copy, canRetry, onRetry }: { copy: string; canRetry: boolean; onRetry: () => void }) {
  return (
    <Card>
      <div role="alert" className="mb-4 text-center text-sm text-gray-700">
        {copy}
      </div>
      {canRetry ? (
        <button type="button" onClick={onRetry} className={primaryButton}>
          {COPY.tryAgain}
        </button>
      ) : (
        <p className="text-center text-sm text-gray-600">
          {COPY.reopenLink}
        </p>
      )}
    </Card>
  );
}

function Body({ state, onClaim, onRetry }: { state: ClaimSeatState; onClaim: () => void; onRetry: () => void }) {
  switch (state.kind) {
    case "loading":
      return (
        <Card>
          <p className="text-center text-sm text-gray-500">
            {COPY.loading}
          </p>
        </Card>
      );
    case "ready": {
      const { preview, claiming } = state;
      const date = eventDateLabel(preview.eventDate, null);
      return (
        <Card>
          <h2 className="text-lg font-semibold text-gray-900">{preview.eventName}</h2>
          {date ? <p className="text-sm text-gray-500">{date}</p> : null}
          <p className="mt-3 font-semibold text-gray-900">
            {preview.tier} · {COPY.ticket} {preview.seatNo}
          </p>
          <p className="mt-4 mb-4 text-sm text-gray-700">
            {COPY.explain}
          </p>
          <button type="button" onClick={onClaim} disabled={claiming} className={primaryButton}>
            {claiming ? COPY.claiming : COPY.claim}
          </button>
        </Card>
      );
    }
    case "signIn":
      return (
        <Card>
          <p className="mb-2 text-center font-semibold text-gray-900">
            {COPY.signInTitle}
          </p>
          <p className="mb-4 text-center text-sm text-gray-700">
            {COPY.explain}
          </p>
          <a href={signInHref("/t/claim")} className={primaryButton}>
            {COPY.signIn}
          </a>
        </Card>
      );
    case "gone":
      return (
        <Card>
          <p className="mb-2 text-center font-semibold text-gray-900">
            {COPY.gone}
          </p>
          <p className="text-center text-sm text-gray-700">
            {COPY.goneHelp}
          </p>
        </Card>
      );
    case "noToken":
      return (
        <Card>
          <p className="text-center text-sm text-gray-700">
            {COPY.noToken}
          </p>
        </Card>
      );
    case "limited":
      return <Problem copy={COPY.limited} canRetry={state.canRetry} onRetry={onRetry} />;
    case "error":
      return <Problem copy={COPY.somethingWrong} canRetry={state.canRetry} onRetry={onRetry} />;
  }
}

export function ClaimSeatView({
  state,
  onClaim,
  onRetry,
}: {
  state: ClaimSeatState;
  onClaim: () => void;
  onRetry: () => void;
}) {
  return (
    <div className="mx-auto max-w-md">
      <div className="mb-8 text-center">
        <h1 className="text-2xl font-bold text-gray-900">{COPY.heading}</h1>
      </div>
      <Body state={state} onClaim={onClaim} onRetry={onRetry} />
      <p className="mt-6 text-center">
        <a href="/account/tickets" className={linkClass}>
          {COPY.myTickets}
        </a>
      </p>
    </div>
  );
}

const postToken = (url: string, token: string) =>
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
    cache: "no-store",
    credentials: "same-origin",
  });

export default function ClaimSeat() {
  const [state, setState] = useState<ClaimSeatState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const busy = useRef(false);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  // Preview: what the seat is, or why the link can't be claimed.
  useEffect(() => {
    let cancelled = false;
    // Backup strip: if the inline script didn't run (a client-side render),
    // the fragment is still in the URL; take it out before reading the token.
    const token = takeClaimToken();
    if (!token) {
      setState({ kind: "noToken" });
      return;
    }
    setState({ kind: "loading" });
    (async () => {
      let next: ClaimSeatState;
      try {
        const res = await postToken("/api/me/tickets/claim/preview", token);
        switch (decide(res.status)) {
          case "ready": {
            const preview = readPreview(await res.json().catch(() => null));
            next = preview ? { kind: "ready", preview, claiming: false } : { kind: "error", canRetry: true };
            break;
          }
          case "signIn":
            // The token stays stored across the sign-in; /account sends the buyer back here.
            next = { kind: "signIn" };
            break;
          case "gone":
            finishClaim();
            next = { kind: "gone" };
            break;
          case "limited":
            next = { kind: "limited", canRetry: true };
            break;
          default:
            next = { kind: "error", canRetry: true };
        }
      } catch {
        next = { kind: "error", canRetry: true };
      }
      if (!cancelled) setState(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const claim = useCallback(async () => {
    if (busy.current || state.kind !== "ready") return;
    const token = readClaimToken();
    if (!token) {
      setState({ kind: "noToken" });
      return;
    }
    busy.current = true;
    setState({ ...state, claiming: true });
    // No answer or 401 keeps the token (retry / sign-in); any other answer forgets it.
    const result = await submitClaim(token, postToken);
    if ("redirect" in result) {
      window.location.replace(result.redirect);
      return;
    }
    busy.current = false;
    setState(result.state);
  }, [state]);

  return <ClaimSeatView state={state} onClaim={() => void claim()} onRetry={retry} />;
}
