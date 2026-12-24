"use client";

import { useEffect, useState } from "react";
import {
  LOCKED_MESSAGE,
  changedFields,
  parsePromoCode,
  type PromoCodeInput,
  type PromoCodeView,
} from "@/lib/promo/promoCode";

export interface PromoEvent {
  id: string;
  name: string;
}

interface Props {
  /** null = a new code */
  code: PromoCodeView | null;
  events: PromoEvent[];
  currency: string;
  onClose: () => void;
  /** Sends the change. Returns the message to show, or null once saved. */
  onSave: (fields: Partial<PromoCodeInput>) => Promise<string | null>;
}

const INPUT =
  "w-full border border-gray-300 rounded-xl px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#1a3f8a] focus:border-transparent disabled:bg-gray-100 disabled:text-gray-500";
const LABEL = "block text-sm font-medium text-gray-700 mb-1.5";

const inputOf = (c: PromoCodeView): PromoCodeInput => ({
  code: c.code, discount_type: c.discount_type, discount_value: c.discount_value, intake_id: c.intake_id,
  start_date: c.start_date, end_date: c.end_date, max_uses: c.max_uses, is_active: c.is_active,
});

const UNREADABLE: Record<string, string> = {
  "promo-value": "Enter the discount as a number.",
  "promo-start": "Finish the first day, or clear it.",
  "promo-end": "Finish the last day, or clear it.",
  "promo-limit": "Enter the use limit as a number, or clear it.",
};

/**
 * The browser gives "" for a half-typed date or number, the same as for an empty
 * field. Without this check a code would quietly be saved with no end or no limit.
 */
export function unreadableField(fields: Iterable<{ id: string; validity?: { badInput: boolean } }>): string | null {
  for (const field of Array.from(fields)) {
    if (field.validity?.badInput) return UNREADABLE[field.id] ?? "Check the details.";
  }
  return null;
}

export default function PromoCodeForm({ code, events, currency, onClose, onSave }: Props) {
  const [text, setText] = useState(code?.code ?? "");
  const [type, setType] = useState(code?.discount_type ?? "percent");
  const [value, setValue] = useState(code ? String(code.discount_value) : "");
  const [event, setEvent] = useState(code?.intake_id ?? "");
  const [start, setStart] = useState(code?.start_date ?? "");
  const [end, setEnd] = useState(code?.end_date ?? "");
  const [limit, setLimit] = useState(code?.max_uses ? String(code.max_uses) : "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const locked = code?.locked ?? false;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const unreadable = unreadableField(e.currentTarget.querySelectorAll("input"));
    if (unreadable) return setError(unreadable);
    const parsed = parsePromoCode({
      code: text,
      discount_type: type,
      discount_value: value.trim() === "" ? null : Number(value),
      intake_id: event || null,
      start_date: start || null,
      end_date: end || null,
      max_uses: limit.trim() === "" ? null : Number(limit),
      is_active: code?.is_active ?? true,
    });
    if ("error" in parsed) return setError(parsed.error);

    // An edit sends only what this form changed.
    const fields = code ? changedFields(inputOf(code), parsed.input) : parsed.input;
    if (Object.keys(fields).length === 0) return onClose();
    setSaving(true);
    setError(null);
    const problem = await onSave(fields);
    setSaving(false);
    if (problem) setError(problem);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="promo-form-title">
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={onClose} aria-hidden="true" />
      <form onSubmit={submit} noValidate className="relative w-full max-w-lg max-h-full overflow-y-auto bg-white rounded-2xl shadow-xl p-6 space-y-4">
        <h2 id="promo-form-title" className="text-lg font-bold text-gray-900">
          {code ? `Edit ${code.code}` : "New promo code"}
        </h2>
        {locked && <p className="text-sm text-amber-800 bg-amber-50 rounded-xl px-3 py-2">{LOCKED_MESSAGE}</p>}

        <div>
          <label htmlFor="promo-code" className={LABEL}>Code</label>
          <input id="promo-code" value={text} onChange={(e) => setText(e.target.value.toUpperCase())} disabled={locked}
            maxLength={30} autoComplete="off" autoFocus={!locked} placeholder="SKY10" className={`${INPUT} font-mono`} />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="promo-type" className={LABEL}>Discount</label>
            <select id="promo-type" value={type} disabled={locked} className={INPUT}
              onChange={(e) => setType(e.target.value === "fixed" ? "fixed" : "percent")}>
              <option value="percent">Percentage</option>
              <option value="fixed">Fixed amount</option>
            </select>
          </div>
          <div>
            <label htmlFor="promo-value" className={LABEL}>{type === "percent" ? "Percent off (1–99)" : `Amount off (${currency})`}</label>
            <input id="promo-value" type="number" inputMode="numeric" min={1} max={type === "percent" ? 99 : undefined} step={1}
              value={value} onChange={(e) => setValue(e.target.value)} disabled={locked} className={INPUT} />
          </div>
        </div>
        <p className="text-xs text-gray-500">
          {type === "percent" ? "Taken off the ticket price." : "Taken off the whole order once, not off each ticket."}{" "}
          The online platform fee stays the same.
        </p>

        <div>
          <label htmlFor="promo-event" className={LABEL}>Works for</label>
          <select id="promo-event" value={event} onChange={(e) => setEvent(e.target.value)} disabled={locked} className={INPUT}>
            <option value="">All events</option>
            {events.map((ev) => <option key={ev.id} value={ev.id}>{ev.name}</option>)}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="promo-start" className={LABEL}>First day (optional)</label>
            <input id="promo-start" type="date" value={start} onChange={(e) => setStart(e.target.value)} disabled={locked} className={INPUT} />
          </div>
          <div>
            <label htmlFor="promo-end" className={LABEL}>Last day (optional)</label>
            <input id="promo-end" type="date" value={end} onChange={(e) => setEnd(e.target.value)} className={INPUT} />
          </div>
        </div>
        <p className="text-xs text-gray-500">Myanmar time. The code works until the end of the last day.</p>

        <div>
          <label htmlFor="promo-limit" className={LABEL}>Total uses (optional)</label>
          <input id="promo-limit" type="number" inputMode="numeric" min={1} step={1} value={limit}
            onChange={(e) => setLimit(e.target.value)} placeholder="No limit" className={INPUT} />
          <p className="mt-1.5 text-xs text-gray-500">One order is one use, however many tickets it has.</p>
        </div>

        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}

        <div className="flex justify-end gap-3 pt-2">
          <button type="button" onClick={onClose} className="px-4 py-2 text-sm font-medium text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50">
            Cancel
          </button>
          <button type="submit" disabled={saving} className="px-4 py-2 text-sm font-medium text-white bg-[#1a3f8a] rounded-lg hover:opacity-90 disabled:opacity-50">
            {saving ? "Saving…" : code ? "Save" : "Create code"}
          </button>
        </div>
      </form>
    </div>
  );
}
