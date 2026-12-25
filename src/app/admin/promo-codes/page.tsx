"use client";

import { useCallback, useEffect, useState } from "react";
import ConfirmModal from "@/components/ui/ConfirmModal";
import { useToast } from "@/components/ui/Toast";
import { useRole } from "@/components/admin/RoleContext";
import { useTenantLabels } from "@/components/admin/TenantLabelsContext";
import type { PromoCodeInput, PromoCodeView } from "@/lib/promo/promoCode";
import PromoCodeForm, { type PromoEvent } from "./PromoCodeForm";
import PromoCodeList from "./PromoCodeList";

const API = "/api/admin/promo-codes";
type Loaded = { enabled: boolean; codes: PromoCodeView[]; events: PromoEvent[] };

/** Sends a change. Returns the message to show, or null when it worked. */
async function send(url: string, method: string, body?: unknown): Promise<string | null> {
  try {
    const res = await fetch(url, {
      method,
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });
    if (res.ok) return null;
    const reply = await res.json().catch(() => null);
    return reply?.message ?? "Something went wrong. Please try again.";
  } catch {
    return "Could not connect. Please try again.";
  }
}

export default function PromoCodesPage() {
  const toast = useToast();
  const { currency } = useTenantLabels();
  const canEdit = useRole() === "owner";
  const [data, setData] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<PromoCodeView | "new" | null>(null);
  const [deleting, setDeleting] = useState<PromoCodeView | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(API, { cache: "no-store" });
      if (!res.ok) throw new Error();
      setData(await res.json());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const closeForm = useCallback(() => setEditing(null), []);
  const closeDelete = useCallback(() => setDeleting(null), []);

  async function save(fields: Partial<PromoCodeInput>): Promise<string | null> {
    const problem = editing === "new"
      ? await send(API, "POST", fields)
      : await send(`${API}/${(editing as PromoCodeView).id}`, "PATCH", fields);
    if (problem) return problem;
    setEditing(null);
    toast.success("Promo code saved.");
    await load();
    return null;
  }

  async function change(code: PromoCodeView, method: "PATCH" | "DELETE", body: unknown, done: string) {
    setBusyId(code.id);
    const problem = await send(`${API}/${code.id}`, method, body);
    if (problem) toast.error(problem);
    else toast.success(done);
    await load();
    setBusyId(null);
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-5xl mx-auto">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Promo codes</h1>
          <p className="text-sm text-gray-500 font-myanmar mt-1">ပရိုမိုကုဒ်များ</p>
        </div>
        {canEdit && data && (
          <button type="button" onClick={() => setEditing("new")} className="px-4 py-2.5 text-sm font-semibold text-white bg-[#1a3f8a] rounded-xl hover:opacity-90">
            New promo code
          </button>
        )}
      </div>

      {data && !data.enabled && (
        <p className="mb-4 text-sm text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">
          Buyers can&apos;t use promo codes yet. You can prepare codes now; please don&apos;t share them until this message is gone.
        </p>
      )}
      {failed && (
        <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 text-sm text-red-800 bg-red-50 border border-red-200 rounded-xl px-4 py-3">
          <span>{data ? "Could not refresh. The figures below may be old." : "Could not load promo codes."}</span>
          <button type="button" onClick={() => void load()} className="font-semibold underline">Try again</button>
        </div>
      )}

      {!data && !failed && <div className="h-32 animate-pulse rounded-2xl bg-gray-200" aria-label="Loading" />}
      {data && data.codes.length === 0 && (
        <p className="bg-white border border-gray-200 rounded-2xl p-8 text-center text-sm text-gray-600">
          {canEdit ? "No promo codes yet. Create one to give buyers a discount." : "No promo codes yet. The account owner can create them."}
        </p>
      )}
      {data && data.codes.length > 0 && (
        <>
          <PromoCodeList codes={data.codes} events={data.events} currency={currency} canEdit={canEdit} busyId={busyId}
            onEdit={setEditing} onDelete={setDeleting}
            onToggle={(c) => void change(c, "PATCH", { is_active: !c.is_active }, c.is_active ? `${c.code} is paused.` : `${c.code} is no longer paused.`)} />
          <p className="mt-4 text-xs text-gray-500">
            Uses count every order holding the code, paid or waiting for payment. Rejected and expired orders give their use back.
            Ticket sales are paid orders after the discount, without the platform fee.
          </p>
        </>
      )}

      {editing && data && (
        <PromoCodeForm key={editing === "new" ? "new" : editing.id} code={editing === "new" ? null : editing}
          events={data.events} currency={currency} onClose={closeForm} onSave={save} />
      )}
      {deleting && (
        <ConfirmModal title={`Delete ${deleting.code}?`} message="No buyer has used this code. This can't be undone."
          onCancel={closeDelete}
          onConfirm={() => { const c = deleting; setDeleting(null); void change(c, "DELETE", undefined, `${c.code} is deleted.`); }} />
      )}
    </div>
  );
}
