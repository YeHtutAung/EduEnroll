"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { orderTotals, runnerExportCells, type RunnerRow } from "@/lib/enrollment/attendees";
import StatusBadge from "@/components/ui/StatusBadge";
import LoadingSpinner from "@/components/ui/LoadingSpinner";
import { useToast } from "@/components/ui/Toast";
import { useRole } from "@/components/admin/RoleContext";
import { useTenantLabels } from "@/components/admin/TenantLabelsContext";
import { mm } from "@/lib/mm-labels";
import { formatCurrencySimple, resolveEmailFromFormData } from "@/lib/utils";
import EmailTypoHint from "@/components/enrollment/EmailTypoHint";
import type { EnrollmentStatus, Intake, JlptLevel, PaymentStatus } from "@/types/database";
import { holderHistoryLine } from "./holderHistory";
import PhysicalTicketCollected, { CollectedBadge, type CollectedState } from "./PhysicalTicketCollected";
import { createStudentsLoader } from "./studentsLoader";

// ── Types ─────────────────────────────────────────────────────────────────────

interface StudentRow {
  enrollment_id: string;
  enrollment_ref: string;
  student_name_en: string;
  student_name_mm: string | null;
  phone: string;
  form_data: Record<string, string> | null;
  status: EnrollmentStatus;
  enrolled_at: string;
  class_level: JlptLevel;
  intake_name: string;
  /** Tickets after any promo discount. */
  fee_amount: number;
  ticket_subtotal: number;
  discount_amount: number;
  promo_code: string | null;
  quantity: number;
  items?: { class_level: string; quantity: number; fee_amount: number; subtotal: number }[] | null;
  telegram_linked: boolean;
  telegram_phone: string | null;
  telegram_channel_name: string | null;
  /** Physical ticket handed over for the whole order. Not the order or payment status. */
  collected_at?: string | null;
  collected_by_name?: string | null;
  /** Per-ticket answers (runner name, jersey size…), one row per ticket. */
  runners?: RunnerRow[];
}

interface FormFieldDef {
  field_key: string;
  field_label: string;
  field_type: string;
  sort_order: number;
  is_required?: boolean;
  options?: string[] | null;
  /** Asked once per ticket (runner) rather than once per order. */
  per_attendee?: boolean;
}

interface StudentDetail {
  enrollment_id: string;
  enrollment_ref: string;
  student_name_en: string;
  student_name_mm: string | null;
  nrc_number: string | null;
  phone: string;
  email: string | null;
  /** Set on an account order: its email is the account's and can't be edited here. */
  buyer_id?: string | null;
  form_data: Record<string, string>;
  form_fields: FormFieldDef[];
  status: EnrollmentStatus;
  enrolled_at: string;
  collected_at?: string | null;
  collected_by_name?: string | null;
  class_level: string | null;
  intake_name: string | null;
  fee_amount: number | null;
  discount_amount: number;
  promo_code: string | null;
  items?: { class_level: string; quantity: number; fee_amount: number; subtotal: number }[] | null;
  runners?: RunnerRow[];
  payment: {
    id: string;
    status: PaymentStatus;
    payment_method: string | null;
    payment_ref: string | null;
    amount: number;
    bank_reference: string | null;
    payer_institution: string | null;
    submitted_at: string;
    verified_at: string | null;
    proof_signed_url: string | null;
  } | null;
}

interface Pagination {
  page: number;
  page_size: number;
  total: number;
  total_pages: number;
}

interface Filters {
  intakeId: string;
  level: string;
  status: string;
  search: string;
  telegram: string;
  channel: string;
  /** "yes" | "no" | "": physical ticket collected or not. */
  collected: string;
}

interface ChannelOption {
  id: string;
  name: string;
}

// ── Constants ─────────────────────────────────────────────────────────────────

const ENROLLMENT_STATUSES: { value: EnrollmentStatus; label: string }[] = [
  { value: "pending_payment",   label: "Pending Payment"   },
  { value: "payment_submitted", label: "Payment Submitted" },
  { value: "partial_payment",   label: "Partial Payment"   },
  { value: "confirmed",         label: "Confirmed"         },
  { value: "rejected",          label: "Rejected"          },
];

const LEVEL_COLORS: Record<string, string> = {
  N5: "#1a6b3c",
  N4: "#0891b2",
  N3: "#1a3f8a",
  N2: "#b07d2a",
  N1: "#c0392b",
};
const DEFAULT_LEVEL_COLOR = "#6b7280";

const PAYMENT_STATUS_LABELS: Record<PaymentStatus, { label: string; cls: string }> = {
  awaiting_payment: { label: "Awaiting", cls: "bg-gray-50 text-gray-600 border border-gray-300" },
  pending:  { label: "Pending",  cls: "bg-amber-50 text-amber-800 border border-amber-300" },
  verified: { label: "Verified", cls: "bg-emerald-50 text-emerald-800 border border-emerald-300" },
  rejected: { label: "Rejected", cls: "bg-red-50 text-red-700 border border-red-300" },
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function fmtDate(isoStr: string | null | undefined): string {
  if (!isoStr) return "—";
  return new Date(isoStr).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function fmtDateMMT(isoStr: string | null | undefined): string {
  if (!isoStr) return "—";
  return new Date(isoStr).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Yangon",
  });
}

function fmtTimeMMT(isoStr: string | null | undefined): string {
  if (!isoStr) return "—";
  return new Date(isoStr).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    timeZone: "Asia/Yangon",
  });
}

function buildQS(filters: Filters, page: number): string {
  const p = new URLSearchParams({ page: String(page), page_size: "20" });
  if (filters.intakeId) p.set("intake_id", filters.intakeId);
  if (filters.level)    p.set("class_level", filters.level);
  if (filters.status)   p.set("status", filters.status);
  if (filters.search)   p.set("search", filters.search.trim());
  if (filters.telegram) p.set("telegram", filters.telegram);
  if (filters.channel)  p.set("channel", filters.channel);
  if (filters.collected) p.set("collected", filters.collected);
  return p.toString();
}

function pageRange(cur: number, total: number): (number | "…")[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages: (number | "…")[] = [1];
  if (cur > 3) pages.push("…");
  const s = Math.max(2, cur - 1);
  const e = Math.min(total - 1, cur + 1);
  for (let i = s; i <= e; i++) pages.push(i);
  if (cur < total - 2) pages.push("…");
  pages.push(total);
  return pages;
}

// ── Skeleton ──────────────────────────────────────────────────────────────────

function Pulse({ className }: { className: string }) {
  return <div className={`animate-pulse rounded bg-gray-200 ${className}`} />;
}

function RowSkeleton({ cols }: { cols: number }) {
  return (
    <tr>
      {Array.from({ length: cols }).map((_, i) => (
        <td key={i} className="px-4 py-3.5">
          <Pulse className="h-4 w-24" />
        </td>
      ))}
    </tr>
  );
}

// ── Student Detail Modal ──────────────────────────────────────────────────────

function StudentDetailModal({
  row,
  onClose,
  onCollectedChange,
}: {
  row: StudentRow;
  onClose: () => void;
  onCollectedChange?: (state: CollectedState) => void;
}) {
  const tl = useTenantLabels();
  const toast = useToast();
  const role = useRole();
  const [detail, setDetail] = useState<StudentDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [fullscreenImg, setFullscreenImg] = useState<string | null>(null);

  // Telegram re-link (language_school only)
  const isLanguageSchool = tl.orgType === "language_school";
  const [tgLinked, setTgLinked] = useState(false);
  const [tgPending, setTgPending] = useState(false);
  const [tgPhone, setTgPhone] = useState<string | null>(null);
  const [tgUnlinking, setTgUnlinking] = useState(false);
  const [tgRelinkUrl, setTgRelinkUrl] = useState<string | null>(null);
  const [tgChannelName, setTgChannelName] = useState<string | null>(null);
  const [resendingEmail, setResendingEmail] = useState(false);
  const [syncingPaypay, setSyncingPaypay] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch(`/api/admin/students/${row.enrollment_id}`);
        if (!res.ok) throw new Error(`${res.status}`);
        const data = await res.json();
        if (!cancelled) setDetail(data as StudentDetail);

        // Fetch telegram status for language schools
        if (isLanguageSchool) {
          const tgRes = await fetch(`/api/admin/enrollments/${row.enrollment_id}/telegram`);
          if (tgRes.ok) {
            const tgData = await tgRes.json();
            if (!cancelled) {
              setTgLinked(tgData.linked);
              setTgPending(tgData.pending);
              setTgPhone(tgData.phone ?? null);
              setTgChannelName(tgData.channelName ?? null);
            }
          }
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => { cancelled = true; };
  }, [row.enrollment_id, isLanguageSchool]);

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        if (fullscreenImg) { setFullscreenImg(null); return; }
        onClose();
      }
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose, fullscreenImg]);

  const level = row.class_level;
  const isCartRow = row.items != null && row.items.length > 0;
  const firstLevel = isCartRow ? (row.items![0]?.class_level ?? null) : level;
  const headerColor = firstLevel ? (LEVEL_COLORS[firstLevel] ?? DEFAULT_LEVEL_COLOR) : DEFAULT_LEVEL_COLOR;

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
        <div
          className="absolute inset-0 bg-black/60 backdrop-blur-sm"
          onClick={onClose}
          aria-hidden="true"
        />
        <div className="relative w-full max-w-2xl bg-white rounded-2xl shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">

          {/* Modal header */}
          <div
            className="px-6 py-4 flex items-center gap-3 border-b border-gray-100"
            style={{ borderTop: `4px solid ${headerColor}` }}
          >
            <div
              className="w-10 h-10 rounded-xl flex items-center justify-center text-white font-bold text-sm shrink-0"
              style={{ backgroundColor: headerColor }}
            >
              {isCartRow ? "🎫" : (level || "?")}
            </div>
            <div className="min-w-0">
              <p className="font-bold text-gray-900 truncate">{row.student_name_en}</p>
              {row.student_name_mm && (
                <p className="text-xs font-myanmar text-gray-400 truncate">{row.student_name_mm}</p>
              )}
            </div>
            <div className="ml-auto flex items-center gap-2 shrink-0">
              {detail?.collected_at && <CollectedBadge />}
              <StatusBadge status={row.status} />
              <button
                onClick={onClose}
                className="p-1.5 rounded-lg text-gray-400 hover:bg-gray-100 hover:text-gray-600 transition-colors"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          </div>

          {/* Modal body */}
          <div className="overflow-y-auto flex-1 p-6">
            {loading ? (
              <div className="flex items-center justify-center py-12">
                <LoadingSpinner size="lg" />
              </div>
            ) : error ? (
              <div className="text-center py-8 text-sm text-red-500">{error}</div>
            ) : detail ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">

                {/* ── Left: Student info ─────────────────────── */}
                <div className="space-y-4">
                  <h3 className="text-xs font-bold text-gray-400 uppercase tracking-wider">
                    {tl.student} Information
                  </h3>

                  {/* Dynamic form fields */}
                  {detail.form_fields.length > 0 && Object.keys(detail.form_data).length > 0 ? (
                    detail.form_fields.map((f) => {
                      const val = detail.form_data[f.field_key];
                      if (!val) return null;
                      return (
                        <DetailRow
                          key={f.field_key}
                          label={f.field_label}
                          value={
                            f.field_label.toLowerCase().includes("myanmar") ? (
                              <span className="font-myanmar">{val}</span>
                            ) : f.field_type === "phone" ? (
                              <code className="text-sm">{val}</code>
                            ) : f.field_type === "checkbox" ? (
                              val === "true" ? "Yes" : "No"
                            ) : (
                              val
                            )
                          }
                        />
                      );
                    })
                  ) : (
                    <>
                      {/* Fallback to legacy columns — hide empty optional fields */}
                      <DetailRow label="Name (English)" value={detail.student_name_en} />
                      {detail.student_name_mm && (
                        <DetailRow
                          label="Name (Myanmar)"
                          value={<span className="font-myanmar">{detail.student_name_mm}</span>}
                        />
                      )}
                      {detail.nrc_number && (
                        <DetailRow label="NRC Number" value={detail.nrc_number} />
                      )}
                      <DetailRow label="Phone" value={<code className="text-sm">{detail.phone}</code>} />
                      {detail.email && <DetailRow label="Email" value={detail.email} />}
                    </>
                  )}
                  {/* Runners: answers asked once per ticket */}
                  {detail.runners && detail.runners.length > 0 && (
                    <DetailRow
                      label={detail.runners.length === 1 ? "Runner" : `Runners (${detail.runners.length})`}
                      value={
                        <ol className="space-y-1">
                          {detail.runners.map((r, i) => (
                            <li key={`${r.class_id}:${r.seat_no}`} className="text-sm">
                              <span className="text-gray-400">{i + 1}. {r.tier}</span>{" "}
                              <span className="text-gray-800">{r.label}</span>
                            </li>
                          ))}
                        </ol>
                      }
                    />
                  )}
                  {!detail.buyer_id && (
                    <EditOrderEmail
                      enrollmentId={row.enrollment_id}
                      currentEmail={
                        detail.email || resolveEmailFromFormData(detail.form_data) || ""
                      }
                      canResend={detail.payment != null || row.status === "confirmed"}
                      onSaved={(email, formData) =>
                        setDetail((prev) => (prev ? { ...prev, email, form_data: formData } : prev))
                      }
                    />
                  )}
                  <DetailRow
                    label="Ref"
                    value={
                      <code className="text-sm font-mono text-[#1a3f8a] font-semibold">
                        {detail.enrollment_ref}
                      </code>
                    }
                  />
                  <DetailRow label="Date" value={fmtDate(detail.enrolled_at)} />
                </div>

                {/* ── Right: Class + Payment ────────────────── */}
                <div className="space-y-4">
                  <h3 className="text-xs font-bold text-gray-400 uppercase tracking-wider">
                    {tl.class} &amp; Payment
                  </h3>

                  {/* Class/level display — cart vs single */}
                  {detail.items && detail.items.length > 0 ? (
                    <DetailRow
                      label={tl.class}
                      value={
                        <div className="space-y-1">
                          {detail.items.map((item, i) => (
                            <div key={i} className="flex items-center gap-2 text-sm">
                              <span
                                className="inline-block w-2 h-2 rounded-full shrink-0"
                                style={{ backgroundColor: LEVEL_COLORS[item.class_level] ?? DEFAULT_LEVEL_COLOR }}
                              />
                              <span className="text-gray-800">{item.class_level}</span>
                              <span className="text-gray-400">×{item.quantity}</span>
                              <span className="ml-auto text-gray-600">{formatCurrencySimple(item.subtotal, tl.currency)}</span>
                            </div>
                          ))}
                        </div>
                      }
                    />
                  ) : (
                    <DetailRow
                      label={tl.class}
                      value={
                        detail.class_level ? (
                          <span
                            className="inline-flex items-center justify-center px-2 h-7 rounded-lg text-xs font-bold text-white"
                            style={{ backgroundColor: LEVEL_COLORS[detail.class_level ?? ""] ?? DEFAULT_LEVEL_COLOR }}
                          >
                            {detail.class_level}
                          </span>
                        ) : "—"
                      }
                    />
                  )}
                  <DetailRow label={tl.intake} value={detail.intake_name ?? "—"} />
                  <DetailRow
                    label={tl.fee}
                    value={
                      detail.fee_amount != null
                        ? <span className="font-semibold text-[#1a3f8a]">{formatCurrencySimple(detail.fee_amount, tl.currency)}</span>
                        : "—"
                    }
                  />
                  {detail.discount_amount > 0 && (
                    <DetailRow
                      label="Promo code"
                      value={`${detail.promo_code ?? "—"} (-${formatCurrencySimple(detail.discount_amount, tl.currency)})`}
                    />
                  )}

                  {/* Physical ticket hand-over (events only) */}
                  {!isLanguageSchool && (
                    <PhysicalTicketCollected
                      enrollmentId={row.enrollment_id}
                      orderStatus={detail.status}
                      collectedAt={detail.collected_at ?? null}
                      collectedByName={detail.collected_by_name ?? null}
                      canUndo={role === "owner"}
                      onChange={(state) => {
                        setDetail((prev) => (prev ? { ...prev, ...state } : prev));
                        onCollectedChange?.(state);
                      }}
                    />
                  )}

                  {/* Payment block */}
                  {detail.payment ? (
                    <div className="rounded-xl border border-gray-100 bg-gray-50 p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-gray-400 uppercase tracking-wider">Payment</span>
                        <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${PAYMENT_STATUS_LABELS[detail.payment.status].cls}`}>
                          {PAYMENT_STATUS_LABELS[detail.payment.status].label}
                        </span>
                      </div>
                      <div className="space-y-1.5 text-sm">
                        <p className="text-gray-500">
                          Amount: <span className="font-medium text-gray-800">{formatCurrencySimple(detail.payment.amount, tl.currency)}</span>
                        </p>
                        {detail.payment.payer_institution && (
                          <p className="text-gray-500">
                            Paid via: <span className="font-medium text-gray-800">{detail.payment.payer_institution}</span>
                          </p>
                        )}
                        {detail.payment.bank_reference && (
                          <p className="text-gray-500">
                            Ref: <code className="text-xs">{detail.payment.bank_reference}</code>
                          </p>
                        )}
                        <p className="text-gray-500">
                          Submitted: <span className="text-gray-800">{fmtDate(detail.payment.submitted_at)}</span>
                        </p>
                        {detail.payment.verified_at && (
                          <p className="text-gray-500">
                            Verified: <span className="text-gray-800">{fmtDate(detail.payment.verified_at)}</span>
                          </p>
                        )}
                      </div>

                      {/* Proof image thumbnail */}
                      {detail.payment.proof_signed_url ? (
                        <div>
                          <p className="text-xs text-gray-400 mb-2">Payment Proof</p>
                          <button
                            onClick={() => setFullscreenImg(detail.payment!.proof_signed_url)}
                            className="block relative group"
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={detail.payment.proof_signed_url}
                              alt="Payment proof"
                              className="w-full max-h-36 object-cover rounded-lg border border-gray-200 group-hover:opacity-90 transition-opacity"
                            />
                            <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                              <div className="bg-black/60 rounded-full p-2">
                                <svg className="w-5 h-5 text-white" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                                  <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15" />
                                </svg>
                              </div>
                            </div>
                          </button>
                          <p className="text-xs text-gray-400 mt-1 text-center">Click to view fullscreen</p>
                        </div>
                      ) : (
                        <p className="text-xs text-gray-400 italic">No proof image uploaded</p>
                      )}

                      {/* Sync PayPay status button — shown when payment is awaiting PayPay confirmation */}
                      {detail.payment?.payment_method === "paypay" && detail.payment?.status === "awaiting_payment" && detail.payment?.payment_ref && (
                        <button
                          onClick={async () => {
                            setSyncingPaypay(true);
                            try {
                              const res = await fetch(
                                `/api/public/payments/paypay/status?ref=${encodeURIComponent(detail.payment!.payment_ref!)}`,
                              );
                              const data = await res.json();
                              if (data.paypay_status === "COMPLETED") {
                                toast.success("PayPay payment confirmed! Refreshing…");
                                // Reload detail
                                const r = await fetch(`/api/admin/students/${row.enrollment_id}`);
                                if (r.ok) setDetail(await r.json());
                              } else {
                                toast.error(`PayPay status: ${data.paypay_status ?? "CREATED"} — payment not yet completed.`);
                              }
                            } catch {
                              toast.error("Failed to check PayPay status.");
                            } finally {
                              setSyncingPaypay(false);
                            }
                          }}
                          disabled={syncingPaypay}
                          className="w-full flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 disabled:opacity-50 transition-colors"
                        >
                          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0l3.181 3.183a8.25 8.25 0 0013.803-3.7M4.031 9.865a8.25 8.25 0 0113.803-3.7l3.181 3.182m0-4.991v4.99" />
                          </svg>
                          {syncingPaypay ? "Checking…" : "Sync PayPay Status"}
                        </button>
                      )}

                    </div>
                  ) : (
                    <div className="rounded-xl border border-dashed border-gray-200 p-4 text-center text-sm text-gray-400">
                      No payment submitted yet
                    </div>
                  )}

                  {/* Resend email — outside the payment card so confirmed orders with no
                      payment (complimentary tickets) get it too. */}
                  {detail.email && (detail.payment != null || row.status === "confirmed") && (
                    <button
                      onClick={async () => {
                        setResendingEmail(true);
                        try {
                          const res = await fetch(
                            `/api/admin/enrollments/${row.enrollment_id}/resend-email`,
                            { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) },
                          );
                          const data = await res.json();
                          if (!res.ok) throw new Error(data.error || `${res.status}`);
                          toast.success(`Email resent to ${detail.email}`);
                        } catch (err) {
                          toast.error(err instanceof Error ? err.message : "Failed to resend email.");
                        } finally {
                          setResendingEmail(false);
                        }
                      }}
                      disabled={resendingEmail}
                      className="w-full flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-[#1a3f8a] bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 disabled:opacity-50 transition-colors"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M21.75 6.75v10.5a2.25 2.25 0 01-2.25 2.25h-15a2.25 2.25 0 01-2.25-2.25V6.75m19.5 0A2.25 2.25 0 0019.5 4.5h-15a2.25 2.25 0 00-2.25 2.25m19.5 0v.243a2.25 2.25 0 01-1.07 1.916l-7.5 4.615a2.25 2.25 0 01-2.36 0L3.32 8.91a2.25 2.25 0 01-1.07-1.916V6.75" />
                      </svg>
                      {resendingEmail ? "Sending…" : "Resend Email"}
                    </button>
                  )}

                  {/* Telegram status (language_school only) */}
                  {isLanguageSchool && (
                    <div className="rounded-xl border border-gray-100 bg-gray-50 p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-gray-400 uppercase tracking-wider">
                          Telegram
                        </span>
                        <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${
                          tgLinked
                            ? "bg-sky-50 text-sky-700 border border-sky-200"
                            : tgPending
                              ? "bg-amber-50 text-amber-700 border border-amber-200"
                              : "bg-gray-100 text-gray-500 border border-gray-200"
                        }`}>
                          {tgLinked ? "Linked" : tgPending ? "Pending" : "Not Linked"}
                        </span>
                      </div>
                      {tgLinked && tgPhone && (
                        <p className="text-sm text-gray-600">
                          Phone: <code className="text-xs bg-gray-100 px-1.5 py-0.5 rounded">{tgPhone}</code>
                        </p>
                      )}
                      {tgChannelName && (
                        <p className="text-sm text-gray-600">
                          Channel: <span className="font-medium text-sky-700">{tgChannelName}</span>
                          {tgLinked && <span className="ml-1.5 text-xs text-green-600">(joined)</span>}
                        </p>
                      )}
                      {!tgChannelName && (
                        <p className="text-xs text-gray-400">No channel linked to this class.</p>
                      )}
                      {tgLinked && role === "owner" && (
                        <button
                          onClick={async () => {
                            setTgUnlinking(true);
                            try {
                              const res = await fetch(
                                `/api/admin/enrollments/${row.enrollment_id}/telegram`,
                                { method: "DELETE" },
                              );
                              if (!res.ok) throw new Error(`${res.status}`);
                              setTgLinked(false);
                              setTgPending(false);
                              const relinkUrl = `${window.location.origin}/enroll/payment/${row.enrollment_ref}`;
                              setTgRelinkUrl(relinkUrl);
                              toast.success("Telegram unlinked and removed from channels.");
                            } catch {
                              toast.error("Failed to unlink Telegram.");
                            } finally {
                              setTgUnlinking(false);
                            }
                          }}
                          disabled={tgUnlinking}
                          className="w-full text-center px-3 py-2 text-xs font-medium text-red-600 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 disabled:opacity-50 transition-colors"
                        >
                          {tgUnlinking ? "Unlinking…" : "Unlink Telegram (for re-link)"}
                        </button>
                      )}
                      {/* Re-link URL shown after unlink */}
                      {tgRelinkUrl && (
                        <div className="rounded-lg border border-sky-200 bg-sky-50 p-3 space-y-2">
                          <p className="text-xs font-medium text-sky-900">
                            Send this link to the student to re-connect Telegram:
                          </p>
                          <div className="flex items-center gap-2">
                            <code className="flex-1 text-xs bg-white border border-sky-200 rounded px-2 py-1.5 break-all select-all text-sky-800">
                              {tgRelinkUrl}
                            </code>
                            <button
                              onClick={() => {
                                navigator.clipboard.writeText(tgRelinkUrl);
                                toast.success("Link copied!");
                              }}
                              className="shrink-0 px-2.5 py-1.5 text-xs font-medium bg-[#0088cc] text-white rounded-lg hover:bg-[#006daa] transition-colors"
                            >
                              Copy
                            </button>
                          </div>
                        </div>
                      )}
                      {!tgLinked && !tgPending && !tgRelinkUrl && (
                        <p className="text-xs text-gray-400">
                          Student hasn&apos;t connected Telegram yet. They can do so from the payment page.
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ) : null}
            {detail && <OrderAccount enrollmentId={row.enrollment_id} />}
          </div>
        </div>
      </div>

      {/* Fullscreen image overlay */}
      {fullscreenImg && (
        <div
          className="fixed inset-0 z-[60] bg-black/90 flex items-center justify-center p-4 cursor-zoom-out"
          onClick={() => setFullscreenImg(null)}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={fullscreenImg}
            alt="Payment proof fullscreen"
            className="max-w-full max-h-full object-contain rounded-lg shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          />
          <button
            className="absolute top-4 right-4 p-2 bg-white/20 hover:bg-white/30 rounded-full text-white transition-colors"
            onClick={() => setFullscreenImg(null)}
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}
    </>
  );
}

interface OrderAccountView {
  buyer: { email: string } | null;
  tickets: {
    id: string;
    tier: string;
    seatNo: number;
    status: string;
    bound: boolean;
    lastBoundAt: string | null;
    /** Masked friend holding the seat; null while it is with the buyer. */
    holder: string | null;
    linkOpen: boolean;
    history: {
      at: string;
      event: string;
      by: string | null;
      from: string | null;
      to: string | null;
    }[];
  }[];
  moves: {
    createdAt: string;
    from: string | null;
    to: string | null;
    reason: string;
    movedBy: string;
  }[];
}

function fmtDateTime(isoStr: string | null | undefined): string {
  if (!isoStr) return "—";
  return new Date(isoStr).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Yangon",
  });
}

// NEEDS NATIVE REVIEW: every Myanmar line in this component is a draft.
const ACCOUNT_MM = {
  title: "အကောင့်",
  buyer: "ဝယ်သူ အကောင့်",
  tickets: "လက်မှတ်များ",
  linked: "ဖုန်း ချိတ်ထားသည်",
  notLinked: "ဖုန်း မချိတ်ရသေး",
  moves: "အော်ဒါ ရွှေ့ပြောင်းမှု မှတ်တမ်း",
};

/**
 * Read-only account view of an order (design 9): the buyer's masked email, each
 * ticket's phone status and the move history. No "Reset phone" (design 2).
 * Shown only when the order has a buyer or a move; a failed load shows nothing.
 */
function OrderAccount({ enrollmentId }: { enrollmentId: string }) {
  const role = useRole();
  const [view, setView] = useState<OrderAccountView | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/admin/enrollments/${enrollmentId}/account`);
        if (!res.ok) throw new Error("account load failed");
        const data = (await res.json()) as OrderAccountView;
        if (!cancelled) setView(data);
      } catch {
        // Quietly leave the section out; the rest of the order still shows.
        // Clearing matters on a reload after a move: never keep showing the
        // old buyer and a Move button for an order that has already moved.
        if (!cancelled) setView(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enrollmentId, reloadKey]);

  if (!view || (!view.buyer && view.moves.length === 0)) return null;

  return (
    <div className="mt-6 pt-6 border-t border-gray-100 space-y-4">
      <div>
        <h3 className="text-xs font-bold text-gray-400 uppercase tracking-wider">Account</h3>
        <p className="text-xs font-myanmar text-gray-400">{ACCOUNT_MM.title}</p>
      </div>

      {view.buyer && (
        <div>
          <p className="text-xs text-gray-400 mb-0.5">
            Buyer account <span className="font-myanmar">· {ACCOUNT_MM.buyer}</span>
          </p>
          <code className="text-sm text-gray-800">{view.buyer.email}</code>
        </div>
      )}

      {/* Owner only: the server refuses everyone else (requireOwner). */}
      {view.buyer && role === "owner" && (
        <MoveOrderToAccount
          enrollmentId={enrollmentId}
          onMoved={() => setReloadKey((k) => k + 1)}
        />
      )}

      {view.tickets.length > 0 && (
        <div>
          <p className="text-xs text-gray-400 mb-1.5">
            Tickets <span className="font-myanmar">· {ACCOUNT_MM.tickets}</span>
          </p>
          <div className="overflow-x-auto rounded-lg border border-gray-100">
            <table className="w-full text-xs">
              <thead className="bg-gray-50 text-gray-500">
                <tr>
                  <th className="px-3 py-2 text-left font-medium">Tier</th>
                  <th className="px-3 py-2 text-left font-medium">Seat</th>
                  <th className="px-3 py-2 text-left font-medium">Status</th>
                  <th className="px-3 py-2 text-left font-medium">Phone</th>
                  <th className="px-3 py-2 text-left font-medium">Last linked</th>
                  <th className="px-3 py-2 text-left font-medium">Holder</th>
                  <th className="px-3 py-2 text-left font-medium">Link</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {view.tickets.map((t) => (
                  <Fragment key={t.id}>
                  <tr>
                    <td className="px-3 py-2 text-gray-800">{t.tier}</td>
                    <td className="px-3 py-2 text-gray-600">{t.seatNo}</td>
                    <td className="px-3 py-2 text-gray-600">{t.status}</td>
                    <td className="px-3 py-2">
                      <span
                        className={`inline-flex items-center rounded-full px-2 py-0.5 font-medium ${
                          t.bound
                            ? "bg-green-50 text-green-700 border border-green-200"
                            : "bg-gray-100 text-gray-500 border border-gray-200"
                        }`}
                        title={t.bound ? ACCOUNT_MM.linked : ACCOUNT_MM.notLinked}
                      >
                        {t.bound ? "Linked" : "Not linked"}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-gray-600 whitespace-nowrap">{fmtDateTime(t.lastBoundAt)}</td>
                    <td className="px-3 py-2 text-gray-600">
                      {t.holder ? <code>{t.holder}</code> : "Buyer"}
                    </td>
                    <td className="px-3 py-2 text-gray-600">{t.linkOpen ? "Open" : "—"}</td>
                  </tr>
                  {t.history.length > 0 && (
                    <tr>
                      <td colSpan={7} className="px-3 pb-2">
                        <details>
                          <summary className="cursor-pointer text-gray-500">
                            History ({t.history.length})
                          </summary>
                          <ul className="mt-1 space-y-1">
                            {t.history.map((h, i) => (
                              <li key={`${h.at}:${i}`} className="text-gray-600">
                                {fmtDateTime(h.at)} · {holderHistoryLine(h)}
                              </li>
                            ))}
                          </ul>
                        </details>
                      </td>
                    </tr>
                  )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {view.moves.length > 0 && (
        <div>
          <p className="text-xs text-gray-400 mb-1.5">
            Move history <span className="font-myanmar">· {ACCOUNT_MM.moves}</span>
          </p>
          <ul className="space-y-2">
            {view.moves.map((m, i) => (
              <li key={`${m.createdAt}:${i}`} className="rounded-lg border border-gray-100 bg-gray-50 p-3 text-xs space-y-1">
                <p className="text-gray-500">{fmtDateTime(m.createdAt)} · by {m.movedBy}</p>
                <p className="text-gray-800">
                  <code>{m.from ?? "—"}</code> → <code>{m.to ?? "—"}</code>
                </p>
                <p className="text-gray-600 break-words">{m.reason}</p>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

const MOVE_REASON_MAX = 500;

/**
 * "Move order to another account" (design 4.7): for a buyer who lost the old
 * account and signed up again. The organiser checks the request first; the
 * server refuses with one message for every reason, which is shown as is.
 */
function MoveOrderToAccount({
  enrollmentId,
  onMoved,
}: {
  enrollmentId: string;
  onMoved: () => void;
}) {
  const toast = useToast();
  const [step, setStep] = useState<"closed" | "form" | "confirm">("closed");
  const [email, setEmail] = useState("");
  const [reason, setReason] = useState("");
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trimmedEmail = email.trim();
  const trimmedReason = reason.trim();
  const ready =
    trimmedEmail.length > 0 && trimmedReason.length > 0 && trimmedReason.length <= MOVE_REASON_MAX;

  function close() {
    setStep("closed");
    setEmail("");
    setReason("");
    setError(null);
  }

  async function move() {
    setMoving(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/enrollments/${enrollmentId}/move-buyer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: trimmedEmail, reason: trimmedReason }),
      });
      const data = (await res.json().catch(() => ({}))) as { message?: string };
      if (res.status === 409) {
        setError(data.message || "This order can't be moved to that account.");
        setStep("form");
        return;
      }
      if (!res.ok) {
        setError(
          res.status === 400 && data.message ? data.message : "Could not move the order. Try again.",
        );
        setStep("form");
        return;
      }
      toast.success("Order moved. Both addresses were emailed.");
      close();
      onMoved();
    } catch {
      setError("Could not move the order. Try again.");
      setStep("form");
    } finally {
      setMoving(false);
    }
  }

  if (step === "closed") {
    return (
      <button
        type="button"
        onClick={() => setStep("form")}
        className="w-full text-center px-3 py-2 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-lg hover:bg-amber-100 transition-colors"
      >
        Move order to another account
      </button>
    );
  }

  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-3">
      <p className="text-xs font-semibold text-amber-900">Move order to another account</p>
      <p className="text-xs text-amber-900">
        Check the order reference, the payment proof or payer details, and the contact phone on
        the order before moving.
      </p>

      <label className="block text-xs text-gray-700">
        New account email
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          disabled={step === "confirm" || moving}
          autoComplete="off"
          className="mt-1 w-full rounded-lg border border-gray-300 px-2.5 py-1.5 text-sm disabled:bg-gray-100"
        />
      </label>

      <label className="block text-xs text-gray-700">
        Reason (required)
        <textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={MOVE_REASON_MAX}
          rows={3}
          required
          disabled={step === "confirm" || moving}
          className="mt-1 w-full rounded-lg border border-gray-300 px-2.5 py-1.5 text-sm disabled:bg-gray-100"
        />
        <span className="block text-right text-[11px] text-gray-400">
          {reason.length}/{MOVE_REASON_MAX}
        </span>
      </label>

      {error && <p className="text-xs text-red-600">{error}</p>}

      {step === "form" ? (
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => {
              setError(null);
              setStep("confirm");
            }}
            disabled={!ready}
            className="flex-1 px-3 py-2 text-xs font-medium text-white bg-amber-600 rounded-lg hover:bg-amber-700 disabled:opacity-50 transition-colors"
          >
            Continue
          </button>
          <button
            type="button"
            onClick={close}
            className="px-3 py-2 text-xs font-medium text-gray-600 bg-white border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors"
          >
            Cancel
          </button>
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-xs text-red-700">
            The order moves to <strong>{trimmedEmail}</strong>. Phones linked to its tickets are
            unlinked, and both addresses are emailed.
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={move}
              disabled={moving}
              className="flex-1 px-3 py-2 text-xs font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 disabled:opacity-50 transition-colors"
            >
              {moving ? "Moving…" : "Move"}
            </button>
            <button
              type="button"
              onClick={() => setStep("form")}
              disabled={moving}
              className="px-3 py-2 text-xs font-medium text-gray-600 bg-white border border-gray-200 rounded-lg hover:bg-gray-50 disabled:opacity-50 transition-colors"
            >
              Back
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Corrects a mistyped address. Saving sends nothing: the admin resends afterwards. */
function EditOrderEmail({
  enrollmentId,
  currentEmail,
  canResend,
  onSaved,
}: {
  enrollmentId: string;
  currentEmail: string;
  canResend: boolean;
  onSaved: (email: string, formData: Record<string, string>) => void;
}) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(currentEmail);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/enrollments/${enrollmentId}/email`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: value }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || data.error || `${res.status}`);
      onSaved(data.email, data.form_data);
      setValue(data.email);
      setEditing(false);
      setSaved(true);
      toast.success(`Email changed to ${data.email}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to change the email.");
    } finally {
      setSaving(false);
    }
  }

  if (!editing) {
    return (
      <div>
        <button
          type="button"
          onClick={() => {
            setValue(currentEmail);
            setError(null);
            setSaved(false);
            setEditing(true);
          }}
          className="text-xs font-medium text-[#1a3f8a] underline"
        >
          {currentEmail ? "Edit Email" : "Add Email"}
        </button>
        {saved && (
          <p className="mt-1 text-xs text-gray-500">
            Saved. No email was sent.
            {canResend ? " Use Resend Email to send it to the new address." : ""}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-gray-200 p-3">
      <label className="mb-1 block text-xs font-medium text-gray-600" htmlFor="edit-order-email">
        Buyer&apos;s email
      </label>
      <input
        id="edit-order-email"
        type="email"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 outline-none focus:border-[#1a3f8a]"
      />
      <EmailTypoHint value={value} onUse={setValue} />
      <p className="mt-1.5 text-xs text-gray-500">
        Confirm the new address with the buyer first. Their e-ticket goes to this address.
      </p>
      {error && <p className="mt-1.5 text-xs text-red-600">{error}</p>}
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          onClick={save}
          disabled={saving || !value.trim()}
          className="rounded-lg bg-[#1a3f8a] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
        >
          {saving ? "Saving…" : "Save"}
        </button>
        <button
          type="button"
          onClick={() => setEditing(false)}
          disabled={saving}
          className="rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-600 disabled:opacity-50"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

function DetailRow({
  label,
  value,
}: {
  label: string;
  value: React.ReactNode;
}) {
  return (
    <div>
      <p className="text-xs text-gray-400 mb-0.5">{label}</p>
      <div className="text-sm text-gray-800">{value}</div>
    </div>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────

export default function StudentsPage() {
  const toast = useToast();
  const role = useRole();
  const tl = useTenantLabels();
  const isOwnerOrAbove = role === "owner" || role === "superadmin";
  const isLanguageSchool = tl.orgType === "language_school";

  // Filters
  const [filters, setFilters] = useState<Filters>({
    intakeId: "",
    level: "",
    status: "",
    search: "",
    telegram: "",
    channel: "",
    collected: "",
  });
  const [searchInput, setSearchInput] = useState(""); // debounced separately
  const [page, setPage] = useState(1);

  // Data
  const [students, setStudents] = useState<StudentRow[]>([]);
  const [pagination, setPagination] = useState<Pagination | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Intakes for filter dropdown
  const [intakes, setIntakes] = useState<Intake[]>([]);

  // Dynamic form field columns (table + detail modal)
  const [formFields, setFormFields] = useState<FormFieldDef[]>([]);

  // Available class levels (derived from loaded students)
  const [classLevels, setClassLevels] = useState<string[]>([]);

  // Channels for filter (language_school only)
  const [channels, setChannels] = useState<ChannelOption[]>([]);

  // Modal
  const [selectedStudent, setSelectedStudent] = useState<StudentRow | null>(null);

  // Export
  const [exporting, setExporting] = useState(false);
  const exportingRef = useRef(false);

  // Debounce search
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  function handleSearchChange(val: string) {
    setSearchInput(val);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setFilters((f) => ({ ...f, search: val }));
      setPage(1);
    }, 400);
  }

  function setFilter<K extends keyof Filters>(key: K, val: Filters[K]) {
    setFilters((f) => ({ ...f, [key]: val }));
    setPage(1);
  }

  // ── Fetch intakes (once) ───────────────────────────────────────────────────
  useEffect(() => {
    fetch("/api/intakes")
      .then((r) => r.json())
      .then((data: Intake[]) => {
        setIntakes(data);
        // Fetch class levels from all intakes
        Promise.all(
          data.map((i) =>
            fetch(`/api/intakes/${i.id}/classes`)
              .then((r) => r.json())
              .then((classes: { level: string }[]) => classes.map((c) => c.level))
              .catch(() => [] as string[]),
          ),
        ).then((levelArrays) => {
          const unique = Array.from(new Set(levelArrays.flat()));
          setClassLevels(unique);
        });
      })
      .catch(() => {/* non-critical */});

    // Fetch channels for filter (language_school only)
    if (isLanguageSchool) {
      fetch("/api/admin/channels")
        .then((r) => r.json())
        .then((res: { channels: { id: string; telegram_channel_name: string | null }[] }) => {
          setChannels(
            (res.channels ?? []).map((ch) => ({ id: ch.id, name: ch.telegram_channel_name || "Unnamed" })),
          );
        })
        .catch(() => {/* non-critical */});
    }
  }, [isLanguageSchool]);

  // ── Fetch form fields for selected intake (or most recent) ────────────────
  useEffect(() => {
    async function loadFields() {
      // Use filtered intake, or fall back to most recent open/draft intake
      const targetId = filters.intakeId || intakes.find((i) => i.status === "open")?.id || intakes[0]?.id;
      if (!targetId) return;

      try {
        const res = await fetch(`/api/public/form-fields?intake_id=${targetId}`);
        if (!res.ok) return;
        const fields = (await res.json()) as FormFieldDef[];
        // Only include displayable field types (exclude file uploads)
        setFormFields(fields.filter((f) => f.field_type !== "file"));
      } catch {
        // non-critical
      }
    }
    loadFields();
  }, [filters.intakeId, intakes]);

  // ── Fetch students ─────────────────────────────────────────────────────────
  // One loader for the page's lifetime: a new load aborts the one in flight,
  // and only the latest reply is shown (filters changed quickly could
  // otherwise land an older, unfiltered reply last).
  const studentsLoaderRef = useRef<ReturnType<typeof createStudentsLoader<StudentRow, Pagination>> | null>(null);
  if (!studentsLoaderRef.current) {
    studentsLoaderRef.current = createStudentsLoader<StudentRow, Pagination>({
      // Wrapped so fetch is not called with the deps object as `this`.
      fetch: (input, init) => fetch(input, init),
      onStart: () => {
        setLoading(true);
        setError(null);
      },
      onData: (json) => {
        setStudents(json.data ?? []);
        setPagination(json.pagination ?? null);
      },
      onError: (message) => setError(message),
      onSettled: () => setLoading(false),
    });
  }

  const fetchStudents = useCallback(() => {
    void studentsLoaderRef.current?.load(buildQS(filters, page));
  }, [filters, page]);

  useEffect(() => {
    fetchStudents();
  }, [fetchStudents]);

  useEffect(() => () => studentsLoaderRef.current?.cancel(), []);

  // ── Export Excel ───────────────────────────────────────────────────────────
  async function handleExport() {
    if (exportingRef.current) return;
    exportingRef.current = true;
    setExporting(true);
    try {
      // Fetch ALL matching records by paginating through every page
      const allRows: StudentRow[] = [];
      let currentPage = 1;
      let totalPages = 1;
      do {
        const p = new URLSearchParams({ page: String(currentPage), page_size: "100" });
        if (filters.intakeId) p.set("intake_id", filters.intakeId);
        if (filters.level)    p.set("class_level", filters.level);
        if (filters.status)   p.set("status", filters.status);
        if (filters.search && filters.search.trim()) p.set("search", filters.search.trim());
        if (filters.telegram) p.set("telegram", filters.telegram);
        if (filters.channel)  p.set("channel", filters.channel);
        if (filters.collected) p.set("collected", filters.collected);
        const res = await fetch(`/api/admin/students?${p.toString()}`);
        if (!res.ok) throw new Error(`${res.status}`);
        const json = await res.json();
        allRows.push(...((json.data ?? []) as StudentRow[]));
        totalPages = json.pagination?.total_pages ?? 1;
        currentPage++;
      } while (currentPage <= totalPages);
      const rows = allRows;

      const XLSX = await import("@e965/xlsx");

      // Export all form fields (not just the 3 shown in table)
      const exportFields = formFields.filter((f) => f.field_type !== "file");
      const formHeadersExport = exportFields.length > 0
        ? exportFields.map((f) => f.field_label)
        : ["Name", "Phone", "Email"];

      // Only when an order used a code, so other exports keep their columns.
      const hasDiscounts = rows.some((s) => s.discount_amount > 0);
      const discountCells = (s: StudentRow): (string | number | null)[] =>
        hasDiscounts ? [s.promo_code ?? "", s.discount_amount, s.fee_amount] : [];
      const emptyDiscountCells = hasDiscounts ? [null, null, null] : [];

      const headers = [
        "No",
        ...formHeadersExport,
        "Ref",
        tl.class,
        "Qty",
        `${tl.fee} (${tl.currency})`,
        // Ticket prices above are before the discount; these are per order.
        ...(hasDiscounts ? ["Promo code", `Discount (${tl.currency})`, `After discount (${tl.currency})`] : []),
        tl.intake,
        "Status",
        // Physical ticket hand-over (events only): when, and by whom.
        ...(isLanguageSchool ? [] : ["Collected", "Collected by"]),
        "Date",
        "Time",
      ];
      const collectedCells = (s: StudentRow): (string | null)[] =>
        isLanguageSchool
          ? []
          : s.collected_at
            ? [`${fmtDateMMT(s.collected_at)} ${fmtTimeMMT(s.collected_at)}`, s.collected_by_name ?? ""]
            : ["", ""];
      const emptyCollectedCells = isLanguageSchool ? [] : [null, null];

      const wsData: (string | number | null)[][] = [headers];
      let rowNum = 0;
      const emptyFormCells = formHeadersExport.map(() => null);

      for (const s of rows) {
        rowNum++;
        const formValues = exportFields.length > 0
          ? exportFields.map((f) => s.form_data?.[f.field_key] || "")
          : [s.student_name_en, s.form_data?.phone || s.form_data?.phone_number || s.phone || "", s.form_data?.email || s.form_data?.email_address || ""];

        if (s.items && s.items.length > 0) {
          s.items.forEach((ci, itemIdx) => {
            if (itemIdx === 0) {
              wsData.push([
                rowNum,
                ...formValues,
                s.enrollment_ref,
                ci.class_level,
                ci.quantity,
                ci.subtotal,
                ...discountCells(s),
                s.intake_name,
                s.status,
                ...collectedCells(s),
                fmtDateMMT(s.enrolled_at),
                fmtTimeMMT(s.enrolled_at),
              ]);
            } else {
              wsData.push([
                null, ...emptyFormCells, null,
                ci.class_level,
                ci.quantity,
                ci.subtotal,
                ...emptyDiscountCells,
                null, null, ...emptyCollectedCells, null, null,
              ]);
            }
          });
        } else {
          wsData.push([
            rowNum,
            ...formValues,
            s.enrollment_ref,
            s.class_level,
            s.quantity,
            s.ticket_subtotal,
            ...discountCells(s),
            s.intake_name,
            s.status,
            ...collectedCells(s),
            fmtDateMMT(s.enrolled_at),
            fmtTimeMMT(s.enrolled_at),
          ]);
        }
      }

      const ws = XLSX.utils.aoa_to_sheet(wsData);

      // Column widths
      ws["!cols"] = [
        { wch: 5 },  // No
        ...formHeadersExport.map(() => ({ wch: 22 })),
        { wch: 18 }, // Ref
        { wch: 24 }, // Level
        { wch: 5 },  // Qty
        { wch: 14 }, // Fee
        { wch: 16 }, // Intake
        { wch: 20 }, // Status
        ...(isLanguageSchool ? [] : [{ wch: 18 }, { wch: 20 }]), // Collected, Collected by
        { wch: 14 }, // Date
        { wch: 10 }, // Time
      ];

      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, `${tl.student}s`);

      // ── Runners and sizes: only for ONE chosen event that asks per-ticket
      // questions. Its questions are loaded here for that event, never taken
      // from `formFields` (which may belong to another event, or be the
      // fallback for "All"): mixing events would total sizes under the wrong
      // questions.
      let runnerFields: FormFieldDef[] = [];
      if (filters.intakeId) {
        const fieldsRes = await fetch(`/api/public/form-fields?intake_id=${filters.intakeId}`);
        if (!fieldsRes.ok) throw new Error(`${fieldsRes.status}`);
        runnerFields = ((await fieldsRes.json()) as FormFieldDef[]).filter((f) => f.per_attendee);
      } else if (rows.some((s) => s.runners && s.runners.length > 0)) {
        toast.info("Choose one event to also export its Runners and Sizes sheets.");
      }
      if (runnerFields.length > 0) {
        // One row per runner. An order from before the field was switched to
        // per-ticket has no runners: it gets one row from its form_data, so
        // the sheet still lists every buyer.
        const runnerData: (string | number | null)[][] = [
          ["Ref", tl.class, "Runner #", ...runnerFields.map((f) => f.field_label), "Status"],
        ];
        for (const s of rows) {
          // A field no runner answered keeps its order-level answer on the
          // first row (see runnerExportCells), as the Sizes sheet counts it.
          const runners = s.runners ?? [];
          runnerExportCells(runners, s.form_data, runnerFields).forEach((cells, i) => {
            runnerData.push([
              s.enrollment_ref,
              runners[i]?.tier ?? s.class_level,
              i + 1,
              ...cells,
              s.status,
            ]);
          });
        }
        const runnersWs = XLSX.utils.aoa_to_sheet(runnerData);
        runnersWs["!cols"] = [
          { wch: 18 }, { wch: 24 }, { wch: 9 },
          ...runnerFields.map(() => ({ wch: 22 })),
          { wch: 20 },
        ];
        XLSX.utils.book_append_sheet(wb, runnersWs, "Runners");

        // Totals per option, confirmed orders only: what to order from the printer.
        const choiceFields = runnerFields.filter((f) => f.field_type === "select" || f.field_type === "radio");
        if (choiceFields.length > 0) {
          const confirmed = rows.filter((s) => s.status === "confirmed");
          const sizeData: (string | number | null)[][] = [["Question", "Answer", "Count"]];
          for (const f of choiceFields) {
            const totals = orderTotals(
              confirmed.map((s) => ({ attendees: s.runners ?? [], form_data: s.form_data })),
              { field_key: f.field_key, field_label: f.field_label, field_type: f.field_type, is_required: !!f.is_required, options: f.options ?? null },
            );
            for (const t of totals) sizeData.push([f.field_label, t.value, t.count]);
            sizeData.push([f.field_label, "Total", totals.reduce((sum, t) => sum + t.count, 0)]);
          }
          const sizesWs = XLSX.utils.aoa_to_sheet(sizeData);
          sizesWs["!cols"] = [{ wch: 22 }, { wch: 16 }, { wch: 8 }];
          XLSX.utils.book_append_sheet(wb, sizesWs, "Sizes");
        }
      }
      const date = new Date().toISOString().slice(0, 10);
      XLSX.writeFile(wb, `${tl.student}s-${date}.xlsx`);
      toast.success(`Exported ${rows.length} student${rows.length !== 1 ? "s" : ""} to Excel.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Export failed.");
    } finally {
      exportingRef.current = false;
      setExporting(false);
    }
  }

  // ── Render ─────────────────────────────────────────────────────────────────
  const total = pagination?.total ?? 0;
  const totalPages = pagination?.total_pages ?? 1;
  const offset = (page - 1) * 20;

  return (
    <div className="min-h-screen bg-[#f0f4ff] px-6 py-8 lg:px-8">

      {/* ── Header ──────────────────────────────────────────────────── */}
      <div className="flex items-start justify-between mb-6 gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 leading-tight">{tl.student}s</h1>
          <p className="text-sm font-myanmar text-gray-400 mt-0.5">{mm(tl.orgType, "studentsSubtitle")}</p>
        </div>
        {isOwnerOrAbove && (
          <button
            onClick={handleExport}
            disabled={exporting || loading}
            className="flex items-center gap-2 px-4 py-2.5 bg-[#1a6b3c] text-white text-sm font-medium rounded-xl hover:bg-green-800 disabled:opacity-50 transition-colors shadow-sm shrink-0"
          >
            {exporting ? (
              <>
                <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                </svg>
                Exporting…
              </>
            ) : (
              <>
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3" />
                </svg>
                Export Excel
              </>
            )}
          </button>
        )}
      </div>

      {/* ── Status tabs ─────────────────────────────────────────────── */}
      <div className="flex gap-1 mb-4 bg-white rounded-xl border border-gray-100 shadow-sm p-1.5">
        {[
          { value: "",                  label: "All" },
          { value: "payment_submitted", label: "Pending Review" },
          { value: "pending_payment",   label: "Awaiting Payment" },
          { value: "confirmed",         label: "Confirmed" },
          { value: "rejected",          label: "Rejected" },
        ].map((tab) => (
          <button
            key={tab.value}
            onClick={() => setFilter("status", tab.value)}
            className={`flex-1 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
              filters.status === tab.value
                ? "bg-[#1a3f8a] text-white shadow-sm"
                : "text-gray-500 hover:text-gray-700 hover:bg-gray-50"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* ── Filter bar ──────────────────────────────────────────────── */}
      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm px-5 py-4 mb-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* Search */}
          <div className="sm:col-span-2 lg:col-span-1 relative">
            <svg
              className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 pointer-events-none"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={2}
              stroke="currentColor"
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
            </svg>
            <input
              type="text"
              placeholder="Search name, phone, or ref…"
              value={searchInput}
              onChange={(e) => handleSearchChange(e.target.value)}
              className="w-full pl-9 pr-3 py-2.5 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#1a3f8a] focus:border-transparent"
            />
          </div>

          {/* Intake */}
          <select
            value={filters.intakeId}
            onChange={(e) => setFilter("intakeId", e.target.value)}
            className="border border-gray-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#1a3f8a] bg-white text-gray-700"
          >
            <option value="">All {tl.intake}s</option>
            {intakes.map((i) => (
              <option key={i.id} value={i.id}>{i.name}</option>
            ))}
          </select>

          {/* Level */}
          <select
            value={filters.level}
            onChange={(e) => setFilter("level", e.target.value)}
            className="border border-gray-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#1a3f8a] bg-white text-gray-700"
          >
            <option value="">All {tl.class}s</option>
            {classLevels.map((l) => (
              <option key={l} value={l}>{l}</option>
            ))}
          </select>

          {/* Status */}
          <select
            value={filters.status}
            onChange={(e) => setFilter("status", e.target.value)}
            className="border border-gray-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#1a3f8a] bg-white text-gray-700"
          >
            <option value="">All Statuses</option>
            {ENROLLMENT_STATUSES.map((s) => (
              <option key={s.value} value={s.value}>{s.label}</option>
            ))}
          </select>

          {/* Telegram filter (language_school only) */}
          {isLanguageSchool && (
            <select
              value={filters.telegram}
              onChange={(e) => setFilter("telegram", e.target.value)}
              className="border border-gray-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#0088cc] bg-white text-gray-700"
            >
              <option value="">Telegram: All</option>
              <option value="linked">Telegram: Linked</option>
              <option value="not_linked">Telegram: Not Linked</option>
            </select>
          )}

          {/* Channel filter (language_school only) */}
          {isLanguageSchool && channels.length > 0 && (
            <select
              value={filters.channel}
              onChange={(e) => setFilter("channel", e.target.value)}
              className="border border-gray-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#0088cc] bg-white text-gray-700"
            >
              <option value="">All Channels</option>
              {channels.map((ch) => (
                <option key={ch.id} value={ch.id}>{ch.name}</option>
              ))}
              <option value="none">No Channel</option>
            </select>
          )}

          {/* Physical ticket collected (events only) */}
          {!isLanguageSchool && (
            <select
              value={filters.collected}
              onChange={(e) => setFilter("collected", e.target.value)}
              className="border border-gray-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#1a3f8a] bg-white text-gray-700"
            >
              <option value="">Ticket: All</option>
              <option value="yes">Ticket: Collected</option>
              <option value="no">Ticket: Not collected</option>
            </select>
          )}
        </div>

        {/* Active filter chips + clear */}
        {(filters.intakeId || filters.level || filters.status || filters.search || filters.telegram || filters.channel || filters.collected) && (
          <div className="flex items-center gap-2 mt-3 flex-wrap">
            <span className="text-xs text-gray-400">Filters:</span>
            {filters.intakeId && (
              <FilterChip
                label={intakes.find((i) => i.id === filters.intakeId)?.name ?? "Intake"}
                onRemove={() => setFilter("intakeId", "")}
              />
            )}
            {filters.level && <FilterChip label={`${tl.class}: ${filters.level}`} onRemove={() => setFilter("level", "")} />}
            {filters.status && <FilterChip label={filters.status.replace(/_/g, " ")} onRemove={() => setFilter("status", "")} />}
            {filters.search && <FilterChip label={`"${filters.search}"`} onRemove={() => { setSearchInput(""); setFilter("search", ""); }} />}
            {filters.telegram && <FilterChip label={`Telegram: ${filters.telegram === "linked" ? "Linked" : "Not Linked"}`} onRemove={() => setFilter("telegram", "")} />}
            {filters.channel && <FilterChip label={`Channel: ${filters.channel === "none" ? "No Channel" : channels.find((c) => c.id === filters.channel)?.name ?? "Channel"}`} onRemove={() => setFilter("channel", "")} />}
            {filters.collected && <FilterChip label={`Ticket: ${filters.collected === "yes" ? "Collected" : "Not collected"}`} onRemove={() => setFilter("collected", "")} />}
            <button
              onClick={() => {
                setFilters({ intakeId: "", level: "", status: "", search: "", telegram: "", channel: "", collected: "" });
                setSearchInput("");
                setPage(1);
              }}
              className="text-xs text-[#c0392b] hover:underline ml-1"
            >
              Clear all
            </button>
          </div>
        )}
      </div>

      {/* ── Count + Table ────────────────────────────────────────────── */}
      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">

        {/* Count bar */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-gray-100">
          {loading ? (
            <Pulse className="h-4 w-36" />
          ) : (
            <p className="text-sm text-gray-500">
              Showing{" "}
              <span className="font-semibold text-gray-800">
                {students.length > 0 ? `${offset + 1}–${offset + students.length}` : "0"}
              </span>{" "}
              of{" "}
              <span className="font-semibold text-gray-800">{total}</span>{" "}
              student{total !== 1 ? "s" : ""}
            </p>
          )}
          {!loading && total > 0 && (
            <p className="text-xs text-gray-400">
              Page {page} of {totalPages}
            </p>
          )}
        </div>

        {/* Error */}
        {!loading && error && (
          <div className="px-5 py-10 text-center">
            <p className="text-sm text-red-500 mb-3">{error}</p>
            <button
              onClick={fetchStudents}
              className="px-4 py-2 bg-[#1a3f8a] text-white text-sm rounded-lg"
            >
              Retry
            </button>
          </div>
        )}

        {/* Empty state */}
        {!loading && !error && students.length === 0 && (
          <div className="py-16 flex flex-col items-center gap-2 text-center">
            <div className="w-14 h-14 rounded-full bg-[#f0f4ff] flex items-center justify-center text-2xl mb-1">👥</div>
            <p className="text-base font-semibold text-gray-700">No students found</p>
            <p className="text-sm text-gray-400 max-w-xs">
              {filters.intakeId || filters.level || filters.status || filters.search || filters.telegram || filters.channel || filters.collected
                ? "Try adjusting your filters."
                : "No enrollments yet."}
            </p>
          </div>
        )}

        {/* Table */}
        {(loading || students.length > 0) && (() => {
          // Build dynamic headers: No. + form fields (max 3) + fixed tail columns
          const displayFields = formFields.filter((f) => f.field_type !== "file").slice(0, 3);
          const formHeaders = displayFields.length > 0
            ? displayFields.map((f) => f.field_label)
            : ["Name", "Phone", "Email"];
          const baseHeaders = ["No.", ...formHeaders, "Ref", tl.class, "Qty", `${tl.fee} (${tl.currency})`, tl.intake, "Status"];
          const allHeaders = isLanguageSchool ? [...baseHeaders, "TG", "TG Phone", "Channel", "Date"] : [...baseHeaders, "Ticket", "Date"];

          return (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[960px] text-sm">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-100 text-left">
                    {allHeaders.map((h) => (
                      <th
                        key={h}
                        className="px-4 py-3.5 text-xs font-semibold text-gray-500 uppercase tracking-wider whitespace-nowrap"
                      >
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {loading
                    ? Array.from({ length: 8 }).map((_, i) => <RowSkeleton key={i} cols={allHeaders.length} />)
                    : students.map((student, idx) => {
                        return (
                        <tr
                          key={student.enrollment_id}
                          onClick={() => setSelectedStudent(student)}
                          className="hover:bg-[#f0f4ff]/60 cursor-pointer transition-colors"
                        >
                          {/* No. */}
                          <td className="px-4 py-3.5 text-gray-400 tabular-nums text-xs">
                            {offset + idx + 1}
                          </td>

                          {/* Dynamic form fields */}
                          {displayFields.length > 0 ? (
                            displayFields.map((f) => {
                              const val = student.form_data?.[f.field_key] || "";
                              return (
                                <td key={f.field_key} className="px-4 py-3.5 text-gray-600 text-xs whitespace-nowrap max-w-[180px]">
                                  <span className="truncate block">{val || "—"}</span>
                                </td>
                              );
                            })
                          ) : (
                            <>
                              <td className="px-4 py-3.5">
                                <p className="font-medium text-gray-800 whitespace-nowrap">
                                  {student.student_name_en}
                                </p>
                              </td>
                              <td className="px-4 py-3.5 text-gray-600 whitespace-nowrap tabular-nums text-xs">
                                {student.form_data?.phone || student.form_data?.phone_number || student.phone || "—"}
                              </td>
                              <td className="px-4 py-3.5 text-gray-600 text-xs whitespace-nowrap max-w-[180px]">
                                <span className="truncate block">{student.form_data?.email || student.form_data?.email_address || "—"}</span>
                              </td>
                            </>
                          )}

                          {/* Ref */}
                          <td className="px-4 py-3.5">
                            <code className="text-xs font-mono text-[#1a3f8a] font-semibold whitespace-nowrap">
                              {student.enrollment_ref}
                            </code>
                          </td>

                          {/* Level */}
                          <td className="px-4 py-3.5">
                            {student.items && student.items.length > 0 ? (
                              <div className="space-y-0.5">
                                {student.items.map((ci, i) => (
                                  <div key={i} className="flex items-center gap-1.5 whitespace-nowrap text-xs">
                                    <span
                                      className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
                                      style={{ backgroundColor: LEVEL_COLORS[ci.class_level] ?? "#1a3f8a" }}
                                    />
                                    <span className="text-gray-700">{ci.class_level}</span>
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <span
                                className="inline-flex items-center justify-center px-2 h-7 rounded-lg text-xs font-bold text-white whitespace-nowrap"
                                style={{
                                  backgroundColor:
                                    LEVEL_COLORS[student.class_level] ?? "#1a3f8a",
                                }}
                              >
                                {student.class_level}
                              </span>
                            )}
                          </td>

                          {/* Quantity */}
                          <td className="px-4 py-3.5 tabular-nums text-xs text-center">
                            {student.items && student.items.length > 0 ? (
                              <div className="space-y-0.5">
                                {student.items.map((ci, i) => (
                                  <div key={i} className="text-gray-700">{ci.quantity}</div>
                                ))}
                              </div>
                            ) : (
                              <span className="text-gray-700">{student.quantity}</span>
                            )}
                          </td>

                          {/* Fee */}
                          <td className="px-4 py-3.5 tabular-nums text-xs whitespace-nowrap">
                            {student.items && student.items.length > 0 ? (
                              <div className="space-y-0.5">
                                {student.items.map((ci, i) => (
                                  <div key={i} className="text-gray-600">{formatCurrencySimple(ci.subtotal, tl.currency)}</div>
                                ))}
                                <div className="border-t border-gray-200 pt-0.5 font-semibold text-gray-800">
                                  {formatCurrencySimple(student.fee_amount, tl.currency)}
                                </div>
                              </div>
                            ) : (
                              <span className="text-gray-700">{formatCurrencySimple(student.fee_amount, tl.currency)}</span>
                            )}
                            {student.discount_amount > 0 && (
                              <div className="text-[10px] text-emerald-700">
                                {student.promo_code} -{formatCurrencySimple(student.discount_amount, tl.currency)}
                              </div>
                            )}
                          </td>

                          {/* Intake/Event */}
                          <td className="px-4 py-3.5 text-gray-600 text-xs whitespace-nowrap max-w-[140px]">
                            <span className="truncate block">{student.intake_name}</span>
                          </td>

                          {/* Status */}
                          <td className="px-4 py-3.5">
                            <StatusBadge status={student.status} />
                          </td>

                          {/* Physical ticket collected (events only) */}
                          {!isLanguageSchool && (
                            <td className="px-4 py-3.5 whitespace-nowrap">
                              {student.collected_at ? (
                                <CollectedBadge />
                              ) : (
                                <span className="text-xs text-gray-300">—</span>
                              )}
                            </td>
                          )}

                          {/* Telegram linked indicator */}
                          {isLanguageSchool && (
                            <td className="px-4 py-3.5 text-center">
                              {student.telegram_linked ? (
                                <span title="Telegram linked" className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-[#0088cc]/10">
                                  <svg className="w-3.5 h-3.5 text-[#0088cc]" viewBox="0 0 24 24" fill="currentColor">
                                    <path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z"/>
                                  </svg>
                                </span>
                              ) : (
                                <span title="Not linked" className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-gray-100">
                                  <svg className="w-3.5 h-3.5 text-gray-300" viewBox="0 0 24 24" fill="currentColor">
                                    <path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z"/>
                                  </svg>
                                </span>
                              )}
                            </td>
                          )}

                          {/* TG Phone */}
                          {isLanguageSchool && (
                            <td className="px-4 py-3.5 text-xs text-gray-600 whitespace-nowrap tabular-nums">
                              {student.telegram_phone || <span className="text-gray-300">—</span>}
                            </td>
                          )}

                          {/* Channel */}
                          {isLanguageSchool && (
                            <td className="px-4 py-3.5 text-xs whitespace-nowrap max-w-[140px]">
                              {student.telegram_channel_name ? (
                                <span className="truncate block text-sky-700 font-medium">{student.telegram_channel_name}</span>
                              ) : (
                                <span className="text-gray-300">—</span>
                              )}
                            </td>
                          )}

                          {/* Enrolled Date */}
                          <td className="px-4 py-3.5 text-gray-500 text-xs whitespace-nowrap">
                            {fmtDate(student.enrolled_at)}
                          </td>
                        </tr>
                        );
                      })}
                </tbody>
              </table>
            </div>
          );
        })()}

        {/* ── Pagination ──────────────────────────────────────────────── */}
        {!loading && totalPages > 1 && (
          <div className="flex items-center justify-center gap-1.5 px-5 py-4 border-t border-gray-100">
            <button
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page === 1}
              className="flex items-center gap-1 px-3 py-1.5 text-sm text-gray-600 border border-gray-200 rounded-lg hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
              </svg>
              Prev
            </button>

            {pageRange(page, totalPages).map((p, i) =>
              p === "…" ? (
                <span key={`ellipsis-${i}`} className="px-2 text-gray-400 text-sm select-none">
                  …
                </span>
              ) : (
                <button
                  key={p}
                  onClick={() => setPage(p)}
                  className={`w-9 h-9 rounded-lg text-sm font-medium transition-colors ${
                    p === page
                      ? "bg-[#1a3f8a] text-white shadow-sm"
                      : "text-gray-600 border border-gray-200 hover:bg-gray-50"
                  }`}
                >
                  {p}
                </button>
              ),
            )}

            <button
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              disabled={page === totalPages}
              className="flex items-center gap-1 px-3 py-1.5 text-sm text-gray-600 border border-gray-200 rounded-lg hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              Next
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
              </svg>
            </button>
          </div>
        )}
      </div>

      {/* ── Student Detail Modal ─────────────────────────────────────── */}
      {selectedStudent && (
        <StudentDetailModal
          row={selectedStudent}
          onClose={() => setSelectedStudent(null)}
          onCollectedChange={(state) =>
            setStudents((prev) =>
              prev.map((s) =>
                s.enrollment_id === selectedStudent.enrollment_id ? { ...s, ...state } : s,
              ),
            )
          }
        />
      )}
    </div>
  );
}

// ── Filter chip ───────────────────────────────────────────────────────────────

function FilterChip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#1a3f8a]/10 text-[#1a3f8a] text-xs font-medium">
      {label}
      <button
        onClick={onRemove}
        className="ml-0.5 text-[#1a3f8a]/60 hover:text-[#1a3f8a] transition-colors"
      >
        ×
      </button>
    </span>
  );
}
