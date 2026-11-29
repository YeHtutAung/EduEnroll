import { ACCOUNT_TICKETS_PATH } from "@/lib/tickets/accountTickets";

// ─── "Open my tickets" on the order pages (design 6.3, 8.1) ─────────────────
//
// Shown on the checkout success page and /enroll/payment/[ref] when the order
// has tickets on an account-bound event. Those tickets have no QR or PDF here;
// they open only on the buyer's signed-in ticket page, on the same host.

export const OPEN_MY_TICKETS_EN = "Open my tickets";
export const ACCOUNT_TICKETS_LINE_EN = "Your ticket is on your account. Sign in on this site to open it.";

export default function OpenMyTickets({ count, className = "" }: { count: number; className?: string }) {
  if (count <= 0) return null;

  return (
    <div
      data-account-tickets=""
      className={`rounded-xl border border-blue-200 bg-blue-50 p-4 text-center ${className}`}
    >
      <a
        href={ACCOUNT_TICKETS_PATH}
        className="inline-flex w-full items-center justify-center rounded-lg px-4 py-3 text-sm font-bold text-white"
        style={{ background: "#0f1f42" }}
      >
        {OPEN_MY_TICKETS_EN}
      </a>
      <p className="mt-2 text-xs text-blue-900">{ACCOUNT_TICKETS_LINE_EN}</p>
    </div>
  );
}
