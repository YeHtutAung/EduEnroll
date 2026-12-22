import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AccountMenuView } from "@/components/tenant/TenantAccountMenu";

const noop = () => {};
const MYANMAR = /[က-႟]/;
const render = (state: Parameters<typeof AccountMenuView>[0]["state"], open = false) =>
  renderToStaticMarkup(
    <AccountMenuView state={state} open={open} busy={false} onLogIn={noop} onToggle={noop} onLogOut={noop} />,
  );

describe("AccountMenuView", () => {
  it("loading keeps a fixed-width placeholder", () => {
    expect(render({ kind: "loading" })).toContain('data-account-menu="loading"');
  });

  it("signed out shows a Log in pill, English only", () => {
    const html = render({ kind: "signedOut" });
    expect(html).toContain("Log in");
    expect(html).toContain("rounded-full");
    expect(html).not.toMatch(MYANMAR);
    expect(html).not.toContain("My tickets");
  });

  it("signed in shows My tickets and the account initial, English only", () => {
    const html = render({ kind: "signedIn", email: "a@b.co" });
    expect(html).toContain("My tickets");
    expect(html).toContain('href="/account/tickets"');
    expect(html).toMatch(/>A<\/button>/);
    expect(html).not.toMatch(MYANMAR);
    expect(render({ kind: "signedIn", email: "a@b.co" }, true)).not.toMatch(MYANMAR);
  });

  it("an empty email still shows an initial: ?", () => {
    expect(render({ kind: "signedIn", email: "" })).toMatch(/aria-label="Account"[^>]*>\?<\/button>/);
  });

  it("the header Log in aims at My tickets (source)", () => {
    const src = readFileSync(path.join(process.cwd(), "src/components/tenant/TenantAccountMenu.tsx"), "utf8");
    expect(src).toContain('dialog.open({ after: "tickets" })');
    expect(src).toContain('"/account?next=%2Faccount%2Ftickets"');
    expect(src).not.toContain("NEEDS NATIVE REVIEW");
  });

  it("a buyer gets My tickets linking to /account/tickets, and the email + Log out when open", () => {
    const closed = render({ kind: "signedIn", email: "a@b.co" });
    expect(closed).toContain('href="/account/tickets"');
    expect(closed).toContain("My tickets");
    expect(closed).not.toContain("Log out");
    const open = render({ kind: "signedIn", email: "a@b.co" }, true);
    expect(open).toContain("a@b.co");
    expect(open).toContain("Log out");
  });

  it("signed out with hideLogIn (on /account) renders nothing", () => {
    expect(
      renderToStaticMarkup(
        <AccountMenuView state={{ kind: "signedOut" }} open={false} busy={false} hideLogIn onLogIn={noop} onToggle={noop} onLogOut={noop} />,
      ),
    ).toBe("");
  });

  it("hideLogIn does not hide My tickets for a buyer", () => {
    const html = renderToStaticMarkup(
      <AccountMenuView state={{ kind: "signedIn", email: "a@b.co" }} open={false} busy={false} hideLogIn onLogIn={noop} onToggle={noop} onLogOut={noop} />,
    );
    expect(html).toContain("My tickets");
  });

  it("the menu closes on Escape and outside pointerdown, listening only while open (source)", () => {
    const src = readFileSync(path.join(process.cwd(), "src/components/tenant/TenantAccountMenu.tsx"), "utf8");
    expect(src).toContain('addEventListener("pointerdown"');
    expect(src).toContain('removeEventListener("pointerdown"');
    expect(src).toContain('"Escape"');
    expect(src).toContain('usePathname()');
  });

  it("a staff session renders nothing", () => {
    expect(render({ kind: "staff" })).toBe("");
  });
});
