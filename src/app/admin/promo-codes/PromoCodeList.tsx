import { formatCurrencySimple } from "@/lib/utils";
import type { PromoCodeStatus, PromoCodeView } from "@/lib/promo/promoCode";
import type { PromoEvent } from "./PromoCodeForm";

const STATUS: Record<PromoCodeStatus, { label: string; style: string }> = {
  active: { label: "Active", style: "bg-emerald-100 text-emerald-800" },
  scheduled: { label: "Scheduled", style: "bg-blue-100 text-blue-800" },
  ended: { label: "Ended", style: "bg-gray-200 text-gray-700" },
  used_up: { label: "Fully used", style: "bg-amber-100 text-amber-800" },
  paused: { label: "Paused", style: "bg-gray-200 text-gray-700" },
};

const day = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function dates({ start_date: s, end_date: e }: PromoCodeView): string {
  if (s && e) return `${day(s)} to ${day(e)}`;
  if (s) return `From ${day(s)}`;
  if (e) return `Until ${day(e)}`;
  return "No end date";
}

interface Props {
  codes: PromoCodeView[];
  events: PromoEvent[];
  currency: string;
  canEdit: boolean;
  /** The code being paused, resumed or deleted. */
  busyId: string | null;
  onEdit: (code: PromoCodeView) => void;
  onToggle: (code: PromoCodeView) => void;
  onDelete: (code: PromoCodeView) => void;
}

export default function PromoCodeList({ codes, events, currency, canEdit, busyId, onEdit, onToggle, onDelete }: Props) {
  const eventName = (id: string | null) =>
    id === null ? "All events" : events.find((e) => e.id === id)?.name ?? "One event";
  const button = "px-3 py-1.5 text-sm font-medium border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50";

  return (
    <ul className="space-y-3">
      {codes.map((c) => {
        const { label, style } = STATUS[c.status];
        const figures: [string, string][] = [
          ["Uses", c.max_uses === null ? String(c.results.uses) : `${c.results.uses} / ${c.max_uses}`],
          ["Paid orders", c.results.paid_orders.toLocaleString("en-US")],
          ["Ticket sales", formatCurrencySimple(c.results.net_sales, currency)],
          ["Discount given", formatCurrencySimple(c.results.discount_given, currency)],
        ];
        return (
          <li key={c.id} className="bg-white border border-gray-200 rounded-2xl p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono font-bold text-gray-900 break-all">{c.code}</span>
                  <span className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${style}`}>{label}</span>
                </div>
                <p className="mt-1 text-sm text-gray-600">
                  {c.discount_type === "percent" ? `${c.discount_value}% off` : `${formatCurrencySimple(c.discount_value, currency)} off`}
                  {" · "}{eventName(c.intake_id)}{" · "}{dates(c)}
                </p>
              </div>
              {canEdit && (
                <div className="flex gap-2">
                  <button type="button" className={button} disabled={busyId === c.id} onClick={() => onEdit(c)} aria-label={`Edit ${c.code}`}>Edit</button>
                  <button type="button" className={button} disabled={busyId === c.id} onClick={() => onToggle(c)}
                    aria-label={`${c.is_active ? "Pause" : "Resume"} ${c.code}`}>
                    {c.is_active ? "Pause" : "Resume"}
                  </button>
                  {!c.locked && (
                    <button type="button" className={`${button} text-red-700`} disabled={busyId === c.id} onClick={() => onDelete(c)} aria-label={`Delete ${c.code}`}>Delete</button>
                  )}
                </div>
              )}
            </div>
            <dl className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
              {figures.map(([name, value]) => (
                <div key={name}>
                  <dt className="text-xs text-gray-500">{name}</dt>
                  <dd className="text-sm font-semibold text-gray-900 break-words">{value}</dd>
                </div>
              ))}
            </dl>
          </li>
        );
      })}
    </ul>
  );
}
