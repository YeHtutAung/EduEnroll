import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { acceptToken } from "@/lib/buyers/sessionUser";
import { safeNext, DEFAULT_NEXT } from "@/lib/auth/safeNext";
import { ensureBuyerProfile, type EnsureResult } from "@/server/buyers/ensureBuyerProfile";
import { settleReissue } from "@/server/buyers/reissueSession";

// ─── GET /auth/callback: where Google sends the buyer back (PKCE) ───────────
//
// /account starts signInWithOAuth on the browser client, which keeps the PKCE
// verifier in a cookie on this host. Here the cookie server client exchanges
// the code for a session, Auth accepts that exact token (getUser), and
// ensureBuyerProfile claims or creates the profile, as POST
// /api/account/profile does for an email code.
//
// Cookies: the server client writes through next/headers cookies(). In a route
// handler Next merges those writes onto the response the handler returns, the
// redirect included, so the session from the exchange, a re-issued session
// (after the first-sign-in password reset), or a local sign-out all reach the
// browser on this one 303.
//
// Every answer is a 303 with Cache-Control: no-store, to this request's own
// origin (request.url, never a forwarded-host header), to `next` only after
// safeNext(). Logs fixed strings only: never the code, a token, the re-issue
// hash or the email.

export const dynamic = "force-dynamic";

const LOG = "auth/callback";

type Notice = "google_failed" | "staff" | "deleting" | "sign_in_again" | "retry_profile";

function redirect(request: Request, path: string): NextResponse {
  const origin = new URL(request.url).origin;
  let target = new URL(path, origin);
  // safeNext already guarantees this; a cross-origin target is never sent.
  if (target.origin !== origin) target = new URL(DEFAULT_NEXT, origin);
  const res = NextResponse.redirect(target, 303);
  res.headers.set("Cache-Control", "no-store");
  return res;
}

/**
 * Notices after which the buyer may still finish where they started (a
 * checkout, a /t/claim link): Google failing, Auth or the profile being
 * briefly unavailable, or one more sign-in being needed. Those keep `next`,
 * so /account's bootPlan resumes there once signed in. "staff" and "deleting"
 * mean this identity can't be a buyer here; they never carry `next`, so a
 * checkout or a seat claim isn't silently resumed under whichever other
 * account the buyer signs in with next.
 */
const KEEPS_NEXT: ReadonlySet<Notice> = new Set<Notice>(["google_failed", "retry_profile", "sign_in_again"]);

/**
 * /account?notice=X, plus `&next=` when the notice keeps it and `next` (already
 * through safeNext()) isn't the default.
 */
function withNotice(request: Request, notice: Notice, next: string): NextResponse {
  const query = new URLSearchParams({ notice });
  if (KEEPS_NEXT.has(notice) && next !== DEFAULT_NEXT) query.set("next", next);
  return redirect(request, `${DEFAULT_NEXT}?${query.toString()}`);
}

type Client = ReturnType<typeof createClient>;

/**
 * @supabase/ssr's session cookie, `sb-<project ref>-auth-token`, and its
 * chunks `.0`, `.1`, … Not the `-code-verifier` cookie.
 */
const AUTH_COOKIE = /^sb-[^.]+-auth-token(\.\d+)?$/;

/**
 * Delete the session cookies directly. cookies() in a route handler holds the
 * request's cookies plus those set during this request (the exchange's new
 * session), and Next copies these deletions onto the redirect. Never throws.
 */
function clearAuthCookies(): void {
  try {
    const store = cookies();
    for (const { name } of store.getAll()) {
      if (AUTH_COOKIE.test(name)) store.set(name, "", { path: "/", maxAge: 0 });
    }
  } catch {
    console.error(`[${LOG}] auth cookie clearing failed`);
  }
}

/**
 * Drop this browser's session cookies. Never throws.
 *
 * signOut({ scope: "local" }) calls /logout first, and on a network error or
 * a 5xx it RETURNS { error } without removing the local session, which would
 * leave the fresh Google session on the redirect. So on an error, returned or
 * thrown, the cookies are deleted here.
 */
async function signOutLocal(supabase: Client): Promise<void> {
  let failed: boolean;
  try {
    const { error } = await supabase.auth.signOut({ scope: "local" });
    failed = error != null;
  } catch {
    failed = true;
  }
  if (failed) {
    console.error(`[${LOG}] local sign-out failed; clearing auth cookies`);
    clearAuthCookies();
  }
}

export async function GET(request: Request): Promise<NextResponse> {
  const params = new URL(request.url).searchParams;
  const code = params.get("code");
  const next = safeNext(params.get("next"));

  // No code: the buyer cancelled at Google, or Google/Auth sent an error.
  if (!code) return withNotice(request, "google_failed", next);

  const supabase = createClient();

  let accessToken: string | undefined;
  try {
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    accessToken = error ? undefined : data?.session?.access_token;
  } catch {
    accessToken = undefined;
  }
  if (!accessToken) {
    console.error(`[${LOG}] code exchange failed`);
    return withNotice(request, "google_failed", next);
  }

  // The same rule as the profile route: Auth must accept this exact token.
  const accepted = await acceptToken(accessToken);
  if (accepted.kind === "rejected") {
    await signOutLocal(supabase);
    return withNotice(request, "google_failed", next);
  }
  if (accepted.kind === "unavailable") {
    // Keep the session: /account retries the profile POST.
    console.error(`[${LOG}] Auth getUser unavailable`);
    return withNotice(request, "retry_profile", next);
  }

  let result: EnsureResult;
  try {
    result = await ensureBuyerProfile({ user: accepted.user, accessToken: accepted.token });
  } catch {
    console.error(`[${LOG}] ensureBuyerProfile failed`);
    result = { ok: false, status: 503, code: "SERVER" };
  }

  if (result.ok) {
    // 201 (and a 200 that ran the reset): the reset ended the session this
    // exchange made; re-issue it onto this response's cookies.
    if (!(await settleReissue(result.reissue, LOG))) {
      await signOutLocal(supabase);
      return withNotice(request, "sign_in_again", next);
    }
    return redirect(request, next);
  }

  switch (result.code) {
    case "FORBIDDEN":
      await signOutLocal(supabase);
      return withNotice(request, result.reason === "staff" ? "staff" : "google_failed", next);
    case "DELETION_IN_PROGRESS":
      await signOutLocal(supabase);
      return withNotice(request, "deleting", next);
    case "SERVER":
    default:
      // Keep the session: /account retries the profile POST.
      return withNotice(request, "retry_profile", next);
  }
}
