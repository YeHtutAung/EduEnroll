import { describe, expect, it } from "vitest";
import { canDismiss, closeAction, dialogDestination, sessionMayExist } from "@/components/tenant/accountDialogPolicy";
import type { AccountState } from "@/app/(public)/account/accountFlow";

describe("canDismiss", () => {
  it("blocks closing while anything is in flight (send, verify, profile POST, sign-out)", () => {
    const busy: AccountState[] = [
      { step: "code", email: "a@b.co", busy: true, notice: null },
      { step: "email", email: "", busy: true, notice: null },
      { step: "profileFailed", email: "", busy: true },
      { step: "staffSession", canSignOut: true, busy: true },
    ];
    for (const s of busy) expect(canDismiss(s)).toBe(false);
  });

  it("allows closing when idle, and before the flow has booted", () => {
    expect(canDismiss(null)).toBe(true);
    expect(canDismiss({ step: "loading" })).toBe(true);
    expect(canDismiss({ step: "email", email: "", busy: false, notice: null })).toBe(true);
    expect(canDismiss({ step: "code", email: "a@b.co", busy: false, notice: "wrongCode" })).toBe(true);
  });
});

describe("sessionMayExist / closeAction", () => {
  it("a session may exist once a code was accepted (profile failed) or signed in", () => {
    expect(sessionMayExist({ step: "profileFailed", email: "", busy: false })).toBe(true);
    expect(sessionMayExist({ step: "signedIn", email: "a@b.co", busy: false })).toBe(true);
    expect(sessionMayExist({ step: "code", email: "a@b.co", busy: false, notice: "wrongCode" })).toBe(false);
    expect(sessionMayExist({ step: "staffSession", canSignOut: false, busy: false })).toBe(false);
    expect(sessionMayExist(null)).toBe(false);
  });

  it("closing reloads after a possible session, otherwise just closes", () => {
    expect(closeAction(true)).toBe("reload");
    expect(closeAction(false)).toBe("close");
  });
});

describe("dialogDestination", () => {
  it("tickets: Google returns to My tickets and signed-in goes there", () => {
    expect(dialogDestination("tickets", "/enroll/x?a=1")).toEqual({ next: "/account/tickets", onSignedIn: "assign" });
  });

  it("stay (default): Google returns here and signed-in reloads", () => {
    expect(dialogDestination("stay", "/enroll/x?a=1")).toEqual({ next: "/enroll/x?a=1", onSignedIn: "reload" });
  });
});
