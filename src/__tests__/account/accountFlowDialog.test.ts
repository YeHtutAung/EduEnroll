import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { accountReducer, bootPlan, initialAccount } from "@/app/(public)/account/accountFlow";

describe("bootPlan", () => {
  it("page mode reads ?next= and ?notice= from the URL, and strips the notice", () => {
    expect(bootPlan("page", "?next=%2Fenroll%2Fx&notice=staff")).toEqual({
      next: "/enroll/x",
      notice: "staff",
      stripNotice: true,
    });
    expect(bootPlan("page", "")).toEqual({ next: "/account", notice: null, stripNotice: false });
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

  it("boots through bootPlan", () => {
    expect(src).toContain("bootPlan(mode, window.location.search, next)");
  });
});
