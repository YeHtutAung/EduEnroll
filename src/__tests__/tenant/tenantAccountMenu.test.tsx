import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AccountMenuView } from "@/components/tenant/TenantAccountMenu";

const noop = () => {};
const render = (state: Parameters<typeof AccountMenuView>[0]["state"], open = false) =>
  renderToStaticMarkup(
    <AccountMenuView state={state} open={open} busy={false} onLogIn={noop} onToggle={noop} onLogOut={noop} />,
  );

describe("AccountMenuView", () => {
  it("loading keeps a fixed-width placeholder", () => {
    expect(render({ kind: "loading" })).toContain('data-account-menu="loading"');
  });

  it("signed out shows Log in (bilingual)", () => {
    const html = render({ kind: "signedOut" });
    expect(html).toContain("Log in");
    expect(html).toContain("အကောင့်ဝင်ရန်");
    expect(html).not.toContain("My tickets");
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

  it("a staff session renders nothing", () => {
    expect(render({ kind: "staff" })).toBe("");
  });
});
