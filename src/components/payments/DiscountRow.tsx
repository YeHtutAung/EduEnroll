import { formatCurrencySimple } from "@/lib/utils";

/** The promo discount line of an order summary. Nothing when there is none. */
export default function DiscountRow({
  amount,
  code,
  currency,
  className = "flex justify-between text-sm",
}: {
  amount: number | null | undefined;
  code?: string | null;
  /** Left out where the page shows plain numbers. */
  currency?: string;
  className?: string;
}) {
  if (!amount) return null;
  return (
    <div className={className}>
      <span>
        Promo discount{code ? ` (${code})` : ""} / <span className="font-myanmar">ပရိုမို လျှော့ဈေး</span>
      </span>
      <span className="shrink-0 whitespace-nowrap pl-3 font-medium text-[#1a6b3c]">
        -{currency ? formatCurrencySimple(amount, currency) : amount.toLocaleString()}
      </span>
    </div>
  );
}
