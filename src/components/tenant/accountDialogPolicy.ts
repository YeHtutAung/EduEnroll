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
