import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import QrFormatSelect, {
  QR_FORMAT_HELP,
  QR_FORMAT_LABELS,
  QR_FORMAT_PROTECTED_HELP,
} from "@/components/admin/QrFormatSelect";
import type { TicketQrFormat } from "@/lib/tickets/qrPayload";

function radio(html: string, value: TicketQrFormat): string {
  return html.match(new RegExp(`<input[^>]*value="${value}"[^>]*>`))?.[0] ?? "";
}

function render(props: { value: TicketQrFormat; hasOrders: boolean; ticketProtection: boolean }) {
  return renderToStaticMarkup(<QrFormatSelect {...props} onChange={() => {}} />);
}

describe("QrFormatSelect", () => {
  it("offers both formats, the ticket id first and marked default", () => {
    const html = render({ value: "uuid", hasOrders: false, ticketProtection: false });
    expect(html).toContain("Ticket QR code");
    expect(html.indexOf(QR_FORMAT_LABELS.uuid)).toBeLessThan(html.indexOf(QR_FORMAT_LABELS.jwt));
    expect(QR_FORMAT_LABELS.uuid).toContain("(default)");
    expect(html).toContain(QR_FORMAT_HELP.replace(/'/g, "&#x27;"));
    expect(html).not.toContain(QR_FORMAT_PROTECTED_HELP);
  });

  it("shows the saved value and both choices are enabled without orders", () => {
    const html = render({ value: "jwt", hasOrders: false, ticketProtection: false });
    expect(radio(html, "jwt")).toContain('checked=""');
    expect(radio(html, "uuid")).not.toContain("checked");
    expect(radio(html, "jwt")).not.toContain("disabled");
    expect(radio(html, "uuid")).not.toContain("disabled");
  });

  it("is disabled once the event has orders", () => {
    const html = render({ value: "uuid", hasOrders: true, ticketProtection: false });
    expect(radio(html, "uuid")).toContain('disabled=""');
    expect(radio(html, "jwt")).toContain('disabled=""');
  });

  it("offers only the signed code while account-bound tickets are on", () => {
    const html = render({ value: "jwt", hasOrders: false, ticketProtection: true });
    expect(radio(html, "uuid")).toContain('disabled=""');
    expect(radio(html, "jwt")).not.toContain("disabled");
    expect(html).toContain(QR_FORMAT_PROTECTED_HELP);
  });
});
