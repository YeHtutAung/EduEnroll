"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type Ref } from "react";
import type { AccountTicket } from "@/app/api/me/tickets/route";
import { primaryButton } from "../accountUi";
import { CopyIcon, MessengerIcon, MoreIcon, TelegramIcon, ViberIcon } from "./brandIcons";
import { canShareSheet, isPhoneUserAgent, shareSheet, shareTargets } from "./shareTargets";

// ─── Seat sharing on /account/tickets/[id] (design 6.4, plan 4 Task 11) ─────
//
// SeatSharingView renders a state (static-rendered in tests); the default
// export runs the requests:
//   Share       POST   /api/me/tickets/<id>/share     → { url, expiresAt }
//   Cancel link DELETE /api/me/tickets/<id>/share
//   Give back   POST   /api/me/tickets/<id>/give-back → back to /account/tickets
// A 404 from any of them means the seat can't be shared or given back any
// more: the buttons go and a short line says so.
//
// The share URL carries the link's secret in its fragment. It lives only in
// this component's React state and is shown only in the read-only field right
// after the leader creates it: never in storage, a log, analytics or the page
// URL. A reload forgets it; the leader then sees "Link sent" and can cancel or
// make a new link. This file logs nothing.

const COPY = {
  share: "Share this seat",
  shareHelp: "Send the link to one friend. They sign in and claim the seat on their own phone.",
  newLinkReplaces: "A new link replaces the one you sent.",
  linkSent: "Link sent",
  shareLink: "Share link",
  copy: "Copy",
  copied: "Copied",
  cancelLink: "Cancel link",
  sharingCloses: "Sharing closes",
  yangonTime: "Myanmar time",
  giveBackTo: "Give back to",
  confirmGiveBack: "Give this seat back? Your QR stops working.",
  yesGiveBack: "Yes, give it back",
  keep: "Keep it",
  closed: "Sharing has closed for this event.",
  gone: "This seat can't be shared or given back any more.",
  tooMany: "Too many tries. Try again later.",
  somethingWrong: "Something went wrong. Try again.",
  more: "More",
  // {event} is replaced with the event's name, or with anEvent.
  shareMessage: "I'm sharing a seat for {event} with you. Open this link to claim it:",
  anEvent: "an event",
} as const;

/**
 * The text sent with the share link (the link itself is sent whole, beside
 * it). The API falls back to "Event" when it has no name, so that counts as
 * no name too.
 */
export function shareMessage(eventName: string | null | undefined): string {
  const name = eventName?.trim();
  const known = name && name !== "Event" ? name : null;
  return COPY.shareMessage.replace("{event}", known ?? COPY.anEvent);
}

/** The pop-up's Share: make the link on open, once, only when the button would. */
export function shouldAutoShare(autoShare: boolean, t: AccountTicket, alreadyRan: boolean): boolean {
  return autoShare && !alreadyRan && t.role === "leader" && t.canShare && !t.linkOpen && t.status === "valid";
}

const secondaryButton =
  "inline-block w-full rounded-lg border border-gray-300 bg-white px-5 py-3 text-center text-sm font-semibold text-gray-800 hover:bg-gray-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed";

/** "19 Dec 2026, 00:00" in Asia/Yangon, as the SQL cutoff is. Display only. */
export function shareClosesLabel(unixSeconds: number): string {
  const d = new Date(unixSeconds * 1000);
  const date = d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Yangon" });
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Asia/Yangon" });
  return `${date}, ${time}`;
}

export interface SharingUi {
  /** The share URL, only right after this page created it. Never persisted. */
  url: string | null;
  /** An open link exists: the list's linkOpen, then whatever this page did since. */
  linkOpen: boolean;
  busy: boolean;
  error: "limited" | "generic" | null;
  confirmingGiveBack: boolean;
  copied: boolean;
  /** Share, cancel or give-back answered 404: the seat can't be shared or given back any more. */
  gone: boolean;
}

export const initialSharingUi = (ticket: AccountTicket): SharingUi => ({
  url: null,
  linkOpen: ticket.linkOpen,
  busy: false,
  error: null,
  confirmingGiveBack: false,
  copied: false,
  gone: false,
});

export interface SeatSharingViewProps {
  ticket: AccountTicket;
  ui: SharingUi;
  onShare: () => void;
  onCancelLink: () => void;
  onCopy: () => void;
  onAskGiveBack: () => void;
  onConfirmGiveBack: () => void;
  onKeep: () => void;
  urlInputRef?: Ref<HTMLInputElement>;
  /** Unix seconds; tests pin it. Defaults to the current time. */
  now?: number;
  /** Known only after mount (user agent); false on the server render. Shows Viber and Messenger. */
  isPhone?: boolean;
  /** navigator.share exists; known only after mount. Shows "More". */
  shareSheetAvailable?: boolean;
  onShareSheet?: () => void;
  /** The primary share button's text; defaults to "Share this seat". */
  shareLabel?: string;
}

const appTile =
  "flex w-16 flex-col items-center gap-1 rounded-lg p-1 text-xs font-medium text-gray-700 hover:text-gray-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1a6b3c]";
const appCircle = "flex h-11 w-11 items-center justify-center rounded-full";

function ShareToApps({ url, eventName, isPhone, shareSheetAvailable, onShareSheet }: {
  url: string;
  eventName: string;
  isPhone: boolean;
  shareSheetAvailable: boolean;
  onShareSheet?: () => void;
}) {
  const links = shareTargets(url, shareMessage(eventName));
  return (
    <div className="mt-3 flex flex-wrap justify-center gap-3">
      {isPhone ? (
        <>
          <a href={links.messenger} className={appTile}>
            <span className={`${appCircle} bg-[#0084FF]`}>
              <MessengerIcon className="h-6 w-6 text-white" />
            </span>
            Messenger
          </a>
          <a href={links.viber} className={appTile}>
            <span className={`${appCircle} bg-[#7360F2]`}>
              <ViberIcon className="h-6 w-6 text-white" />
            </span>
            Viber
          </a>
        </>
      ) : null}
      <a href={links.telegram} target="_blank" rel="noopener noreferrer" className={appTile}>
        <TelegramIcon className="h-11 w-11 text-[#26A5E4]" />
        Telegram
      </a>
      {shareSheetAvailable && onShareSheet ? (
        <button type="button" onClick={onShareSheet} className={appTile}>
          <span className={`${appCircle} bg-gray-200`}>
            <MoreIcon className="h-6 w-6 text-gray-700" />
          </span>
          {COPY.more}
        </button>
      ) : null}
    </div>
  );
}

function ClosesAt({ at }: { at: number | null }) {
  if (at === null) return null;
  const when = shareClosesLabel(at);
  return (
    <p className="mt-2 text-center text-xs text-gray-500">
      {COPY.sharingCloses} {when} ({COPY.yangonTime})
    </p>
  );
}

function ErrorLine({ error }: { error: SharingUi["error"] }) {
  if (!error) return null;
  return (
    <div role="alert" className="mb-3 text-center text-sm text-red-800">
      {error === "limited" ? COPY.tooMany : COPY.somethingWrong}
    </div>
  );
}

function LeaderSharing(props: SeatSharingViewProps) {
  const { ticket, ui } = props;
  return (
    <>
      <ErrorLine error={ui.error} />
      {ui.url ? (
        <div className="mb-3">
          <label htmlFor="share-link" className="mb-1 block text-xs font-medium text-gray-600">
            {COPY.shareLink}
          </label>
          <div className="flex gap-2">
            <input
              id="share-link"
              ref={props.urlInputRef}
              type="text"
              readOnly
              value={ui.url}
              autoComplete="off"
              spellCheck={false}
              onFocus={(e) => e.currentTarget.select()}
              className="min-w-0 flex-1 rounded-lg border border-gray-300 bg-gray-50 px-3 py-2 text-xs text-gray-900"
            />
            <button
              type="button"
              onClick={props.onCopy}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#1a6b3c] px-4 py-2 text-sm font-semibold text-white hover:bg-[#155d33]"
            >
              <CopyIcon className="h-4 w-4" />
              {ui.copied ? COPY.copied : COPY.copy}
            </button>
          </div>
          <ShareToApps
            url={ui.url}
            eventName={ticket.eventName}
            isPhone={props.isPhone ?? false}
            shareSheetAvailable={props.shareSheetAvailable ?? false}
            onShareSheet={props.onShareSheet}
          />
        </div>
      ) : ui.linkOpen ? (
        <p className="mb-3 text-center text-sm font-medium text-gray-800">
          {COPY.linkSent}
        </p>
      ) : null}
      {ui.linkOpen ? (
        <button type="button" onClick={props.onCancelLink} disabled={ui.busy} className={`mb-2 ${secondaryButton}`}>
          {COPY.cancelLink}
        </button>
      ) : null}
      {ui.url ? null : (
        <>
          <button type="button" onClick={props.onShare} disabled={ui.busy} className={primaryButton}>
            {props.shareLabel ?? COPY.share}
          </button>
          <p className="mt-2 text-center text-xs text-gray-600">
            {ui.linkOpen ? COPY.newLinkReplaces : COPY.shareHelp}
          </p>
        </>
      )}
      <ClosesAt at={ticket.shareClosesAt} />
    </>
  );
}

function HolderGiveBack(props: SeatSharingViewProps) {
  const { ticket, ui } = props;
  const leader = ticket.leaderEmail ?? "";
  return (
    <>
      <ErrorLine error={ui.error} />
      {ui.confirmingGiveBack ? (
        <>
          <p className="mb-3 text-center text-sm font-medium text-gray-900">
            {COPY.confirmGiveBack}
          </p>
          <button type="button" onClick={props.onConfirmGiveBack} disabled={ui.busy} className={`mb-2 ${primaryButton}`}>
            {COPY.yesGiveBack}
          </button>
          <button type="button" onClick={props.onKeep} disabled={ui.busy} className={secondaryButton}>
            {COPY.keep}
          </button>
        </>
      ) : (
        <button type="button" onClick={props.onAskGiveBack} disabled={ui.busy} className={secondaryButton}>
          {COPY.giveBackTo} {leader}
        </button>
      )}
      <ClosesAt at={ticket.shareClosesAt} />
    </>
  );
}

function Note({ copy }: { copy: string }) {
  return (
    <p className="text-center text-sm text-gray-600">
      {copy}
    </p>
  );
}

export function SeatSharingView(props: SeatSharingViewProps) {
  const { ticket, ui } = props;
  if (ticket.status !== "valid") return null;
  const now = props.now ?? Math.floor(Date.now() / 1000);
  let body;
  if (ui.gone) body = <Note copy={COPY.gone} />;
  else if (ticket.role === "leader" && ticket.canShare) body = <LeaderSharing {...props} />;
  else if (ticket.role === "holder" && ticket.canGiveBack) body = <HolderGiveBack {...props} />;
  // "Closed" only once the cutoff has passed. Other no-action seats (admitted,
  // or a holder whose leader is gone) show nothing.
  else if (ticket.shareClosesAt !== null && now >= ticket.shareClosesAt) body = <Note copy={COPY.closed} />;
  else return null;
  return <div className="mt-4 rounded-lg border border-gray-200 p-4">{body}</div>;
}

// ─── Requests ───────────────────────────────────────────────────────────────

/**
 * An abort signal that fires `ms` after the request starts. The deadline covers
 * the whole request, body read included; a timer that fires after the request
 * finished aborts nothing that is still running.
 */
function timeoutSignal(ms: number): AbortSignal | undefined {
  if (typeof AbortSignal === "undefined") return undefined;
  if (typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
  // Older in-app browsers lack AbortSignal.timeout.
  if (typeof AbortController === "undefined") return undefined;
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

const send = (url: string, method: "POST" | "DELETE", timeoutMs?: number) => {
  const signal = timeoutMs ? timeoutSignal(timeoutMs) : undefined;
  return fetch(url, {
    method,
    cache: "no-store",
    credentials: "same-origin",
    ...(signal ? { signal } : {}),
  });
};

const errorFor = (status: number): SharingUi["error"] => (status === 429 ? "limited" : "generic");

/** A 404 from any of the three: the seat can't be shared or given back any more. */
const GONE: Partial<SharingUi> = {
  busy: false,
  error: null,
  gone: true,
  url: null,
  linkOpen: false,
  confirmingGiveBack: false,
  copied: false,
};

const failed = (status: number): Partial<SharingUi> =>
  status === 404 ? GONE : { busy: false, error: errorFor(status) };

/**
 * The default export's request handlers, separate so tests can drive them
 * without a DOM. `patch` merges into the UI state; `goTo` navigates.
 * `requestTimeoutMs`: abort each request after this long; an abort lands in the
 * catch as the generic error. The pop-up sets it; the ticket page doesn't.
 */
export function sharingRequests(
  ticketId: string,
  patch: (next: Partial<SharingUi>) => void,
  goTo: (href: string) => void = (href) => window.location.assign(href),
  requestTimeoutMs?: number,
) {
  const base = `/api/me/tickets/${encodeURIComponent(ticketId)}`;
  return {
    async share() {
      patch({ busy: true, error: null, copied: false });
      try {
        const res = await send(`${base}/share`, "POST", requestTimeoutMs);
        if (!res.ok) return patch(failed(res.status));
        const b = (await res.json()) as { url?: unknown };
        if (typeof b.url !== "string") return patch({ busy: false, error: "generic" });
        patch({ busy: false, url: b.url, linkOpen: true });
      } catch {
        patch({ busy: false, error: "generic" });
      }
    },
    async cancelLink() {
      patch({ busy: true, error: null });
      try {
        const res = await send(`${base}/share`, "DELETE", requestTimeoutMs);
        if (!res.ok) return patch(failed(res.status));
        patch({ busy: false, url: null, linkOpen: false, copied: false });
      } catch {
        patch({ busy: false, error: "generic" });
      }
    },
    async giveBack() {
      patch({ busy: true, error: null });
      try {
        const res = await send(`${base}/give-back`, "POST", requestTimeoutMs);
        if (!res.ok) return patch({ ...failed(res.status), confirmingGiveBack: false });
        goTo("/account/tickets");
      } catch {
        patch({ busy: false, error: "generic", confirmingGiveBack: false });
      }
    },
  };
}

export interface SeatSharingProps {
  ticket: AccountTicket;
  /** Make the link on mount (the pop-up's Share). Default false. */
  autoShare?: boolean;
  /** Told whenever a request starts or settles (the pop-up blocks closing meanwhile). */
  onBusyChange?: (busy: boolean) => void;
  /** Told whether a link is open, on mount and after each change (the pop-up passes it to the list on close). */
  onLinkOpenChange?: (open: boolean) => void;
  shareLabel?: string;
  /** Abort each request after this many ms (the pop-up's 15 s). Default: never. */
  requestTimeoutMs?: number;
}

export default function SeatSharing({
  ticket,
  autoShare = false,
  onBusyChange,
  onLinkOpenChange,
  shareLabel,
  requestTimeoutMs,
}: SeatSharingProps) {
  const [ui, setUi] = useState<SharingUi>(() => initialSharingUi(ticket));
  const inputRef = useRef<HTMLInputElement>(null);

  const patch = useCallback((next: Partial<SharingUi>) => setUi((u) => ({ ...u, ...next })), []);
  const requests = useMemo(
    () => sharingRequests(ticket.id, patch, undefined, requestTimeoutMs),
    [ticket.id, patch, requestTimeoutMs],
  );

  // A ref so React 18's strict-mode effect re-run sends one request, not two.
  const autoRan = useRef(false);
  useEffect(() => {
    if (!shouldAutoShare(autoShare, ticket, autoRan.current)) return;
    autoRan.current = true;
    void requests.share();
  }, [autoShare, ticket, requests]);

  const onBusyRef = useRef(onBusyChange);
  onBusyRef.current = onBusyChange;
  useEffect(() => {
    onBusyRef.current?.(ui.busy);
  }, [ui.busy]);
  const onLinkOpenRef = useRef(onLinkOpenChange);
  onLinkOpenRef.current = onLinkOpenChange;
  useEffect(() => {
    onLinkOpenRef.current?.(ui.linkOpen);
  }, [ui.linkOpen]);

  const onCopy = useCallback(async () => {
    const field = inputRef.current;
    if (!field) return;
    try {
      await navigator.clipboard.writeText(field.value);
      patch({ copied: true });
    } catch {
      // No clipboard (an insecure context or an in-app webview): select it for a manual copy.
      field.focus();
      field.select();
    }
  }, [patch]);

  // Device facts are read after mount so the first client render matches the
  // server's (Telegram only, no More): no hydration mismatch.
  const [device, setDevice] = useState({ isPhone: false, shareSheetAvailable: false });
  useEffect(() => {
    setDevice({ isPhone: isPhoneUserAgent(navigator.userAgent), shareSheetAvailable: canShareSheet(navigator) });
  }, []);

  const onShareSheet = useCallback(() => {
    if (!ui.url) return;
    // Cancelled or failed: nothing to show; Copy and the app links stay.
    void shareSheet(navigator, ui.url, shareMessage(ticket.eventName));
  }, [ui.url, ticket.eventName]);

  return (
    <SeatSharingView
      ticket={ticket}
      ui={ui}
      onShare={() => void requests.share()}
      onCancelLink={() => void requests.cancelLink()}
      onCopy={onCopy}
      onAskGiveBack={() => patch({ confirmingGiveBack: true, error: null })}
      onConfirmGiveBack={() => void requests.giveBack()}
      onKeep={() => patch({ confirmingGiveBack: false })}
      urlInputRef={inputRef}
      isPhone={device.isPhone}
      shareSheetAvailable={device.shareSheetAvailable}
      onShareSheet={onShareSheet}
      shareLabel={shareLabel}
    />
  );
}
