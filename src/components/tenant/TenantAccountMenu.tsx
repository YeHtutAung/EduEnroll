"use client";

import { useEffect, useRef, useState, type Ref } from "react";
import { usePathname } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { signOutLocal } from "@/app/(public)/account/signOutLocal";
import { resolveAccountMenu, type MenuState } from "@/lib/account/accountMenu";
import { accountSignInHref } from "@/lib/enrollment/protectedGate";
import { useAccountDialog } from "./AccountDialog";

// ─── Header: Log in / My tickets (design 2026-11-29 §3) ─────────────────────
// Rendered by the (public) layout only on tenants that use ticket protection.
// NEEDS NATIVE REVIEW: the Myanmar strings below are drafts.

const COPY = {
  logIn: { en: "Log in", mm: "အကောင့်ဝင်ရန်" },
  myTickets: { en: "My tickets", mm: "ကျွန်ုပ်၏ လက်မှတ်များ" },
  logOut: { en: "Log out", mm: "ထွက်ရန်" },
};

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
        className="rounded-full border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-900 hover:bg-gray-50"
      >
        {COPY.logIn.en} / <span className="font-myanmar">{COPY.logIn.mm}</span>
      </button>
    );
  }
  return (
    <div ref={menuRef} data-account-menu="signedIn" className="relative flex items-center gap-2">
      {/* A plain link: a full page load, like every buyer-page exit. */}
      <a href="/account/tickets" className="rounded-full bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:opacity-90">
        {COPY.myTickets.en} / <span className="font-myanmar">{COPY.myTickets.mm}</span>
      </a>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Account"
        onClick={onToggle}
        className="rounded-full border border-gray-300 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50"
      >
        ▾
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
            {COPY.logOut.en} / <span className="font-myanmar">{COPY.logOut.mm}</span>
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

  // While the ▾ menu is open: Escape or a pointerdown outside closes it.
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
    if (dialog) dialog.open();
    else window.location.assign(accountSignInHref(window.location.pathname, window.location.search));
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
