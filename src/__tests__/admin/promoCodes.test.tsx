import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import PromoCodeForm, { unreadableField } from "@/app/admin/promo-codes/PromoCodeForm";
import PromoCodeList from "@/app/admin/promo-codes/PromoCodeList";
import Sidebar from "@/components/admin/Sidebar";
import type { PromoCodeView } from "@/lib/promo/promoCode";
import type { UserRole } from "@/types/database";

vi.mock("next/navigation", () => ({ usePathname: () => "/admin/promo-codes", useRouter: () => ({}) }));

const events = [{ id: "e1", name: "Festival" }];
const code = (over: Partial<PromoCodeView> = {}): PromoCodeView => ({
  id: "c1", code: "SKY10", discount_type: "percent", discount_value: 10, intake_id: "e1", start_date: "2027-01-01",
  end_date: "2027-01-31", max_uses: 100, is_active: true, locked: false, status: "active",
  results: { uses: 12, paid_orders: 9, net_sales: 405_000, discount_given: 45_000 }, ...over,
});
const none = () => {};
const list = (c: PromoCodeView, canEdit = true) =>
  renderToStaticMarkup(
    <PromoCodeList codes={[c]} events={events} currency="MMK" canEdit={canEdit} busyId={null} onEdit={none} onToggle={none} onDelete={none} />);
const form = (c: PromoCodeView | null) =>
  renderToStaticMarkup(<PromoCodeForm code={c} events={events} currency="SGD" onClose={none} onSave={async () => null} />);
const field = (html: string, id: string) => html.match(new RegExp(`<(?:input|select)[^>]*id="${id}"[^>]*>`))?.[0] ?? "missing";

describe("PromoCodeList", () => {
  it("shows the code's rules and results", () => {
    const html = list(code());
    for (const text of ["SKY10", "Active", "10% off", "Festival", "1 Jan 2027 to 31 Jan 2027", "12 / 100", "405,000 MMK", "45,000 MMK"]) {
      expect(html).toContain(text);
    }
  });

  it("shows a fixed amount, all events, no limit and no dates", () => {
    const html = list(code({ discount_type: "fixed", discount_value: 5_000, intake_id: null, start_date: null, end_date: null, max_uses: null, status: "used_up" }));
    for (const text of ["5,000 MMK off", "All events", "No end date", "Fully used"]) expect(html).toContain(text);
    expect(html).not.toContain("12 /");
  });

  it("offers Delete only for a code never used, and no buttons to staff", () => {
    expect(list(code())).toContain("Delete SKY10");
    expect(list(code({ locked: true }))).not.toContain("Delete SKY10");
    expect(list(code({ is_active: false }))).toContain("Resume SKY10");
    expect(list(code(), false)).not.toContain("<button");
  });
});

describe("PromoCodeForm", () => {
  it("leaves every field open for a new or unused code", () => {
    for (const html of [form(null), form(code())]) expect(html).not.toMatch(/<(input|select)[^>]*disabled=""/);
    expect(form(code({ discount_type: "fixed" }))).toContain("Amount off (SGD)");
  });

  it("locks a used code's fields, with the reason, but not its last day and limit", () => {
    const html = form(code({ locked: true }));
    expect(html).toContain("A buyer has used this code");
    for (const id of ["promo-code", "promo-type", "promo-value", "promo-event", "promo-start"]) expect(field(html, id)).toContain('disabled=""');
    for (const id of ["promo-end", "promo-limit"]) expect(field(html, id)).not.toContain("disabled=\"\"");
  });
});

describe("unreadableField", () => {
  const el = (id: string, badInput: boolean) => ({ id, validity: { badInput } });

  // The browser reports a half-typed date or number as "", which would save as "no end date" or "no limit".
  it("names a field the browser could not read", () => {
    expect(unreadableField([el("promo-code", false), el("promo-end", true)])).toBe("Finish the last day, or clear it.");
    expect(unreadableField([el("promo-start", true)])).toBe("Finish the first day, or clear it.");
    expect(unreadableField([el("promo-limit", true)])).toMatch(/use limit/);
    expect(unreadableField([el("promo-value", true)])).toMatch(/discount/);
  });

  it("lets readable and empty fields through", () => {
    expect(unreadableField([el("promo-end", false), { id: "" }])).toBeNull();
  });
});

describe("Sidebar", () => {
  it.each(["owner", "staff"] as UserRole[])("links to Promo codes for %s", (role) => {
    expect(renderToStaticMarkup(<Sidebar displayName="A" displayEmail="a@example.test" displayRole={role} schoolName="S" />))
      .toContain('href="/admin/promo-codes"');
  });
});
