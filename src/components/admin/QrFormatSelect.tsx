// ─── "Ticket QR code" on the event edit form ────────────────────────────────
//
// A pure view so it renders the same under renderToStaticMarkup. New events
// default to the bare ticket id for third-party list scanners (owner decision
// 2026-12-23); the signed code is chosen on the organiser's request.
//
// Disabled once the event has orders: buyers already hold QRs in the saved
// format, and PATCH /api/intakes/[id] refuses the change then (409). While
// account-bound tickets are on, only the signed code is offered: the database
// requires it (intakes_ticket_protection_needs_jwt).

import type { TicketQrFormat } from "@/lib/tickets/qrPayload";

export const QR_FORMAT_LABELS: Record<TicketQrFormat, string> = {
  uuid: "Ticket ID, for a third-party scanner (default)",
  jwt: "Signed code, for the KuuNyi scanner app",
};

export const QR_FORMAT_HELP =
  "A third-party scanner checks entries against the ticket list exported after sales close. Can't be changed once the event has orders.";
export const QR_FORMAT_PROTECTED_HELP = "Account-bound tickets always use the signed code.";

const OPTIONS: TicketQrFormat[] = ["uuid", "jwt"];

export default function QrFormatSelect({
  value,
  hasOrders,
  ticketProtection,
  onChange,
}: {
  value: TicketQrFormat;
  hasOrders: boolean;
  ticketProtection: boolean;
  onChange: (value: TicketQrFormat) => void;
}) {
  return (
    <fieldset>
      <legend className="text-sm font-medium text-gray-700">Ticket QR code</legend>
      <div className="mt-2 space-y-1.5">
        {OPTIONS.map((option) => {
          const disabled = hasOrders || (ticketProtection && option === "uuid");
          return (
            <label
              key={option}
              className={`flex items-center gap-2 text-sm text-gray-700 ${disabled ? "opacity-60" : "cursor-pointer"}`}
            >
              <input
                type="radio"
                name="ticket_qr_format"
                value={option}
                checked={value === option}
                disabled={disabled}
                onChange={() => onChange(option)}
                className="h-4 w-4 border-gray-300"
              />
              {QR_FORMAT_LABELS[option]}
            </label>
          );
        })}
      </div>
      <p className="mt-1.5 text-xs text-gray-400">{QR_FORMAT_HELP}</p>
      {ticketProtection && <p className="mt-1 text-xs text-gray-400">{QR_FORMAT_PROTECTED_HELP}</p>}
    </fieldset>
  );
}
