"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import type { AccountState } from "@/app/(public)/account/accountFlow";
import { canDismiss, closeAction, dialogDestination, sessionMayExist, type DialogAfter } from "./accountDialogPolicy";

// ─── The log-in pop-up, shared by the header and the gate (design 2026-11-29 §4)
//
// One provider wraps the layout's header AND main, so the header's Log in and
// a protected event's "Sign in to continue" card open the same dialog. The
// sign-in flow is mounted on open and unmounted on close, so each open boots
// fresh. Signed in → the page reloads, and the header and gate re-check.

// Loaded on first open, so the sign-in flow doesn't ship on every public page.
const AccountSignIn = dynamic(() => import("@/app/(public)/account/AccountSignIn"), {
  ssr: false,
  loading: () => <p className="text-center text-sm text-gray-500">Loading…</p>,
});

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

type AccountDialogApi = { open: (options?: { after?: DialogAfter }) => void };
const DialogContext = createContext<AccountDialogApi | null>(null);

/** The opener, or null outside the provider (callers fall back to /account). */
export function useAccountDialog(): AccountDialogApi | null {
  return useContext(DialogContext);
}

export function AccountDialogProvider({ children }: { children: ReactNode }) {
  // null = closed; otherwise where the buyer lands after log-in.
  const [after, setAfter] = useState<DialogAfter | null>(null);
  const api = useMemo<AccountDialogApi>(() => ({ open: (options) => setAfter(options?.after ?? "stay") }), []);
  return (
    <DialogContext.Provider value={api}>
      {children}
      {after && <AccountDialog after={after} onClose={() => setAfter(null)} />}
    </DialogContext.Provider>
  );
}

function AccountDialog({ after, onClose }: { after: DialogAfter; onClose: () => void }) {
  const stateRef = useRef<AccountState | null>(null);
  const touched = useRef(false);
  const [dismissable, setDismissable] = useState(true);
  const panelRef = useRef<HTMLDivElement>(null);
  // A text-selection drag from the panel that ends on the backdrop must not close.
  const downOnBackdrop = useRef(false);
  // onClose is a new arrow on each provider render; a ref keeps `close` (and
  // the mount effect below) stable, so focus isn't pulled back to the panel.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // Where Google returns and where a signed-in buyer lands, fixed at open.
  const [dest] = useState(() =>
    dialogDestination(after, `${window.location.pathname}${window.location.search}`),
  );

  const close = useCallback(() => {
    if (!canDismiss(stateRef.current)) return;
    if (closeAction(touched.current) === "reload") {
      window.location.reload();
      return;
    }
    onCloseRef.current();
  }, []);

  useEffect(() => {
    const returnTo = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        close();
        return;
      }
      if (e.key === "Tab") {
        // Keep Tab inside the panel: wrap at either end.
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
      returnTo?.focus?.();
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
          next={dest.next}
          onSignedIn={() =>
            dest.onSignedIn === "assign" ? window.location.assign("/account/tickets") : window.location.reload()
          }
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
