"use client";

import { useEffect, useRef, useState, type Ref } from "react";
import { usePathname } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { signOutLocal } from "@/app/(public)/account/signOutLocal";
import { resolveAccountMenu, type MenuState } from "@/lib/account/accountMenu";
import { useAccountDialog } from "./AccountDialog";

// ─── Header: Log in / My tickets (design 2026-11-29 §3) ─────────────────────
// Rendered by the (public) layout only on tenants that use ticket protection.

const COPY = {
  logIn: "Log in",
  myTickets: "My tickets",
  logOut: "Log out",
};

function UserIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21a8 8 0 0 1 16 0" />
    </svg>
  );
}

function TicketIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 8a2 2 0 0 0 2-2h14a2 2 0 0 0 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 0-2 2H5a2 2 0 0 0-2-2v-2a2 2 0 0 0 0-4z" />
      <path d="M13 6v2M13 11v2M13 16v2" />
    </svg>
  );
}

export function AccountMenuView({
  state,
  open,
  busy,
  hideLogIn = false,
  menuRef,
  onLogIn,
  onToggle,
  onLogOut,
}: {
  state: MenuState;
  open: boolean;
  busy: boolean;
  /** Signed out on /account: the page is the sign-in flow, so no Log in. */
  hideLogIn?: boolean;
  /** The signed-in container, for the outside-pointerdown check. */
  menuRef?: Ref<HTMLDivElement>;
  onLogIn: () => void;
  onToggle: () => void;
  onLogOut: () => void;
}) {
  if (state.kind === "staff") return null;
  if (state.kind === "loading") return <span data-account-menu="loading" className="inline-block h-9 w-24" aria-hidden="true" />;
  if (state.kind === "signedOut") {
    if (hideLogIn) return null;
    return (
      <button
        type="button"
        data-account-menu="signedOut"
        onClick={onLogIn}
        className="inline-flex items-center gap-2 rounded-full border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-900 hover:bg-gray-50"
      >
        <UserIcon />
        {COPY.logIn}
      </button>
    );
  }
  return (
    <div ref={menuRef} data-account-menu="signedIn" className="relative flex items-center gap-2">
      {/* A plain link: a full page load, like every buyer-page exit. */}
      <a
        href="/account/tickets"
        className="inline-flex items-center gap-2 rounded-full px-3 py-2 text-sm font-medium text-gray-900 hover:bg-gray-100"
      >
        <TicketIcon />
        {COPY.myTickets}
      </a>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Account"
        onClick={onToggle}
        className="h-8 w-8 rounded-full bg-[#1a6b3c]/10 text-sm font-semibold text-[#1a6b3c]"
      >
        {state.email.charAt(0).toUpperCase() || "?"}
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-full z-40 mt-2 w-64 rounded-xl border border-gray-200 bg-white p-3 shadow-lg">
          <p className="break-all text-sm text-gray-700">{state.email}</p>
          <button
            type="button"
            role="menuitem"
            onClick={onLogOut}
            disabled={busy}
            className="mt-3 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-900 hover:bg-gray-50 disabled:opacity-50"
          >
            {COPY.logOut}
          </button>
        </div>
      )}
    </div>
  );
}

export default function TenantAccountMenu() {
  const dialog = useAccountDialog();
  const [state, setState] = useState<MenuState>({ kind: "loading" });
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const pathname = usePathname();
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    void resolveAccountMenu().then((s) => {
      if (live) setState(s);
    });
    return () => {
      live = false;
    };
  }, []);

  // While the account menu is open: Escape or a pointerdown outside closes it.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onPointerDown = (e: PointerEvent) => {
      if (!(e.target instanceof Node) || !menuRef.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  const logIn = () => {
    // The header always aims at My tickets (design 2026-11-29 §5).
    if (dialog) dialog.open({ after: "tickets" });
    else window.location.assign("/account?next=%2Faccount%2Ftickets");
  };

  const logOut = async () => {
    setBusy(true);
    // Local scope; on a failed /logout it expires the session cookies itself.
    await signOutLocal(createClient(), document);
    window.location.reload();
  };

  return (
    <AccountMenuView
      state={state}
      open={open}
      busy={busy}
      hideLogIn={pathname === "/account"}
      menuRef={menuRef}
      onLogIn={logIn}
      onToggle={() => setOpen((o) => !o)}
      onLogOut={() => void logOut()}
    />
  );
}
