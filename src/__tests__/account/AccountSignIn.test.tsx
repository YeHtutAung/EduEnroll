import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { AccountView, readProfileResponse } from "@/app/(public)/account/AccountSignIn";
import {
  accountReducer,
  initialAccount,
  MAX_PROFILE_RETRIES,
  type AccountEvent,
  type AccountState,
} from "@/app/(public)/account/accountFlow";
import { isInAppBrowser } from "@/lib/inAppBrowser";

// Effects don't run under react-dom/server, so the presentational view is
// rendered per state. The flow itself is covered in accountFlow.test.ts.

const noop = () => {};
const handlers = {
  onSubmitEmail: noop,
  onSubmitCode: noop,
  onResend: noop,
  onUseAnotherEmail: noop,
  onSignOut: noop,
  onRetryLoad: noop,
  onRetryProfile: noop,
  onGoogle: noop,
  onCopyLink: noop,
};
const render = (state: AccountState, inAppBrowser = false) =>
  renderToStaticMarkup(<AccountView state={state} inAppBrowser={inAppBrowser} linkCopied={false} {...handlers} />);

// Any character in the Myanmar Unicode block.
const MYANMAR = /[က-႟]/;

describe("AccountView", () => {
  it("loading", () => {
    const html = render({ step: "loading" });
    expect(html).toContain("Loading");
    expect(html).not.toMatch(MYANMAR);
    expect(html).not.toContain("<input");
  });

  it("email step: Log in, Google first, or, then an email field and Email me a code, English only", () => {
    const html = render({ step: "email", email: "", busy: false, notice: null });
    expect(html).toMatch(/<input[^>]*type="email"/);
    expect(html).toMatch(/<input[^>]*autoComplete="email"|<input[^>]*autocomplete="email"/i);
    expect(html).toMatch(/<h2[^>]*>Log in<\/h2>/);
    expect(html).toContain("See and manage your tickets.");
    expect(html).toContain('placeholder="name@example.com"');
    expect(html).toContain("Email me a code");
    const google = html.indexOf("Continue with Google");
    const or = html.indexOf("></div>or<div");
    const send = html.indexOf("Email me a code");
    expect(google).toBeGreaterThan(-1);
    expect(or).toBeGreaterThan(google);
    expect(send).toBeGreaterThan(or);
    expect(html).not.toContain("Send code");
    expect(html).not.toContain("Sign in with your email");
    expect(html).not.toMatch(MYANMAR);
  });

  it("the or divider's side lines are block-level divs, so they get height", () => {
    const html = render({ step: "email", email: "", busy: false, notice: null });
    const lines = html.match(/<(?:div|span)[^>]*class="h-px flex-1 bg-gray-200"[^>]*><\/(?:div|span)>/g) ?? [];
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line.startsWith("<div")).toBe(true);
    expect(html).not.toMatch(/<span[^>]*class="[^"]*h-px/);
  });

  it("the email step has no Your account page heading: its card's Log in is the title", () => {
    const email = render({ step: "email", email: "", busy: false, notice: null });
    expect(email).not.toContain("Your account");
    expect(email).not.toContain("<h1");
    expect(email).toMatch(/<h2[^>]*>Log in<\/h2>/);
    expect(email).not.toContain("My account");
  });

  it("the page heading is Your account on every other step", () => {
    for (const state of [
      { step: "code", email: "a@b.co", busy: false, notice: null },
      { step: "staffSession", canSignOut: true, busy: false },
      { step: "signedIn", email: "a@b.co", busy: false },
    ] as AccountState[]) {
      const html = render(state);
      expect(html).not.toMatch(/<h[12][^>]*>Log in<\/h[12]>/);
      expect(html).toContain("Your account");
    }
  });

  it("the pop-up hides the page heading; the email step is still titled Log in", () => {
    const email: AccountState = { step: "email", email: "", busy: false, notice: null };
    const popup = renderToStaticMarkup(
      <AccountView state={email} inAppBrowser={false} linkCopied={false} showPageHeading={false} {...handlers} />,
    );
    expect(popup).not.toContain("Your account");
    expect(popup).not.toContain("<h1");
    expect(popup).toMatch(/<h2[^>]*>Log in<\/h2>/);
  });

  it("AccountSignIn hides the page heading in dialog mode (source)", () => {
    const src = readFileSync(path.resolve(process.cwd(), "src/app/(public)/account/AccountSignIn.tsx"), "utf8");
    expect(src).toContain('showPageHeading={mode !== "dialog"}');
  });

  it("no message says please", () => {
    const src = readFileSync(path.resolve(process.cwd(), "src/app/(public)/account/AccountSignIn.tsx"), "utf8");
    expect(src).not.toMatch(/please/i);
  });

  it("every step is English only", () => {
    for (const state of [
      { step: "loading" },
      { step: "loadFailed" },
      { step: "email", email: "", busy: false, notice: null },
      { step: "email", email: "", busy: true, notice: null },
      { step: "code", email: "a@b.co", busy: false, notice: "wrongCode" },
      { step: "code", email: "a@b.co", busy: true, notice: null, resending: true },
      { step: "staffSession", canSignOut: true, busy: false },
      { step: "profileFailed", email: "a@b.co", busy: false },
      { step: "signedIn", email: "a@b.co", busy: false },
    ] as AccountState[]) {
      expect(render(state)).not.toMatch(MYANMAR);
      expect(render(state, true)).not.toMatch(MYANMAR);
    }
  });

  it("email step pre-fills the last address after 'Use another email'", () => {
    const html = render({ step: "email", email: "buyer@example.com", busy: false, notice: null });
    expect(html).toContain('value="buyer@example.com"');
  });

  it("email step: the too-many-codes notice", () => {
    const html = render({ step: "email", email: "a@b.co", busy: false, notice: "tooManyCodes" });
    expect(html).toContain("Too many codes requested");
    expect(html).toContain('role="alert"');
  });

  it("staff message after a code, English only", () => {
    const html = render({ step: "email", email: "", busy: false, notice: "staff" });
    expect(html).toContain(
      "This address belongs to a staff account. Use a different email to buy tickets.",
    );
  });

  it("staff session on load: its own text, no form, and no sign-out for a password session", () => {
    const html = render({ step: "staffSession", canSignOut: false, busy: false });
    expect(html).toContain("signed in as staff on this site");
    expect(html).toContain("use another browser");
    expect(html).not.toContain("Use a different email");
    expect(html).not.toContain("<input");
    expect(html).not.toContain("<button");
  });

  it("staff session on load: a left-over code session gets a Sign out button", () => {
    const html = render({ step: "staffSession", canSignOut: true, busy: false });
    expect(html).toMatch(/<button[^>]*>Sign out/);
  });

  it("code step: a 6-digit field, Use another email and Resend", () => {
    const html = render({ step: "code", email: "buyer@example.com", busy: false, notice: null });
    expect(html).toMatch(/<input[^>]*inputMode="numeric"|<input[^>]*inputmode="numeric"/i);
    expect(html).toMatch(/<input[^>]*autoComplete="one-time-code"|<input[^>]*autocomplete="one-time-code"/i);
    // Room for a pasted "482 913".
    expect(html).toMatch(/<input[^>]*maxlength="12"/i);
    expect(html).toContain("buyer@example.com");
    expect(html).toContain("Use another email");
    expect(html).toContain("Resend code");
  });

  it("code step never pre-fills the code field", () => {
    const html = render({ step: "code", email: "buyer@example.com", busy: false, notice: "wrongCode" });
    const codeInput = html.match(/<input[^>]*name="code"[^>]*>/)?.[0] ?? "";
    expect(codeInput).not.toBe("");
    expect(codeInput).not.toContain("value=");
    expect(html).toContain("wrong or has expired");
  });

  it("signed in: the account email and Sign out", () => {
    const html = render({ step: "signedIn", email: "buyer@example.com", busy: false });
    expect(html).toContain("buyer@example.com");
    expect(html).toContain("Sign out");
    expect(html).not.toContain("<input");
  });

  it("signed in: a My tickets link to /account/tickets, English only", () => {
    const html = render({ step: "signedIn", email: "buyer@example.com", busy: false });
    expect(html).toMatch(/<a[^>]+href="\/account\/tickets"[^>]*>/);
    expect(html).toContain("My tickets");
  });

  it("signed out: no My tickets link", () => {
    expect(render({ step: "email", email: "", busy: false, notice: null })).not.toContain("/account/tickets");
  });

  it("load failure offers Try again", () => {
    const html = render({ step: "loadFailed" });
    expect(html).toContain("Try again");
    expect(html).not.toMatch(MYANMAR);
  });

  it("profile failure offers Try again and Use another email", () => {
    const html = render({ step: "profileFailed", email: "buyer@example.com", busy: false });
    expect(html).toContain("Try again");
    expect(html).toContain("Use another email");
  });

  it("the account-ready notice asks to log in once more, English only", () => {
    const html = render({ step: "email", email: "a@b.co", busy: false, notice: "accountReady" });
    expect(html).toContain("Your account is ready. Log in once more to continue.");
    expect(html).not.toMatch(MYANMAR);
  });

  it("the deletion-in-progress notice", () => {
    const html = render({ step: "email", email: "", busy: false, notice: "deletion" });
    expect(html).toContain("being deleted");
    expect(html).not.toMatch(MYANMAR);
  });

  it("disables the buttons while busy", () => {
    const html = render({ step: "code", email: "buyer@example.com", busy: true, notice: null });
    expect(html.match(/<button[^>]*disabled/g)?.length).toBe(3);
  });

  it("both forms post, never a native GET that would put input in the URL", () => {
    for (const state of [
      { step: "email", email: "", busy: false, notice: null },
      { step: "code", email: "a@b.co", busy: false, notice: null },
    ] as AccountState[]) {
      expect(render(state)).toMatch(/<form[^>]*method="post"/);
    }
  });

  it("forms carry aria-busy", () => {
    expect(render({ step: "email", email: "a@b.co", busy: true, notice: null })).toMatch(
      /<form[^>]*aria-busy="true"/,
    );
    expect(render({ step: "code", email: "a@b.co", busy: false, notice: null })).toMatch(
      /<form[^>]*aria-busy="false"/,
    );
  });

  it("shows Sending… while sending a code", () => {
    const html = render({ step: "email", email: "a@b.co", busy: true, notice: null });
    expect(html).toContain("Sending…");
    expect(html).not.toMatch(MYANMAR);
  });

  it("shows Checking… while verifying, and Sending… on Resend", () => {
    const verifying = render({ step: "code", email: "a@b.co", busy: true, notice: null });
    expect(verifying).toContain("Checking…");
    const resending = render({ step: "code", email: "a@b.co", busy: true, notice: null, resending: true });
    expect(resending).toContain("Sending…");
    expect(resending).not.toContain("Checking…");
  });

  it("does not say Sending… while signing out", () => {
    const html = render({ step: "email", email: "", busy: true, notice: "staff", signingOut: true });
    expect(html).not.toContain("Sending…");
  });

  it("focuses the code field, and the email field only on returning", () => {
    expect(render({ step: "code", email: "a@b.co", busy: false, notice: null })).toMatch(
      /<input[^>]*name="code"[^>]*autofocus|<input[^>]*autofocus[^>]*name="code"/i,
    );
    const first = render({ step: "email", email: "", busy: false, notice: null });
    expect(first).not.toMatch(/autofocus/i);
    const back = render({ step: "email", email: "a@b.co", busy: false, notice: null });
    expect(back).toMatch(/autofocus/i);
  });

  it("has no native-review notes left (English only)", () => {
    const src = readFileSync(
      path.resolve(process.cwd(), "src/app/(public)/account/AccountSignIn.tsx"),
      "utf8",
    );
    expect(src).not.toMatch(/native review/i);
    expect(src).not.toContain("font-myanmar");
  });

  it("never logs or puts the code in a URL", () => {
    const src = readFileSync(
      path.resolve(process.cwd(), "src/app/(public)/account/AccountSignIn.tsx"),
      "utf8",
    );
    expect(src).not.toMatch(/console\./);
    expect(src).not.toMatch(/[?&]code=|searchParams/);
  });
});

describe("readProfileResponse", () => {
  it("reads the email from a profile", async () => {
    const res = new Response(JSON.stringify({ email: "a@b.co", name: null, locale: "my" }), { status: 200 });
    expect(await readProfileResponse(res)).toEqual({ email: "a@b.co", reason: undefined });
  });

  it("reads a top-level reason (sign_in_again) beside the email", async () => {
    const res = new Response(
      JSON.stringify({ email: "a@b.co", name: null, locale: "my", reason: "sign_in_again" }),
      { status: 201 },
    );
    expect(await readProfileResponse(res)).toEqual({ email: "a@b.co", reason: "sign_in_again" });
  });

  it("reads error.reason from a 403", async () => {
    const res = new Response(
      JSON.stringify({ error: { code: "FORBIDDEN", message: "x", reason: "staff" } }),
      { status: 403 },
    );
    expect(await readProfileResponse(res)).toEqual({ email: undefined, reason: "staff" });
  });

  it("a missing or non-string email comes back undefined", async () => {
    expect(await readProfileResponse(new Response(JSON.stringify({ name: "x" })))).toEqual({
      email: undefined,
      reason: undefined,
    });
    expect(await readProfileResponse(new Response(JSON.stringify({ email: 42 })))).toEqual({
      email: undefined,
      reason: undefined,
    });
  });

  it("a non-JSON body never throws", async () => {
    expect(await readProfileResponse(new Response("<html>502</html>", { status: 502 }))).toEqual({});
    expect(await readProfileResponse(new Response("", { status: 503 }))).toEqual({});
    expect(await readProfileResponse(new Response("null"))).toEqual({});
  });
});

// ─── Continue with Google (buyer accounts plan, Task 15) ────────────────────
describe("AccountView — Continue with Google", () => {
  const CHROME =
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36";
  const MESSENGER =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Messenger";
  const email: AccountState = { step: "email", email: "", busy: false, notice: null };

  it("a normal browser: the Google button, above the email field", () => {
    const html = render(email, isInAppBrowser(CHROME));
    expect(html).toMatch(/<button[^>]*type="button"[^>]*>[^]*Continue with Google/);
    expect(html.indexOf("Continue with Google")).toBeLessThan(html.indexOf('type="email"'));
    expect(html).not.toContain("doesn&#x27;t work inside this app");
    expect(html).not.toContain("Copy link");
  });

  it("an in-app browser (Messenger): no Google button, the explanation and Copy link", () => {
    const html = render(email, isInAppBrowser(MESSENGER));
    expect(html).not.toContain("Continue with Google");
    expect(html).toContain(
      "Google log-in doesn&#x27;t work inside this app. Open this page in Chrome or Safari, or use an email code.",
    );
    expect(html).toMatch(/<button[^>]*>[^]*Copy link/);
    expect(html).not.toMatch(MYANMAR);
    // The email code still works there.
    expect(html).toMatch(/<input[^>]*type="email"/);
  });

  it("Copy link confirms once copied", () => {
    const html = renderToStaticMarkup(
      <AccountView state={email} inAppBrowser linkCopied {...handlers} />,
    );
    expect(html).toContain("Link copied");
  });

  it("the Google button is disabled while busy, and says it is opening Google", () => {
    const html = render({ step: "email", email: "", busy: true, notice: null, google: true });
    expect(html).toMatch(/<button[^>]*disabled[^>]*>[^<]*Opening Google/);
    expect(html).not.toContain("Sending…");
  });

  it("the google_failed notice, English only", () => {
    const html = render({ step: "email", email: "", busy: false, notice: "googleFailed" });
    expect(html).toContain("We couldn&#x27;t log you in with Google");
    expect(html).toContain('role="alert"');
    expect(html).not.toMatch(MYANMAR);
  });

  it("only the email step offers Google", () => {
    for (const state of [
      { step: "code", email: "a@b.co", busy: false, notice: null },
      { step: "signedIn", email: "a@b.co", busy: false },
      { step: "profileFailed", email: "", busy: false },
    ] as AccountState[]) {
      expect(render(state)).not.toContain("Continue with Google");
    }
  });
});

// A Google buyer on ?notice=retry_profile starts with no address (email "").
// No screen reachable from there may show a blank address.
describe("AccountView — retry_profile never shows a blank address", () => {
  const start = initialAccount("retry_profile").state;
  const posted = (status: number, attempt = 0, extra: Partial<AccountEvent> = {}) =>
    ({ type: "profilePosted", status, attempt, ...extra }) as AccountEvent;
  const after = (...events: AccountEvent[]) => {
    let state = start;
    for (const e of events) state = accountReducer(state, e).state;
    return state;
  };
  const exhausted = after(posted(503, MAX_PROFILE_RETRIES));

  const reachable: [string, AccountState][] = [
    ["posting", start],
    ["a retry in flight", after(posted(503, 0))],
    ["retries ran out", exhausted],
    ["Try again after running out", accountReducer(exhausted, { type: "retryProfile" }).state],
    ["Use another email after running out", accountReducer(exhausted, { type: "useAnotherEmail" }).state],
    ["signed out after Use another email", after(posted(503, MAX_PROFILE_RETRIES), { type: "useAnotherEmail" }, { type: "signedOut" })],
    ["a 401", after(posted(401))],
    ["a 403", after(posted(403, 0, { reason: "staff" }))],
    ["a 409", after(posted(409))],
    ["a 200 without an email", after(posted(200))],
    ["sign_in_again", after(posted(201, 0, { email: "g@b.co", reason: "sign_in_again" }))],
  ];

  it.each(reachable)("%s", (_name, state) => {
    if (state.step === "signedIn" || state.step === "code") expect(state.email).not.toBe("");
    const html = render(state);
    // An address is only ever shown in <strong> (code step) or the signed-in
    // line; neither may be empty, and no "sent to" / "signed in as" line may
    // stand without one.
    expect(html).not.toMatch(/<strong[^>]*><\/strong>/);
    expect(html).not.toMatch(/<p[^>]*break-all[^>]*><\/p>/);
    // An email step with an empty field is the ordinary first-arrival screen,
    // not a blank address: it shows no "sent to" text.
    if (state.step === "email") expect(html).not.toContain("We sent a 6-digit code to");
  });

  it("success signs in with the server's address", () => {
    const state = after(posted(201, 0, { email: "g@b.co" }));
    expect(state).toEqual({ step: "signedIn", email: "g@b.co", busy: false });
    expect(render(state)).toContain("g@b.co");
  });
});
