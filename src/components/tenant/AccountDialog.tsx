"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import AccountSignIn from "@/app/(public)/account/AccountSignIn";
import type { AccountState } from "@/app/(public)/account/accountFlow";
import { canDismiss, closeAction, sessionMayExist } from "./accountDialogPolicy";

// ─── The log-in pop-up, shared by the header and the gate (design 2026-11-29 §4)
//
// One provider wraps the layout's header AND main, so the header's Log in and
// a protected event's "Sign in to continue" card open the same dialog. The
// sign-in flow is mounted on open and unmounted on close, so each open boots
// fresh. Signed in → the page reloads, and the header and gate re-check.

type AccountDialogApi = { open: () => void };
const DialogContext = createContext<AccountDialogApi | null>(null);

/** The opener, or null outside the provider (callers fall back to /account). */
export function useAccountDialog(): AccountDialogApi | null {
  return useContext(DialogContext);
}

export function AccountDialogProvider({ children }: { children: ReactNode }) {
  const [isOpen, setOpen] = useState(false);
  const api = useMemo<AccountDialogApi>(() => ({ open: () => setOpen(true) }), []);
  return (
    <DialogContext.Provider value={api}>
      {children}
      {isOpen && <AccountDialog onClose={() => setOpen(false)} />}
    </DialogContext.Provider>
  );
}

function AccountDialog({ onClose }: { onClose: () => void }) {
  const stateRef = useRef<AccountState | null>(null);
  const touched = useRef(false);
  const [dismissable, setDismissable] = useState(true);
  const panelRef = useRef<HTMLDivElement>(null);
  // The page the pop-up opened on: Google returns here.
  const [next] = useState(() => `${window.location.pathname}${window.location.search}`);

  const close = useCallback(() => {
    if (!canDismiss(stateRef.current)) return;
    if (closeAction(touched.current) === "reload") {
      window.location.reload();
      return;
    }
    onClose();
  }, [onClose]);

  useEffect(() => {
    const returnTo = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      returnTo?.focus?.();
    };
  }, [close]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Log in"
        tabIndex={-1}
        className="relative max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl bg-white p-6 shadow-xl outline-none"
      >
        <button
          type="button"
          aria-label="Close"
          onClick={close}
          disabled={!dismissable}
          className="absolute right-3 top-3 rounded p-1 text-xl leading-none text-gray-500 hover:text-gray-900 disabled:opacity-30"
        >
          ×
        </button>
        <AccountSignIn
          mode="dialog"
          next={next}
          onSignedIn={() => window.location.reload()}
          onStateChange={(s) => {
            stateRef.current = s;
            if (sessionMayExist(s)) touched.current = true;
            setDismissable(canDismiss(s));
          }}
        />
      </div>
    </div>
  );
}
