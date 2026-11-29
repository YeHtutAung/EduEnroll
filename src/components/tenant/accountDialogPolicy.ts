import type { AccountState } from "@/app/(public)/account/accountFlow";

// ─── When the log-in pop-up may close (design 2026-11-29, §4) ───────────────
//
// While a request is in flight the pop-up can't close: an unmount would drop
// the profile POST that creates a first-time buyer's profile. Once a code has
// been accepted a session may exist, so closing reloads the page (the header
// and the gate then re-check the session) instead of just hiding the pop-up.

export function canDismiss(state: AccountState | null): boolean {
  return !(state && "busy" in state && state.busy);
}

export function sessionMayExist(state: AccountState | null): boolean {
  return state?.step === "profileFailed" || state?.step === "signedIn";
}

export function closeAction(sessionTouched: boolean): "reload" | "close" {
  return sessionTouched ? "reload" : "close";
}

// ─── Where the pop-up lands after log-in (spec 2026-11-29 buyer UI §5) ──────
//
// "tickets" (the header's Log in): Google returns to My tickets and a code
// sign-in goes there. "stay" (the default, e.g. the gate): Google returns to
// the page the pop-up opened on and a code sign-in reloads it.

export type DialogAfter = "tickets" | "stay";

export function dialogDestination(
  after: DialogAfter,
  currentPage: string,
): { next: string; onSignedIn: "assign" | "reload" } {
  return after === "tickets"
    ? { next: "/account/tickets", onSignedIn: "assign" }
    : { next: currentPage, onSignedIn: "reload" };
}
