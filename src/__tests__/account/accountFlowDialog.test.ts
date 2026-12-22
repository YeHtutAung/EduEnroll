import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { accountReducer, bootPlan, hrefWithoutNotice, initialAccount } from "@/app/(public)/account/accountFlow";

describe("bootPlan", () => {
  it("page mode reads ?next= and ?notice= from the URL, and strips the notice", () => {
    expect(bootPlan("page", "?next=%2Fenroll%2Fx&notice=staff")).toEqual({
      next: "/enroll/x",
      notice: "staff",
      stripNotice: true,
    });
  });

  it("page mode with no ?next=, or an unsafe one, lands on My tickets; an explicit safe next is kept", () => {
    expect(bootPlan("page", "")).toEqual({ next: "/account/tickets", notice: null, stripNotice: false });
    expect(bootPlan("page", "?next=%2F%2Fevil").next).toBe("/account/tickets"); // unsafe → My tickets
    expect(bootPlan("page", "?next=%2Fenroll%2Fx").next).toBe("/enroll/x"); // explicit safe next kept
    expect(bootPlan("page", "?next=%2Faccount").next).toBe("/account"); // explicit /account kept
  });

  it("dialog mode never reads the host page's URL; next is the given page", () => {
    expect(bootPlan("dialog", "?next=%2Fevil&notice=staff", "/enroll/plan-2026?x=1")).toEqual({
      next: "/enroll/plan-2026?x=1",
      notice: null,
      stripNotice: false,
    });
    // An unsafe page falls back to /account, like every next.
    expect(bootPlan("dialog", "", "//evil.example").next).toBe("/account");
  });

  it("dialog boot starts with the profile load", () => {
    expect(initialAccount(bootPlan("dialog", "", "/x").notice).effects).toEqual([{ type: "loadProfile" }]);
  });

  it("a buyer already signed in reaches signedIn on the profile load, even with next=/account", () => {
    const t = accountReducer({ step: "loading" }, { type: "profileLoaded", status: 200, email: "a@b.co" }, { next: "/account" });
    expect(t.state.step).toBe("signedIn");
  });
});

describe("AccountSignIn dialog wiring (source)", () => {
  const src = readFileSync(path.join(process.cwd(), "src/app/(public)/account/AccountSignIn.tsx"), "utf8");

  it("ignores goNext in dialog mode", () => {
    expect(src).toMatch(/case "goNext": \{\s*\n\s*if \(mode === "dialog"\) return;/);
  });

  it("calls onSignedIn when the state reaches signedIn (not via goNext)", () => {
    expect(src).toMatch(/mode === "dialog" && state\.step === "signedIn"/);
  });

  it("goNext in page mode is a full page load, not a client-side replace", () => {
    expect(src).toContain("window.location.assign(effect.to)");
    expect(src).not.toContain("router.replace(effect.to)");
  });

  it("boots through bootPlan", () => {
    expect(src).toContain("bootPlan(mode, window.location.search, next)");
  });
});

// ─── /auth/callback's notice redirects carry `next` (Codex on #529) ─────────
// The callback now sends /account?notice=X&next=<checkout or claim> for
// google_failed, retry_profile and sign_in_again. These replay that exact
// query through bootPlan and the reducer: the buyer resumes at `next`.
describe("notice + next from /auth/callback", () => {
  const CHECKOUT = "/enroll/sky-2026/checkout?tier=a&qty=2";
  const query = (notice: string, next?: string) =>
    "?" + new URLSearchParams(next ? { notice, next } : { notice }).toString();

  it("bootPlan reads both, and stripping the notice keeps next in the URL", () => {
    const search = query("retry_profile", CHECKOUT);
    expect(bootPlan("page", search)).toEqual({ next: CHECKOUT, notice: "retry_profile", stripNotice: true });
    const left = new URL(hrefWithoutNotice(`https://t.kuunyi.com/account${search}`));
    expect(left.searchParams.get("notice")).toBeNull();
    expect(left.searchParams.get("next")).toBe(CHECKOUT);
  });

  it("retry_profile: a successful automatic profile retry goes to next", () => {
    const plan = bootPlan("page", query("retry_profile", CHECKOUT));
    const ctx = { next: plan.next };
    const first = initialAccount(plan.notice);
    expect(first.effects).toEqual([{ type: "postProfile", attempt: 0, delayMs: 0 }]);
    const retry = accountReducer(first.state, { type: "profilePosted", status: 503, attempt: 0 }, ctx);
    expect(retry.effects[0]).toMatchObject({ type: "postProfile", attempt: 1 });
    const done = accountReducer(retry.state, { type: "profilePosted", status: 200, attempt: 1, email: "a@b.co" }, ctx);
    expect(done.state.step).toBe("signedIn");
    expect(done.effects).toEqual([{ type: "goNext", to: CHECKOUT }]);
  });

  it("retry_profile: the manual Try again also goes to next", () => {
    const plan = bootPlan("page", query("retry_profile", CHECKOUT));
    const ctx = { next: plan.next };
    let t = initialAccount(plan.notice);
    for (let attempt = 0; attempt <= 2; attempt++) {
      t = accountReducer(t.state, { type: "profilePosted", status: 503, attempt }, ctx);
    }
    expect(t.state).toMatchObject({ step: "profileFailed", busy: false });
    t = accountReducer(t.state, { type: "retryProfile" }, ctx);
    t = accountReducer(t.state, { type: "profilePosted", status: 201, attempt: 0, email: "a@b.co" }, ctx);
    expect(t.effects).toEqual([{ type: "goNext", to: CHECKOUT }]);
  });

  it("sign_in_again: the next sign-in (Google or an email code) goes to next", () => {
    const plan = bootPlan("page", query("sign_in_again", CHECKOUT));
    const ctx = { next: plan.next };
    const first = initialAccount(plan.notice);
    expect(first.effects).toEqual([{ type: "signOutLocal" }]);
    const email = accountReducer(first.state, { type: "signedOut" }, ctx);
    expect(email.state).toMatchObject({ step: "email", notice: "accountReady", busy: false });

    // Google again: Google returns through the callback carrying next.
    expect(accountReducer(email.state, { type: "googleClicked" }, ctx).effects).toEqual([
      { type: "startGoogle", next: CHECKOUT },
    ]);

    // An email code instead.
    let t = accountReducer(email.state, { type: "submitEmail", email: "a@b.co" }, ctx);
    t = accountReducer(t.state, { type: "codeSent" }, ctx);
    t = accountReducer(t.state, { type: "submitCode", code: "123456" }, ctx);
    t = accountReducer(t.state, { type: "codeVerified" }, ctx);
    t = accountReducer(t.state, { type: "profilePosted", status: 200, attempt: 0, email: "a@b.co" }, ctx);
    expect(t.effects).toEqual([{ type: "goNext", to: CHECKOUT }]);
  });

  it("google_failed: trying Google again keeps next", () => {
    const plan = bootPlan("page", query("google_failed", CHECKOUT));
    const first = initialAccount(plan.notice);
    expect(first.state).toMatchObject({ step: "email", notice: "googleFailed" });
    expect(accountReducer(first.state, { type: "googleClicked" }, { next: plan.next }).effects).toEqual([
      { type: "startGoogle", next: CHECKOUT },
    ]);
  });

  it("staff / deleting arrive without next and land on My tickets", () => {
    expect(bootPlan("page", query("staff")).next).toBe("/account/tickets");
    expect(bootPlan("page", query("deleting")).next).toBe("/account/tickets");
  });

  it("an unsafe next beside a notice is not followed", () => {
    expect(bootPlan("page", query("retry_profile", "//evil.example")).next).toBe("/account/tickets");
  });
});
