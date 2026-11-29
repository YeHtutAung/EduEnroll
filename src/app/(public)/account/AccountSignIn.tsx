"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createClient } from "@/lib/supabase/client";
import { isPasswordSession } from "@/lib/authMethod";
import { isInAppBrowser } from "@/lib/inAppBrowser";
import { signOutLocal } from "./signOutLocal";
import {
  accountReducer,
  bootOnce,
  bootPlan,
  googleRedirectTo,
  hrefWithoutNotice,
  initialAccount,
  nextFromSearch,
  type AccountContext,
  type AccountMode,
  type AccountEffect,
  type AccountEvent,
  type AccountState,
  type Notice,
  type SessionKind,
} from "./accountFlow";

// ─── /account: buyer sign-in with an email code ─────────────────────────────
//
// Every decision is in accountFlow.ts. This file only runs its effects
// (Supabase Auth, fetch) and renders the state through AccountView.
//
// The code is read from the form on submit and passed straight into the
// reducer, which hands it to the single verifyCode effect. It is never kept in
// React state, put in a URL, or logged; this file logs nothing at all.

const COPY = {
  heading: "Your account",
  loading: "Loading…",
  emailHeading: "Log in",
  emailHelp: "See and manage your tickets.",
  emailLabel: "Email",
  emailPlaceholder: "name@example.com",
  sendCode: "Email me a code",
  codeHeading: "Enter the code",
  codeSentTo: "We sent a 6-digit code to",
  codeLabel: "6-digit code",
  verify: "Log in",
  useAnotherEmail: "Use another email",
  resend: "Resend code",
  signedInAs: "Signed in as",
  signOut: "Sign out",
  tryAgain: "Try again",
  sending: "Sending…",
  checking: "Checking…",
  staffSession: "You're signed in as staff on this site. Sign out of the admin, or use another browser, to buy tickets.",
  somethingWrong: "Something went wrong. Try again.",
  continueWithGoogle: "Continue with Google",
  openingGoogle: "Opening Google…",
  or: "or",
  inAppBrowser: "Google log-in doesn't work inside this app. Open this page in Chrome or Safari, or use an email code.",
  copyLink: "Copy link",
  linkCopied: "Link copied",
  myTickets: "My tickets",
} satisfies Record<string, string>;

const NOTICES: Record<Notice, { text: string; tone: "error" | "info" }> = {
  invalidEmail: { tone: "error", text: "Enter a valid email address." },
  tooManyCodes: { tone: "error", text: "Too many codes requested. Try again later." },
  sendFailed: { tone: "error", text: "We couldn't send the code. Try again." },
  codeResent: { tone: "info", text: "We sent a new code." },
  invalidCode: { tone: "error", text: "Enter the 6-digit code." },
  wrongCode: { tone: "error", text: "That code is wrong or has expired." },
  tooManyTries: { tone: "error", text: "Too many tries. Wait a moment, then try again." },
  staff: {
    tone: "error",
    text: "This address belongs to a staff account. Use a different email to buy tickets.",
  },
  deletion: { tone: "error", text: "This account is being deleted, so it can't be used to log in." },
  expired: { tone: "error", text: "Your log-in expired. Log in again." },
  accountReady: { tone: "info", text: "Your account is ready. Log in once more to continue." },
  googleFailed: {
    tone: "error",
    text: "We couldn't log you in with Google. Try again, or use an email code.",
  },
  generic: { tone: "error", text: "We couldn't log you in. Try again." },
};

// ─── Presentational view (static-rendered in tests) ─────────────────────────

export interface AccountViewProps {
  state: AccountState;
  onSubmitEmail: (email: string) => void;
  onSubmitCode: (code: string) => void;
  onResend: () => void;
  onUseAnotherEmail: () => void;
  onSignOut: () => void;
  onRetryLoad: () => void;
  onRetryProfile: () => void;
  onGoogle: () => void;
  onCopyLink: () => void;
  /** Embedded web view (Messenger, Facebook, …): Google refuses OAuth there. */
  inAppBrowser: boolean;
  /** Copy link just succeeded. */
  linkCopied: boolean;
  /**
   * The "Your account" page heading; off in the pop-up, where the step's own
   * title shows, and on the email step, whose card's "Log in" is the title. Default true.
   */
  showPageHeading?: boolean;
}

const inputClass =
  "w-full rounded-lg border border-gray-300 px-4 py-3 text-sm text-gray-900 placeholder-gray-400 focus:border-[#1a6b3c] focus:outline-none focus:ring-1 focus:ring-[#1a6b3c] disabled:bg-gray-100";
const primaryButton =
  "w-full rounded-lg bg-[#1a6b3c] px-5 py-3 text-sm font-semibold text-white hover:bg-[#155d33] transition-colors disabled:opacity-50 disabled:cursor-not-allowed";
const secondaryButton =
  "rounded-lg px-3 py-2 text-sm font-medium text-[#1a6b3c] underline hover:text-[#155d33] disabled:opacity-50 disabled:cursor-not-allowed";

function NoticeBox({ notice }: { notice: Notice | null }) {
  if (!notice) return null;
  const n = NOTICES[notice];
  const tone =
    n.tone === "error"
      ? "border-red-200 bg-red-50 text-red-800"
      : "border-green-200 bg-green-50 text-green-800";
  return (
    <div role={n.tone === "error" ? "alert" : "status"} className={`mb-4 rounded-lg border p-3 text-sm ${tone}`}>
      <p>{n.text}</p>
    </div>
  );
}

function BusyLabel({ copy }: { copy: string }) {
  return <>{copy}</>;
}

function Card({ children }: { children: ReactNode }) {
  return <div className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm">{children}</div>;
}

const googleButton =
  "flex w-full items-center justify-center gap-3 rounded-lg border border-gray-300 bg-white px-4 py-3 text-sm font-medium text-gray-900 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed";

/** Google's four-colour "G". */
function GoogleG() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

/**
 * First, above the email field: "Continue with Google", or, inside an in-app
 * browser where Google refuses OAuth, why not and a Copy link button. Then the
 * "or" divider.
 */
function GoogleSignIn(props: AccountViewProps & { state: Extract<AccountState, { step: "email" }> }) {
  const { state } = props;
  return (
    <div>
      {props.inAppBrowser ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <p>{COPY.inAppBrowser}</p>
          <button type="button" onClick={props.onCopyLink} className={`mt-2 ${secondaryButton}`}>
            {props.linkCopied ? <span role="status">{COPY.linkCopied}</span> : COPY.copyLink}
          </button>
        </div>
      ) : (
        <button type="button" onClick={props.onGoogle} disabled={state.busy} className={googleButton}>
          {state.google ? (
            <BusyLabel copy={COPY.openingGoogle} />
          ) : (
            <>
              <GoogleG />
              {COPY.continueWithGoogle}
            </>
          )}
        </button>
      )}
      <div className="my-4 flex items-center gap-3 text-xs text-gray-400">
        <div className="h-px flex-1 bg-gray-200" aria-hidden="true" />
        {COPY.or}
        <div className="h-px flex-1 bg-gray-200" aria-hidden="true" />
      </div>
    </div>
  );
}

function Body(props: AccountViewProps) {
  const { state } = props;

  switch (state.step) {
    case "loading":
      return (
        <Card>
          <p className="text-center text-sm text-gray-500">
            {COPY.loading}
          </p>
        </Card>
      );

    case "loadFailed":
      return (
        <Card>
          <div role="alert" className="mb-4 text-center text-sm text-gray-700">
            {COPY.somethingWrong}
          </div>
          <button type="button" onClick={props.onRetryLoad} className={primaryButton}>
            {COPY.tryAgain}
          </button>
        </Card>
      );

    case "staffSession":
      return (
        <Card>
          <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
            <p>{COPY.staffSession}</p>
          </div>
          {/* Only a non-password (left-over code) session: a password session
              is their admin session and is never signed out from here. */}
          {state.canSignOut && (
            <button type="button" onClick={props.onSignOut} disabled={state.busy} className={`mt-4 ${primaryButton}`}>
              {COPY.signOut}
            </button>
          )}
        </Card>
      );

    case "email": {
      const onSubmit = (e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        props.onSubmitEmail(String(new FormData(e.currentTarget).get("email") ?? ""));
      };
      return (
        <Card>
          <h2 className="text-lg font-semibold text-gray-900">
            {COPY.emailHeading}
          </h2>
          <p className="mb-4 mt-1 text-sm text-gray-600">
            {COPY.emailHelp}
          </p>
          <NoticeBox notice={state.notice} />
          <GoogleSignIn {...props} state={state} />
          <form method="post" onSubmit={onSubmit} noValidate aria-busy={state.busy}>
            <label htmlFor="account-email" className="mb-2 block text-sm font-medium text-gray-700">
              {COPY.emailLabel}
            </label>
            <input
              id="account-email"
              name="email"
              type="email"
              autoComplete="email"
              inputMode="email"
              required
              placeholder={COPY.emailPlaceholder}
              defaultValue={state.email}
              // On returning here (Use another email, or after a notice), not
              // on first arrival.
              autoFocus={state.email !== "" || state.notice !== null}
              disabled={state.busy}
              className={inputClass}
            />
            <button type="submit" disabled={state.busy} className={`mt-4 ${primaryButton}`}>
              {state.busy && !state.signingOut && !state.google ? (
                <BusyLabel copy={COPY.sending} />
              ) : (
                COPY.sendCode
              )}
            </button>
          </form>
        </Card>
      );
    }

    case "code": {
      const onSubmit = (e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        props.onSubmitCode(String(new FormData(e.currentTarget).get("code") ?? ""));
      };
      return (
        <Card>
          <h2 className="text-lg font-semibold text-gray-900">
            {COPY.codeHeading}
          </h2>
          <p className="mb-4 mt-1 text-sm text-gray-600">
            {COPY.codeSentTo} <strong className="break-all">{state.email}</strong>
          </p>
          <NoticeBox notice={state.notice} />
          <form method="post" onSubmit={onSubmit} noValidate aria-busy={state.busy}>
            <label htmlFor="account-code" className="mb-2 block text-sm font-medium text-gray-700">
              {COPY.codeLabel}
            </label>
            <input
              id="account-code"
              name="code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              // Room for a pasted "482 913" or "482-913"; the reducer strips
              // spaces and dashes and maps Myanmar digits before checking.
              maxLength={12}
              autoFocus
              required
              disabled={state.busy}
              className={`${inputClass} font-mono tracking-[0.4em]`}
            />
            <button type="submit" disabled={state.busy} className={`mt-4 ${primaryButton}`}>
              {state.busy && !state.resending ? (
                <BusyLabel copy={COPY.checking} />
              ) : (
                COPY.verify
              )}
            </button>
          </form>
          <div className="mt-4 flex flex-wrap justify-between gap-2">
            <button type="button" onClick={props.onUseAnotherEmail} disabled={state.busy} className={secondaryButton}>
              {COPY.useAnotherEmail}
            </button>
            <button type="button" onClick={props.onResend} disabled={state.busy} className={secondaryButton}>
              {state.resending ? (
                <BusyLabel copy={COPY.sending} />
              ) : (
                COPY.resend
              )}
            </button>
          </div>
        </Card>
      );
    }

    case "profileFailed":
      return (
        <Card>
          <div role="alert" className="mb-4 text-center text-sm text-gray-700">
            {COPY.somethingWrong}
          </div>
          <button type="button" onClick={props.onRetryProfile} disabled={state.busy} className={primaryButton}>
            {COPY.tryAgain}
          </button>
          <div className="mt-4 text-center">
            <button type="button" onClick={props.onUseAnotherEmail} disabled={state.busy} className={secondaryButton}>
              {COPY.useAnotherEmail}
            </button>
          </div>
        </Card>
      );

    case "signedIn":
      return (
        <Card>
          <p className="text-sm text-gray-600">
            {COPY.signedInAs}
          </p>
          <p className="mt-1 break-all text-lg font-semibold text-gray-900">{state.email}</p>
          {/* A plain link: a full page load, like every other exit here. */}
          <a
            href="/account/tickets"
            className="mt-6 block w-full rounded-lg border border-[#1a6b3c] px-5 py-3 text-center text-sm font-semibold text-[#1a6b3c] hover:bg-green-50 transition-colors"
          >
            {COPY.myTickets}
          </a>
          <button type="button" onClick={props.onSignOut} disabled={state.busy} className={`mt-3 ${primaryButton}`}>
            {COPY.signOut}
          </button>
        </Card>
      );
  }
}

export function AccountView({ showPageHeading = true, ...props }: AccountViewProps) {
  return (
    <div className="mx-auto max-w-md">
      {showPageHeading && props.state.step !== "email" && (
        <div className="mb-8 text-center">
          <h1 className="text-2xl font-bold text-gray-900">{COPY.heading}</h1>
        </div>
      )}
      {/* Keyed by step so each form mounts fresh: the email field picks up its
          default again, and a typed code never survives a step change. */}
      <Body key={props.state.step} {...props} />
    </div>
  );
}

// ─── Effect runner ──────────────────────────────────────────────────────────

const PROFILE_URL = "/api/account/profile";

/** The fields the reducer needs from a profile response; never throws. */
export async function readProfileResponse(res: Response): Promise<{ email?: string; reason?: string }> {
  try {
    const body: unknown = await res.json();
    if (!body || typeof body !== "object") return {};
    const b = body as { email?: unknown; reason?: unknown; error?: { reason?: unknown } };
    // A success body may carry a top-level reason (sign_in_again); an error body carries error.reason.
    const reason = typeof b.error?.reason === "string" ? b.error.reason : typeof b.reason === "string" ? b.reason : undefined;
    return {
      email: typeof b.email === "string" ? b.email : undefined,
      reason,
    };
  } catch {
    return {};
  }
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface AccountSignInProps {
  /** "dialog": the header pop-up (design 2026-11-29 §4). Default "page" (/account). */
  mode?: AccountMode;
  /** Dialog mode: the page the pop-up opened on (path + query). */
  next?: string;
  /** Dialog mode: called whenever the state reaches signedIn, by any path. */
  onSignedIn?: () => void;
  /** Every state change, for the pop-up's dismissal rules. */
  onStateChange?: (state: AccountState) => void;
}

export default function AccountSignIn({ mode = "page", next, onSignedIn, onStateChange }: AccountSignInProps = {}) {
  // The server render and first paint show "loading"; the mount effect picks
  // the real first transition, since it needs location's ?notice=.
  const stateRef = useRef<AccountState>(initialAccount().state);
  const [state, setState] = useState<AccountState>(stateRef.current);
  /** The first transition has run (kept across a dev StrictMode remount). */
  const boot = useRef({ started: false });
  const supabaseRef = useRef<ReturnType<typeof createClient> | null>(null);
  const mounted = useRef(true);
  const [inAppBrowser, setInAppBrowser] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  /** `?next=` through safeNext(), read once at mount (/account until then). */
  const ctxRef = useRef<AccountContext>({ next: nextFromSearch("") });

  const supabase = () => (supabaseRef.current ??= createClient());

  // Declared before dispatch and called through a ref so the two can recurse.
  const runRef = useRef<(effect: AccountEffect) => Promise<void>>(async () => {});

  const dispatch = useCallback((event: AccountEvent) => {
    if (!mounted.current) return;
    const { state: next, effects } = accountReducer(stateRef.current, event, ctxRef.current);
    stateRef.current = next;
    setState(next);
    for (const effect of effects) void runRef.current(effect);
  }, []);

  runRef.current = async (effect: AccountEffect) => {
    switch (effect.type) {
      case "loadProfile": {
        try {
          const res = await fetch(PROFILE_URL, { credentials: "same-origin", cache: "no-store" });
          const { email } = res.ok ? await readProfileResponse(res) : {};
          dispatch({ type: "profileLoaded", status: res.status, email });
        } catch {
          dispatch({ type: "profileLoaded", status: 0 });
        }
        return;
      }
      case "sendCode": {
        try {
          const { error } = await supabase().auth.signInWithOtp({
            email: effect.email,
            options: { shouldCreateUser: true },
          });
          dispatch(error ? { type: "sendFailed", status: error.status } : { type: "codeSent" });
        } catch {
          dispatch({ type: "sendFailed" });
        }
        return;
      }
      case "verifyCode": {
        try {
          const { error } = await supabase().auth.verifyOtp({
            email: effect.email,
            token: effect.token,
            type: "email",
          });
          dispatch(error ? { type: "verifyFailed", status: error.status } : { type: "codeVerified" });
        } catch {
          dispatch({ type: "verifyFailed" });
        }
        return;
      }
      case "checkSession": {
        // Decodes the local token only, to pick the screen: the server has
        // already refused this session with 403. A failure offers no button.
        let kind: SessionKind = "none";
        try {
          const { data } = await supabase().auth.getSession();
          const token = data.session?.access_token;
          if (token) kind = isPasswordSession(token) ? "password" : "other";
        } catch {
          kind = "none";
        }
        dispatch({ type: "sessionChecked", kind });
        return;
      }
      case "postProfile": {
        if (effect.delayMs > 0) await wait(effect.delayMs);
        // The page may have gone during the back-off.
        if (!mounted.current) return;
        try {
          // No body: the server takes the email from the verified session.
          const res = await fetch(PROFILE_URL, { method: "POST", credentials: "same-origin", cache: "no-store" });
          const { email, reason } = await readProfileResponse(res);
          dispatch({ type: "profilePosted", status: res.status, attempt: effect.attempt, email, reason });
        } catch {
          // A network failure is retried like a 503.
          dispatch({ type: "profilePosted", status: 503, attempt: effect.attempt });
        }
        return;
      }
      case "startGoogle": {
        try {
          // PKCE: @supabase/ssr keeps the verifier in a cookie on this host,
          // and /auth/callback exchanges the code with it. On success the
          // browser leaves this page.
          const { error } = await supabase().auth.signInWithOAuth({
            provider: "google",
            options: {
              redirectTo: googleRedirectTo(window.location.origin, effect.next),
            },
          });
          if (error) dispatch({ type: "googleFailed" });
        } catch {
          dispatch({ type: "googleFailed" });
        }
        return;
      }
      case "goNext": {
        if (mode === "dialog") return;
        // (Dialog mode handles signedIn itself; see the effect below.)
        // A full load, so the header (which checks the session once, on mount)
        // re-checks after sign-in. effect.to passed safeNext(): same-origin.
        window.location.assign(effect.to);
        return;
      }
      case "signOutLocal": {
        // Never throws; on a failed /logout it expires the session cookies.
        await signOutLocal(supabase(), document);
        dispatch({ type: "signedOut" });
        return;
      }
    }
  };

  useEffect(() => {
    mounted.current = true;
    setInAppBrowser(isInAppBrowser(navigator.userAgent));

    // /auth/callback's ?notice= picks the first screen, then leaves the URL so
    // a reload or a shared link doesn't show it again.
    // Once per page: a remount must not re-read the (now removed) notice, nor
    // start a second profile POST or sign-out.
    if (!boot.current.started) {
      const plan = bootPlan(mode, window.location.search, next);
      ctxRef.current = { next: plan.next };
      if (plan.stripNotice) {
        window.history.replaceState(window.history.state, "", hrefWithoutNotice(window.location.href));
      }
      const first = bootOnce(boot.current, initialAccount(plan.notice));
      if (first) {
        stateRef.current = first.state;
        setState(first.state);
        for (const effect of first.effects) void runRef.current(effect);
      }
    }

    // Back from Google's page via the back/forward cache: the page is restored
    // still waiting on the redirect, so unlock it.
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) dispatch({ type: "googleReturned" });
    };
    window.addEventListener("pageshow", onPageShow);
    return () => {
      mounted.current = false;
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [dispatch, mode, next]);

  // Keep the latest callbacks without re-running effects.
  const onSignedInRef = useRef(onSignedIn);
  const onStateChangeRef = useRef(onStateChange);
  onSignedInRef.current = onSignedIn;
  onStateChangeRef.current = onStateChange;

  useEffect(() => {
    onStateChangeRef.current?.(state);
    // Dialog mode: reaching signedIn by ANY path (code + profile POST, or a
    // 200 on the profile load) reloads the host page. Not tied to goNext,
    // which signedIn() emits only when next isn't /account.
    if (mode === "dialog" && state.step === "signedIn") onSignedInRef.current?.();
  }, [state, mode]);

  const copyLink = useCallback(async () => {
    const href = hrefWithoutNotice(window.location.href);
    let copied = false;
    try {
      await navigator.clipboard.writeText(href);
      copied = true;
    } catch {
      // Some in-app browsers have no Clipboard API: fall back to a selection.
      try {
        const field = document.createElement("textarea");
        field.value = href;
        field.setAttribute("readonly", "");
        field.style.position = "fixed";
        field.style.opacity = "0";
        document.body.appendChild(field);
        field.select();
        copied = document.execCommand("copy");
        document.body.removeChild(field);
      } catch {
        copied = false;
      }
    }
    if (mounted.current) setLinkCopied(copied);
  }, []);

  return (
    <AccountView
      state={state}
      onSubmitEmail={(email) => dispatch({ type: "submitEmail", email })}
      onSubmitCode={(code) => dispatch({ type: "submitCode", code })}
      onResend={() => dispatch({ type: "resend" })}
      onUseAnotherEmail={() => dispatch({ type: "useAnotherEmail" })}
      onSignOut={() => dispatch({ type: "signOut" })}
      onRetryLoad={() => dispatch({ type: "retryLoad" })}
      onRetryProfile={() => dispatch({ type: "retryProfile" })}
      onGoogle={() => dispatch({ type: "googleClicked" })}
      onCopyLink={() => void copyLink()}
      inAppBrowser={inAppBrowser}
      linkCopied={linkCopied}
      showPageHeading={mode !== "dialog"}
    />
  );
}
