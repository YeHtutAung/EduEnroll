"use client";

import { useState } from "react";
import { useToast } from "@/components/ui/Toast";
import type { EnrollmentStatus } from "@/types/database";

export interface CollectedState {
  collected_at: string | null;
  collected_by_name: string | null;
}

export function CollectedBadge() {
  return (
    <span className="inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium bg-violet-50 text-violet-700 border border-violet-200">
      Collected
    </span>
  );
}

function fmtWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * The buyer took their PHYSICAL ticket(s) for the whole order before event day.
 * Any staff member can mark it; only the owner can undo it. It changes neither
 * the order status nor the payment. While collected, the order's e-ticket QRs
 * do not admit at the gate.
 */
export default function PhysicalTicketCollected({
  enrollmentId,
  orderStatus,
  collectedAt,
  collectedByName,
  canUndo,
  onChange,
}: {
  enrollmentId: string;
  orderStatus: EnrollmentStatus;
  collectedAt: string | null;
  collectedByName: string | null;
  canUndo: boolean;
  onChange: (state: CollectedState) => void;
}) {
  const toast = useToast();
  const [confirming, setConfirming] = useState<"collect" | "undo" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(method: "POST" | "DELETE") {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/enrollments/${enrollmentId}/collected`, { method });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && data.collected_at) {
        // Someone else marked it first: show theirs.
        onChange({ collected_at: data.collected_at, collected_by_name: data.collected_by_name ?? null });
        setConfirming(null);
        toast.error(data.message || "This order is already collected.");
        return;
      }
      if (!res.ok) throw new Error(data.message || data.error || `${res.status}`);
      onChange({
        collected_at: data.collected_at ?? null,
        collected_by_name: data.collected_by_name ?? null,
      });
      setConfirming(null);
      toast.success(method === "POST" ? "Marked as collected." : "Collected mark removed.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update the order.");
    } finally {
      setBusy(false);
    }
  }

  const canCollect = orderStatus === "confirmed";

  return (
    <div className="rounded-xl border border-gray-100 bg-gray-50 p-4 space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-bold text-gray-400 uppercase tracking-wider">Physical ticket</span>
        {collectedAt ? (
          <CollectedBadge />
        ) : (
          <span className="inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium bg-white text-gray-500 border border-gray-200">
            Not collected
          </span>
        )}
      </div>

      {collectedAt ? (
        <p className="text-sm text-gray-500">
          Collected <span className="text-gray-800">{fmtWhen(collectedAt)}</span>
          {collectedByName && (
            <>
              {" "}by <span className="text-gray-800">{collectedByName}</span>
            </>
          )}
          . The e-ticket QR no longer works at the gate.
        </p>
      ) : !canCollect ? (
        <p className="text-xs text-gray-400">Only confirmed orders can be collected.</p>
      ) : null}

      {error && <p className="text-xs text-red-600">{error}</p>}

      {confirming ? (
        <div className="space-y-2">
          <p className="text-xs text-red-700">
            {confirming === "collect"
              ? "Hand over the physical ticket for every runner in this order. After this, the order's e-ticket QR no longer works at the gate."
              : "Remove the collected mark? The order's e-ticket QR works at the gate again."}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => submit(confirming === "collect" ? "POST" : "DELETE")}
              disabled={busy}
              className="flex-1 px-3 py-2 text-xs font-medium text-white bg-violet-600 rounded-lg hover:bg-violet-700 disabled:opacity-50 transition-colors"
            >
              {busy ? "Saving…" : confirming === "collect" ? "Yes, collected" : "Yes, undo"}
            </button>
            <button
              type="button"
              onClick={() => setConfirming(null)}
              disabled={busy}
              className="px-3 py-2 text-xs font-medium text-gray-600 bg-white border border-gray-200 rounded-lg hover:bg-gray-50 disabled:opacity-50 transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : collectedAt ? (
        canUndo && (
          <button
            type="button"
            onClick={() => {
              setError(null);
              setConfirming("undo");
            }}
            className="w-full px-3 py-2 text-xs font-medium text-gray-600 bg-white border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors"
          >
            Undo collected
          </button>
        )
      ) : (
        canCollect && (
          <button
            type="button"
            onClick={() => {
              setError(null);
              setConfirming("collect");
            }}
            className="w-full px-3 py-2 text-xs font-medium text-white bg-violet-600 rounded-lg hover:bg-violet-700 transition-colors"
          >
            Mark ticket collected
          </button>
        )
      )}
    </div>
  );
}
