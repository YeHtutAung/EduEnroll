"use client";

import { useState, type FormEvent } from "react";
import type { PromoMessage } from "@/lib/promo/promoOutcome";
import { changePromoCode } from "@/lib/promo/promoRequest";

const RELOAD_FAILED: PromoMessage = {
  message: "The total could not be updated. Please check your connection and reload this page.",
  message_mm: "စုစုပေါင်း ပမာဏကို ပြန်လည်တွက်ချက်၍ မရပါ။ အင်တာနက်ကို စစ်ဆေးပြီး စာမျက်နှာကို ပြန်ဖွင့်ပါ။",
};

/**
 * The buyer's promo code box. Keep it mounted for the whole life of the order:
 * it draws nothing when there is nothing to do, but it must still be there to
 * explain why a change was refused after payment started.
 */
export default function PromoCodeBox({
  orderRef,
  available,
  code,
  locked,
  disabled = false,
  onChanged,
  className = "mt-3 border-t border-gray-200 pt-3",
}: {
  orderRef: string;
  /** promo_available: a code could work on this order. */
  available: boolean | undefined;
  /** promo_code: the one the order holds. */
  code: string | null | undefined;
  /** price_locked: payment has started. The order summary still shows the code. */
  locked: boolean | undefined;
  /** The page is busy starting a payment. */
  disabled?: boolean;
  /** Reads the order again. Rejects if it can't. */
  onChanged: () => Promise<void>;
  className?: string;
}) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<PromoMessage | null>(null);

  // A held code can always be removed, even one that has since stopped working:
  // otherwise it could block the payment (price_changed).
  const canRemove = Boolean(code) && !locked;
  const canApply = Boolean(available) && !locked;
  if (!canRemove && !canApply && !problem) return null;

  async function change(next: string | null) {
    if (busy || disabled) return;
    setBusy(true);
    setProblem(null);
    const refused = await changePromoCode(orderRef, next);
    // Read the order again even when refused: the reason may be that it changed.
    let reloaded = true;
    try {
      await onChanged();
    } catch {
      reloaded = false;
    }
    if (!refused) setTyped("");
    setProblem(refused ?? (reloaded ? null : RELOAD_FAILED));
    setBusy(false);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (typed.trim()) void change(typed);
  }

  const off = busy || disabled;
  return (
    <div className={className}>
      {canRemove && (
        <div className="flex items-center justify-between gap-3 text-sm text-gray-700">
          <span className="min-w-0">
            <strong className="break-all">{code}</strong> applied
            <span className="font-myanmar block text-xs text-gray-500">အသုံးပြုထားသည်</span>
          </span>
          <button
            type="button"
            onClick={() => void change(null)}
            disabled={off}
            aria-label={`Remove promo code ${code}`}
            className="shrink-0 py-2 text-sm font-medium text-red-700 underline disabled:opacity-50"
          >
            Remove
          </button>
        </div>
      )}
      {canApply && (
        <form onSubmit={submit} className={canRemove ? "mt-2" : ""}>
          <label htmlFor="promo-code" className="mb-1 block text-xs font-semibold text-gray-600">
            Promo code / <span className="font-myanmar">ပရိုမိုကုဒ်</span>
          </label>
          <div className="flex gap-2">
            <input
              id="promo-code"
              type="text"
              value={typed}
              onChange={(e) => {
                setTyped(e.target.value);
                setProblem(null);
              }}
              maxLength={40}
              autoCapitalize="characters"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              disabled={off}
              aria-describedby={problem ? "promo-code-problem" : undefined}
              className="h-11 min-w-0 flex-1 rounded-lg border border-gray-300 bg-white px-3 text-base uppercase text-gray-900 outline-none focus:border-gray-900 disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={off || !typed.trim()}
              className="h-11 shrink-0 rounded-lg bg-gray-900 px-4 text-sm font-semibold text-white disabled:opacity-50"
            >
              {busy ? "Please wait..." : "Apply"}
            </button>
          </div>
        </form>
      )}
      {problem && (
        <p id="promo-code-problem" role="alert" className="mt-2 text-sm text-red-700">
          {problem.message}
          {problem.message_mm && <span className="font-myanmar mt-0.5 block text-xs">{problem.message_mm}</span>}
        </p>
      )}
    </div>
  );
}
