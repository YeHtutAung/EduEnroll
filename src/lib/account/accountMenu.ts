// ─── The header account control's state (design 2026-11-29, §3) ─────────────
//
// GET /api/account/profile answers 200 for a buyer, 401 for no buyer session,
// 403 only for a staff session (requireBuyer), 503 on a failed check. Staff
// see nothing (the control never touches their admin session); every other
// non-buyer answer offers Log in, and the pop-up reports its own errors.

export type MenuState =
  | { kind: "loading" }
  | { kind: "signedIn"; email: string }
  | { kind: "signedOut" }
  | { kind: "staff" };

type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

export async function resolveAccountMenu(
  fetcher: Fetcher = (input, init) => fetch(input, init),
): Promise<Exclude<MenuState, { kind: "loading" }>> {
  try {
    const res = await fetcher("/api/account/profile", { cache: "no-store" });
    if (res.status === 403) return { kind: "staff" };
    if (res.status === 200) {
      const body = (await res.json().catch(() => null)) as { email?: unknown } | null;
      const email = typeof body?.email === "string" ? body.email.trim() : "";
      if (email) return { kind: "signedIn", email };
    }
    return { kind: "signedOut" };
  } catch {
    return { kind: "signedOut" };
  }
}
