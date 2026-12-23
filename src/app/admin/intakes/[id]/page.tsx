"use client";

import { STORAGE_CACHE_CONTROL } from "@/lib/storage/cache";

import { downscaleImage, prepareEmailImage } from "@/lib/images/downscale";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import StatusBadge from "@/components/ui/StatusBadge";
import ConfirmModal from "@/components/ui/ConfirmModal";
import { useToast } from "@/components/ui/Toast";
import { formatCurrencySimple } from "@/lib/utils";
import { useTenantLabels } from "@/components/admin/TenantLabelsContext";
import { useRole } from "@/components/admin/RoleContext";
import AccountBoundToggle from "@/components/admin/AccountBoundToggle";
import QrFormatSelect from "@/components/admin/QrFormatSelect";
import { isTicketQrFormat, type TicketQrFormat } from "@/lib/tickets/qrPayload";
import { createClient } from "@/lib/supabase/client";
import { mm } from "@/lib/mm-labels";
import { EMAIL_TERMS_MAX, ORGANISER_TERMS_MAX } from "@/lib/legal/terms";
import { telegramBotIsReady } from "@/lib/telegram/telegramBotIsReady";
import { SOLD_OUT_LABEL_MAX, SOLD_OUT_BADGE_LABEL_MAX } from "@/components/enrollment/templates/types";
import type { Class, ClassChannel, ClassMode, ClassStatus, Intake, IntakeStatus } from "@/types/database";

// ── Constants ─────────────────────────────────────────────────────────────────

const JLPT_LEVELS: string[] = ["N5", "N4", "N3", "N2", "N1"];

const DEFAULT_FEES: Record<string, number> = {
  N5: 300_000,
  N4: 350_000,
  N3: 400_000,
  N2: 450_000,
  N1: 500_000,
};

const LEVEL_COLORS: Record<string, string> = {
  N5: "#1a6b3c",
  N4: "#0891b2",
  N3: "#1a3f8a",
  N2: "#b07d2a",
  N1: "#c0392b",
};

const DEFAULT_LEVEL_COLOR = "#6b7280";

// ── Helpers ───────────────────────────────────────────────────────────────────

function intakeToSlug(intake: Intake): string {
  // Use stored slug if available, otherwise derive from name
  if (intake.slug) return intake.slug;
  const firstWord = intake.name.split(" ")[0].toLowerCase();
  return `${firstWord}-${intake.year}`;
}

function fmtDate(isoStr: string | null | undefined): string {
  if (!isoStr) return "—";
  return new Date(isoStr).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function toDatetimeLocal(isoStr: string | null | undefined): string {
  if (!isoStr) return "";
  // Convert UTC ISO string to local datetime-local format (YYYY-MM-DDTHH:mm)
  const d = new Date(isoStr);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromDatetimeLocal(val: string): string | null {
  if (!val) return null;
  return new Date(val).toISOString();
}

function fmtDateTime(isoStr: string | null | undefined): string {
  if (!isoStr) return "—";
  return new Date(isoStr).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function seatColor(remaining: number, total: number): string {
  if (total === 0) return "text-gray-400";
  const pct = ((total - remaining) / total) * 100;
  if (remaining === 0) return "text-[#c0392b] font-semibold";
  if (pct > 80) return "text-[#b07d2a] font-semibold";
  return "text-[#1a6b3c]";
}

// ── Skeleton ──────────────────────────────────────────────────────────────────

function Pulse({ className }: { className: string }) {
  return <div className={`animate-pulse rounded bg-gray-200 ${className}`} />;
}

function ClassRowSkeleton() {
  return (
    <tr>
      <td className="px-5 py-4"><Pulse className="h-6 w-10 rounded-lg" /></td>
      <td className="px-5 py-4"><Pulse className="h-4 w-28" /></td>
      <td className="px-5 py-4"><Pulse className="h-4 w-12" /></td>
      <td className="px-5 py-4"><Pulse className="h-4 w-40" /></td>
      <td className="px-5 py-4"><Pulse className="h-5 w-16 rounded-full" /></td>
      <td className="px-5 py-4"><Pulse className="h-8 w-16 rounded-lg" /></td>
    </tr>
  );
}

// ── Edit Class Modal ──────────────────────────────────────────────────────────

interface EditForm {
  fee_amount: string;
  seat_total: string;
  enrollment_open_at: string;
  enrollment_close_at: string;
  status: ClassStatus;
  mode: ClassMode;
  event_date: string;
  start_time: string;
  end_time: string;
  venue: string;
  max_tickets_per_person: string;
  pack_size: string;
  compare_at_amount: string;
  sold_out_label: string;
  sold_out_badge_label: string;
}

function classToForm(cls: Class): EditForm {
  return {
    fee_amount: String(cls.fee_amount),
    seat_total: String(cls.seat_total),
    enrollment_open_at: toDatetimeLocal(cls.enrollment_open_at),
    enrollment_close_at: toDatetimeLocal(cls.enrollment_close_at),
    status: cls.status,
    mode: cls.mode ?? "offline",
    event_date: cls.event_date ?? "",
    start_time: cls.start_time ?? "",
    end_time: cls.end_time ?? "",
    venue: cls.venue ?? "",
    max_tickets_per_person: String(cls.max_tickets_per_person ?? 1),
    pack_size: String(cls.pack_size ?? 1),
    compare_at_amount: cls.compare_at_amount ? String(cls.compare_at_amount) : "",
    sold_out_label: cls.sold_out_label ?? "",
    sold_out_badge_label: cls.sold_out_badge_label ?? "",
  };
}

function EditClassModal({
  cls,
  onClose,
  onSaved,
  showEventFields,
}: {
  cls: Class;
  onClose: () => void;
  onSaved: (updated: Class) => void;
  showEventFields: boolean;
}) {
  const toast = useToast();
  const tl = useTenantLabels();
  const [form, setForm] = useState<EditForm>(() => classToForm(cls));
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(cls.image_url ?? null);
  const [removeImageFlag, setRemoveImageFlag] = useState(false);
  const [emailImageFile, setEmailImageFile] = useState<File | null>(null);
  const [emailImagePreview, setEmailImagePreview] = useState<string | null>(cls.email_image_url ?? null);
  const [removeEmailImageFlag, setRemoveEmailImageFlag] = useState(false);

  function set(key: keyof EditForm, value: string) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function handleEmailImageChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null;
    if (!file) return;
    // This one is always converted to a small JPEG before upload, and event
    // posters arrive at 7-9 MB.
    if (file.size > 20 * 1024 * 1024) { toast.error("Image must be under 20 MB."); return; }
    setEmailImageFile(file);
    setEmailImagePreview(URL.createObjectURL(file));
    setRemoveEmailImageFlag(false);
  }

  function removeEmailImage() {
    setEmailImageFile(null);
    setEmailImagePreview(null);
    setRemoveEmailImageFlag(true);
  }

  function handleImageChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null;
    if (!file) return;
    // The picked file may be large, but downscaleImage shrinks it before upload.
    // The class-images bucket still refuses anything over 5 MB after that.
    if (file.size > 20 * 1024 * 1024) { toast.error("Image must be under 20 MB."); return; }
    setImageFile(file);
    setImagePreview(URL.createObjectURL(file));
    setRemoveImageFlag(false);
  }

  function removeImage() {
    setImageFile(null);
    setImagePreview(null);
    setRemoveImageFlag(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (savingRef.current) return;
    const fee = Number(form.fee_amount);
    const seats = Number(form.seat_total);
    if (!fee || fee <= 0) { toast.error("Fee must be a positive number."); return; }
    if (!seats || seats < 1 || !Number.isInteger(seats)) { toast.error("Seats must be a positive integer."); return; }
    const packSize = Number(form.pack_size);
    if (!Number.isInteger(packSize) || packSize < 1 || packSize > 20) { toast.error("Tickets per package must be 1 to 20."); return; }
    const compareAt = form.compare_at_amount.trim() === "" ? null : Number(form.compare_at_amount);
    if (compareAt !== null && (!Number.isInteger(compareAt) || compareAt <= 0)) { toast.error("Regular price must be a positive whole number."); return; }

    savingRef.current = true;
    setSaving(true);
    try {
      // Upload new image if provided
      let image_url: string | null | undefined = undefined;
      if (imageFile) {
        const supabase = createClient();
        // Downscale before upload: full-resolution originals were reaching
        // buyers on mobile data. Best-effort — returns the original on failure.
        const upload = await downscaleImage(imageFile);
        const ext = upload.name.split(".").pop() ?? "png";
        // Tenant-prefixed path — required by the class-images storage RLS policy.
        const path = `${cls.tenant_id}/${cls.intake_id}/${cls.level.replace(/\s+/g, "-").toLowerCase()}-${Date.now()}.${ext}`;
        const { error: uploadErr } = await supabase.storage
          .from("class-images")
          .upload(path, upload, { upsert: true, cacheControl: STORAGE_CACHE_CONTROL });
        if (uploadErr) throw new Error("Image upload failed: " + uploadErr.message);
        const { data: urlData } = supabase.storage
          .from("class-images")
          .getPublicUrl(path);
        image_url = urlData.publicUrl;
      } else if (removeImageFlag) {
        image_url = null;
      }

      const maxTix = Number(form.max_tickets_per_person);
      const payload: Record<string, unknown> = {
        fee_amount: fee,
        seat_total: seats,
        status: form.status,
        mode: form.mode,
        enrollment_open_at: fromDatetimeLocal(form.enrollment_open_at),
        enrollment_close_at: fromDatetimeLocal(form.enrollment_close_at),
        event_date: form.event_date || null,
        start_time: form.start_time || null,
        end_time: form.end_time || null,
        venue: form.venue || null,
        max_tickets_per_person: maxTix >= 1 ? maxTix : 1,
      };
      // Sent only when changed, so saving a tier never touches this column.
      const soldOutLabel = form.sold_out_label.trim();
      if (soldOutLabel !== (cls.sold_out_label ?? "")) {
        payload.sold_out_label = soldOutLabel || null;
      }
      const soldOutBadgeLabel = form.sold_out_badge_label.trim();
      if (soldOutBadgeLabel !== (cls.sold_out_badge_label ?? "")) {
        payload.sold_out_badge_label = soldOutBadgeLabel || null;
      }
      if (showEventFields) {
        // Sent only when changed: the route refuses any pack_size change once
        // the tier has sold, even to the same value it already holds.
        if (packSize !== (cls.pack_size ?? 1)) payload.pack_size = packSize;
        payload.compare_at_amount = packSize > 1 ? compareAt : null;
      }
      if (image_url !== undefined) {
        payload.image_url = image_url;
      }
      // Sent only when changed, so saving a tier never touches this column.
      if (emailImageFile) {
        const supabase = createClient();
        const upload = await prepareEmailImage(emailImageFile);
        // Tenant-prefixed path — required by the class-images storage RLS policy.
        // Never overwritten: emails already sent keep showing the file they link to.
        const path = `${cls.tenant_id}/${cls.intake_id}/email-${cls.level.replace(/\s+/g, "-").toLowerCase()}-${Date.now()}.jpg`;
        const { error: uploadErr } = await supabase.storage
          .from("class-images")
          .upload(path, upload, { cacheControl: STORAGE_CACHE_CONTROL });
        if (uploadErr) throw new Error("Email image upload failed: " + uploadErr.message);
        payload.email_image_url = supabase.storage.from("class-images").getPublicUrl(path).data.publicUrl;
      } else if (removeEmailImageFlag) {
        payload.email_image_url = null;
      }

      const res = await fetch(`/api/classes/${cls.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message ?? err.error ?? "Failed to update class.");
      }
      const updated = (await res.json()) as Class;
      toast.success(`${cls.level} class updated.`);
      onSaved(updated);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update class.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  const labelClass = "block text-sm font-medium text-gray-700 mb-1.5";
  const inputClass =
    "w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#1a3f8a] focus:border-transparent";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-black/50 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />
      <div className="relative w-full max-w-lg bg-white rounded-2xl shadow-xl p-6 max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center gap-3 mb-6">
          <span
            className="inline-flex items-center justify-center w-10 h-10 rounded-xl text-white text-sm font-bold shrink-0"
            style={{ backgroundColor: LEVEL_COLORS[cls.level] ?? DEFAULT_LEVEL_COLOR }}
          >
            {cls.level}
          </span>
          <div>
            <h2 className="text-lg font-bold text-gray-900">Edit {cls.level} Class</h2>
            <p className="text-xs text-gray-400 mt-0.5">PATCH /api/classes/{cls.id.slice(0, 8)}…</p>
          </div>
          <button
            onClick={onClose}
            className="ml-auto p-1.5 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 transition-colors"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Fee + Seats row */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className={labelClass}>Fee ({tl.currency})</label>
              <input
                type="number"
                value={form.fee_amount}
                onChange={(e) => set("fee_amount", e.target.value)}
                min={1}
                required
                className={inputClass}
                placeholder="300000"
              />
              {form.fee_amount && Number(form.fee_amount) > 0 && (
                <p className="mt-1 text-xs text-gray-400">
                  = {formatCurrencySimple(Number(form.fee_amount), tl.currency)}
                </p>
              )}
            </div>
            <div>
              <label className={labelClass}>Total Seats</label>
              <input
                type="number"
                value={form.seat_total}
                onChange={(e) => set("seat_total", e.target.value)}
                min={1}
                step={1}
                required
                className={inputClass}
                placeholder="30"
              />
              <p className="mt-1 text-xs text-gray-400">
                {cls.seat_total - cls.seat_remaining} taken · {cls.seat_remaining} remaining
              </p>
            </div>
          </div>

          {/* Enrollment window */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className={labelClass}>Enrollment Opens</label>
              <input
                type="datetime-local"
                value={form.enrollment_open_at}
                onChange={(e) => set("enrollment_open_at", e.target.value)}
                className={inputClass}
              />
            </div>
            <div>
              <label className={labelClass}>Enrollment Closes</label>
              <input
                type="datetime-local"
                value={form.enrollment_close_at}
                onChange={(e) => set("enrollment_close_at", e.target.value)}
                className={inputClass}
              />
            </div>
          </div>

          {/* Status */}
          <div>
            <label className={labelClass}>Status</label>
            <select
              value={form.status}
              onChange={(e) => set("status", e.target.value)}
              className={`${inputClass} bg-white`}
            >
              <option value="draft">Draft — not visible to public</option>
              <option value="open">Open — accepting enrollments</option>
              <option value="full">Full — no seats remaining</option>
              <option value="closed">Closed — enrollment ended</option>
            </select>
          </div>

          {/* Sold-out text (optional) */}
          <div>
            <label className={labelClass}>Sold-out text (optional)</label>
            <input
              type="text"
              value={form.sold_out_label}
              onChange={(e) => set("sold_out_label", e.target.value)}
              maxLength={SOLD_OUT_LABEL_MAX}
              placeholder="SOLD OUT"
              className={inputClass}
            />
            <p className="text-xs text-gray-400 mt-1">
              Shown on the ticket card once it sells out. Leave empty to show the page&apos;s usual wording. {form.sold_out_label.trim().length}/{SOLD_OUT_LABEL_MAX}
            </p>
          </div>

          {/* Seats box text (optional) — the green box in place of "N left" */}
          {tl.orgType === "event" && (
            <div>
              <label className={labelClass}>Seats box text when sold out (optional)</label>
              <input
                type="text"
                value={form.sold_out_badge_label}
                onChange={(e) => set("sold_out_badge_label", e.target.value)}
                maxLength={SOLD_OUT_BADGE_LABEL_MAX}
                placeholder="COMING SOON"
                className={inputClass}
              />
              <p className="text-xs text-gray-400 mt-1">
                Shown in a green box under the red sold-out box once the ticket sells out (Luxury design). Leave empty to show only the red box. {form.sold_out_badge_label.trim().length}/{SOLD_OUT_BADGE_LABEL_MAX}
              </p>
            </div>
          )}

          {/* Mode toggle — hidden for event org */}
          {tl.orgType !== "event" && (
            <div>
              <label className={labelClass}>Class Mode</label>
              <div className="inline-flex rounded-lg border border-gray-300 overflow-hidden">
                <button
                  type="button"
                  onClick={() => set("mode", "offline")}
                  className={`px-4 py-2 text-sm font-medium transition-colors ${
                    form.mode === "offline"
                      ? "bg-[#6d28d9] text-white"
                      : "bg-white text-gray-600 hover:bg-gray-50"
                  }`}
                >
                  🏫 Offline
                </button>
                <button
                  type="button"
                  onClick={() => set("mode", "online")}
                  className={`px-4 py-2 text-sm font-medium transition-colors ${
                    form.mode === "online"
                      ? "bg-[#6d28d9] text-white"
                      : "bg-white text-gray-600 hover:bg-gray-50"
                  }`}
                >
                  💻 Online
                </button>
              </div>
            </div>
          )}

          {/* Event fields — shown for non-language-school org types */}
          {showEventFields && (
            <>
              <div className="border-t border-gray-100 pt-4">
                <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3">Event Details</p>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className={labelClass}>Start Date</label>
                    <input
                      type="date"
                      value={form.event_date}
                      onChange={(e) => set("event_date", e.target.value)}
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className={labelClass}>End Date</label>
                    <input
                      type="date"
                      value={form.end_time}
                      onChange={(e) => set("end_time", e.target.value)}
                      className={inputClass}
                    />
                  </div>
                </div>
              </div>
              <div>
                <label className={labelClass}>Venue</label>
                <input
                  type="text"
                  value={form.venue}
                  onChange={(e) => set("venue", e.target.value)}
                  className={inputClass}
                  placeholder="e.g. Room 101, Main Building"
                />
              </div>
              <div>
                <label className={labelClass}>Max Tickets Per Person</label>
                <input
                  type="number"
                  min={1}
                  value={form.max_tickets_per_person}
                  onChange={(e) => set("max_tickets_per_person", e.target.value)}
                  className={inputClass}
                  placeholder="1"
                />
                <p className="text-xs text-gray-400 mt-1">How many tickets one person can buy at once.</p>
              </div>
              <div className="border-t border-gray-100 pt-4">
                <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3">Package</p>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className={labelClass}>Tickets per Package</label>
                    <input
                      type="number"
                      min={1}
                      max={20}
                      step={1}
                      value={form.pack_size}
                      onChange={(e) => set("pack_size", e.target.value)}
                      disabled={cls.seat_remaining < cls.seat_total}
                      className={`${inputClass} disabled:bg-gray-50 disabled:text-gray-400`}
                    />
                  </div>
                  <div>
                    <label className={labelClass}>Regular Price ({tl.currency})</label>
                    <input
                      type="number"
                      min={1}
                      value={form.compare_at_amount}
                      onChange={(e) => set("compare_at_amount", e.target.value)}
                      disabled={Number(form.pack_size) <= 1}
                      className={`${inputClass} disabled:bg-gray-50 disabled:text-gray-400`}
                      placeholder="Optional"
                    />
                  </div>
                </div>
                <p className="text-xs text-gray-400 mt-1">
                  {cls.seat_remaining < cls.seat_total
                    ? "Locked: this ticket type has sold. Create a new ticket type to change it."
                    : "1 = normal ticket. 3 = each purchase is 3 tickets (3 QR codes) for the Fee above; Total Seats then counts packages. Regular Price shows a \"Save\" label."}
                </p>
              </div>
            </>
          )}

          {/* Image upload (optional) */}
          <div>
            <label className={labelClass}>Image (optional)</label>
            {imagePreview ? (
              <div className="relative inline-block">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={imagePreview}
                  alt="Preview"
                  className="h-32 w-auto rounded-lg border border-gray-200 object-cover"
                />
                <button
                  type="button"
                  onClick={removeImage}
                  className="absolute -right-2 -top-2 flex h-6 w-6 items-center justify-center rounded-full bg-red-500 text-white text-xs hover:bg-red-600 transition-colors"
                >
                  ✕
                </button>
              </div>
            ) : (
              <label className="flex cursor-pointer items-center gap-2 rounded-lg border-2 border-dashed border-gray-300 px-4 py-3 text-sm text-gray-500 hover:border-[#1a3f8a] hover:text-[#1a3f8a] transition-colors">
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.409a2.25 2.25 0 013.182 0l2.909 2.909M3.75 21h16.5A2.25 2.25 0 0022.5 18.75V5.25A2.25 2.25 0 0020.25 3H3.75A2.25 2.25 0 001.5 5.25v13.5A2.25 2.25 0 003.75 21z" />
                </svg>
                Upload image (max 20 MB)
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={handleImageChange}
                  className="hidden"
                />
              </label>
            )}
          </div>

          {/* Image printed in the confirmation email (optional) */}
          {showEventFields && (
            <div>
              <label className={labelClass}>Email Image (optional)</label>
              {emailImagePreview ? (
                <div className="relative inline-block">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={emailImagePreview}
                    alt="Email image preview"
                    className="h-32 w-auto rounded-lg border border-gray-200 object-cover"
                  />
                  <button
                    type="button"
                    onClick={removeEmailImage}
                    aria-label="Remove email image"
                    className="absolute -right-2 -top-2 flex h-6 w-6 items-center justify-center rounded-full bg-red-500 text-white text-xs hover:bg-red-600 transition-colors"
                  >
                    ✕
                  </button>
                </div>
              ) : (
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border-2 border-dashed border-gray-300 px-4 py-3 text-sm text-gray-500 hover:border-[#1a3f8a] hover:text-[#1a3f8a] transition-colors">
                  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.409a2.25 2.25 0 013.182 0l2.909 2.909M3.75 21h16.5A2.25 2.25 0 0022.5 18.75V5.25A2.25 2.25 0 0020.25 3H3.75A2.25 2.25 0 001.5 5.25v13.5A2.25 2.25 0 003.75 21z" />
                  </svg>
                  Upload email image (max 20 MB)
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={handleEmailImageChange}
                    className="hidden"
                  />
                </label>
              )}
              <p className="text-xs text-gray-400 mt-1">
                Shown in the confirmation email for this ticket. A multi-day ticket shows only its own image, so leave it empty for none.
              </p>
            </div>
          )}

          {/* Actions */}
          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 px-4 py-2.5 border border-gray-300 rounded-xl text-sm text-gray-700 hover:bg-gray-50 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="flex-1 px-4 py-2.5 bg-[#1a3f8a] text-white rounded-xl text-sm font-medium hover:bg-blue-900 disabled:opacity-50 transition-colors"
            >
              {saving ? "Saving…" : "Save Changes"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── Add Custom Class Modal ───────────────────────────────────────────────────

interface AddCustomForm {
  level: string;
  fee_amount: string;
  seat_total: string;
  mode: ClassMode;
  event_date: string;
  start_time: string;
  end_time: string;
  venue: string;
}

function AddCustomClassModal({
  intakeId,
  tenantId,
  onClose,
  onCreated,
  showEventFields,
}: {
  intakeId: string;
  tenantId: string;
  onClose: () => void;
  onCreated: () => void;
  showEventFields: boolean;
}) {
  const toast = useToast();
  const tl = useTenantLabels();
  const [form, setForm] = useState<AddCustomForm>({
    level: "",
    fee_amount: "",
    seat_total: "30",
    mode: "offline",
    event_date: "",
    start_time: "",
    end_time: "",
    venue: "",
  });
  const [saving, setSaving] = useState(false);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);

  function set(key: keyof AddCustomForm, value: string) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function handleImageChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null;
    if (!file) { setImageFile(null); setImagePreview(null); return; }
    // The picked file may be large, but downscaleImage shrinks it before upload.
    // The class-images bucket still refuses anything over 5 MB after that.
    if (file.size > 20 * 1024 * 1024) { toast.error("Image must be under 20 MB."); return; }
    setImageFile(file);
    setImagePreview(URL.createObjectURL(file));
  }

  function removeImage() {
    setImageFile(null);
    setImagePreview(null);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const level = form.level.trim();
    const fee = Number(form.fee_amount);
    const seats = Number(form.seat_total);
    if (!level) { toast.error("Level name is required."); return; }
    if (!fee || fee <= 0) { toast.error("Fee must be a positive number."); return; }
    if (!seats || seats < 1 || !Number.isInteger(seats)) { toast.error("Seats must be a positive integer."); return; }

    setSaving(true);
    try {
      // Upload image if provided
      let image_url: string | null = null;
      if (imageFile) {
        const supabase = createClient();
        // Downscale before upload: full-resolution originals were reaching
        // buyers on mobile data. Best-effort — returns the original on failure.
        const upload = await downscaleImage(imageFile);
        const ext = upload.name.split(".").pop() ?? "png";
        // Tenant-prefixed path — required by the class-images storage RLS policy.
        const path = `${tenantId}/${intakeId}/${level.replace(/\s+/g, "-").toLowerCase()}-${Date.now()}.${ext}`;
        const { error: uploadErr } = await supabase.storage
          .from("class-images")
          .upload(path, upload, { upsert: true, cacheControl: STORAGE_CACHE_CONTROL });
        if (uploadErr) throw new Error("Image upload failed: " + uploadErr.message);
        const { data: urlData } = supabase.storage
          .from("class-images")
          .getPublicUrl(path);
        image_url = urlData.publicUrl;
      }

      const res = await fetch(`/api/intakes/${intakeId}/classes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          level,
          fee_amount: fee,
          seat_total: seats,
          status: "draft",
          mode: form.mode,
          event_date: form.event_date || null,
          start_time: form.start_time || null,
          end_time: form.end_time || null,
          venue: form.venue || null,
          image_url,
        }),
      });
      if (res.status === 409) {
        toast.error(`A "${level}" class already exists for this intake.`);
        return;
      }
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message ?? err.error ?? "Failed to create class.");
      }
      toast.success(`"${level}" class created.`);
      onCreated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create class.");
    } finally {
      setSaving(false);
    }
  }

  const labelClass = "block text-sm font-medium text-gray-700 mb-1.5";
  const inputClass =
    "w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#1a3f8a] focus:border-transparent";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-black/50 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />
      <div className="relative w-full max-w-lg bg-white rounded-2xl shadow-xl p-6">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-10 h-10 rounded-xl bg-[#1a3f8a] flex items-center justify-center text-white shrink-0">
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
            </svg>
          </div>
          <div>
            <h2 className="text-lg font-bold text-gray-900">Add Custom {tl.class}</h2>
            <p className="text-xs text-gray-400 mt-0.5">Create a {tl.class.toLowerCase()} with any name</p>
          </div>
          <button
            onClick={onClose}
            className="ml-auto p-1.5 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 transition-colors"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className={labelClass}>{tl.class} Name</label>
            <input
              type="text"
              value={form.level}
              onChange={(e) => set("level", e.target.value)}
              required
              className={inputClass}
              placeholder={tl.orgType === "language_school"
                ? "e.g. Beginner A, Business Japanese, N5-Prep"
                : tl.orgType === "event"
                  ? "e.g. VIP, Standard, Early Bird"
                  : "e.g. Basic, Premium, Group"}
              autoFocus
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className={labelClass}>Fee ({tl.currency})</label>
              <input
                type="number"
                value={form.fee_amount}
                onChange={(e) => set("fee_amount", e.target.value)}
                min={1}
                required
                className={inputClass}
                placeholder="300000"
              />
              {form.fee_amount && Number(form.fee_amount) > 0 && (
                <p className="mt-1 text-xs text-gray-400">
                  = {formatCurrencySimple(Number(form.fee_amount), tl.currency)}
                </p>
              )}
            </div>
            <div>
              <label className={labelClass}>Total Seats</label>
              <input
                type="number"
                value={form.seat_total}
                onChange={(e) => set("seat_total", e.target.value)}
                min={1}
                step={1}
                required
                className={inputClass}
                placeholder="30"
              />
            </div>
          </div>

          {tl.orgType !== "event" && (
            <div>
              <label className={labelClass}>Class Mode</label>
              <div className="inline-flex rounded-lg border border-gray-300 overflow-hidden">
                <button
                  type="button"
                  onClick={() => set("mode", "offline")}
                  className={`px-4 py-2 text-sm font-medium transition-colors ${
                    form.mode === "offline"
                      ? "bg-[#6d28d9] text-white"
                      : "bg-white text-gray-600 hover:bg-gray-50"
                  }`}
                >
                  🏫 Offline
                </button>
                <button
                  type="button"
                  onClick={() => set("mode", "online")}
                  className={`px-4 py-2 text-sm font-medium transition-colors ${
                    form.mode === "online"
                      ? "bg-[#6d28d9] text-white"
                      : "bg-white text-gray-600 hover:bg-gray-50"
                  }`}
                >
                  💻 Online
                </button>
              </div>
            </div>
          )}

          {/* Event fields — shown for non-language-school org types */}
          {showEventFields && (
            <>
              <div className="border-t border-gray-100 pt-4">
                <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3">Event Details</p>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className={labelClass}>Start Date</label>
                    <input
                      type="date"
                      value={form.event_date}
                      onChange={(e) => set("event_date", e.target.value)}
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className={labelClass}>End Date</label>
                    <input
                      type="date"
                      value={form.end_time}
                      onChange={(e) => set("end_time", e.target.value)}
                      className={inputClass}
                    />
                  </div>
                </div>
              </div>
              <div>
                <label className={labelClass}>Venue</label>
                <input
                  type="text"
                  value={form.venue}
                  onChange={(e) => set("venue", e.target.value)}
                  className={inputClass}
                  placeholder="e.g. Room 101, Main Building"
                />
              </div>
            </>
          )}

          {/* Image upload (optional) */}
          <div>
            <label className={labelClass}>Image (optional)</label>
            {imagePreview ? (
              <div className="relative inline-block">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={imagePreview}
                  alt="Preview"
                  className="h-32 w-auto rounded-lg border border-gray-200 object-cover"
                />
                <button
                  type="button"
                  onClick={removeImage}
                  className="absolute -right-2 -top-2 flex h-6 w-6 items-center justify-center rounded-full bg-red-500 text-white text-xs hover:bg-red-600 transition-colors"
                >
                  ✕
                </button>
              </div>
            ) : (
              <label className="flex cursor-pointer items-center gap-2 rounded-lg border-2 border-dashed border-gray-300 px-4 py-3 text-sm text-gray-500 hover:border-[#1a3f8a] hover:text-[#1a3f8a] transition-colors">
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.409a2.25 2.25 0 013.182 0l2.909 2.909M3.75 21h16.5A2.25 2.25 0 0022.5 18.75V5.25A2.25 2.25 0 0020.25 3H3.75A2.25 2.25 0 001.5 5.25v13.5A2.25 2.25 0 003.75 21z" />
                </svg>
                Upload image (max 20 MB)
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={handleImageChange}
                  className="hidden"
                />
              </label>
            )}
          </div>

          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 px-4 py-2.5 border border-gray-300 rounded-xl text-sm text-gray-700 hover:bg-gray-50 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="flex-1 px-4 py-2.5 bg-[#1a3f8a] text-white rounded-xl text-sm font-medium hover:bg-blue-900 disabled:opacity-50 transition-colors"
            >
              {saving ? "Creating…" : `Create ${tl.class}`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── Interest list (priority window signups) ──────────────────────────────────
//
// Mirrors the SAFE_COLUMNS allowlist in src/app/api/admin/interest/[intakeId]/
// route.ts — never token_hash, never superseded_token_hash. superseded_expires_at
// is what the "previous link is still live" warning below is built from.

interface InterestEntry {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  token_prefix: string;
  created_at: string;
  last_link_attempt_at: string | null;
  last_link_sent_at: string | null;
  invited_at: string | null;
  first_used_at: string | null;
  first_converted_enrollment_id: string | null;
  revoked_at: string | null;
  superseded_expires_at: string | null;
  /** Answers to the event's custom fields, keyed by field_key. */
  form_data: Record<string, string> | null;
}

/** A custom field the interest form asked — the list route's `fields`. */
interface InterestField {
  field_key: string;
  field_label: string;
  field_type: string;
}

/** One row the run could not deliver to — matches FailedRow in the invite route. */
interface InviteFailure {
  id: string;
  email: string;
  reason: string;
}

/**
 * Matches the invite route's response shape exactly — see
 * src/app/api/admin/interest/[intakeId]/invite/route.ts.
 *
 * `stop_reason` is non-null in two distinct cases and they need different
 * organiser reactions: "SEND_FAILURES" (three sends in a row failed — the
 * mail provider is probably down, wait and retry) and "STAMP_FAILED" (a send
 * succeeded but the row could not be marked invited, so it is still eligible
 * and resuming will email that person again — the organiser should review
 * `failures` before continuing).
 */
interface InviteRunResult {
  sent: number;
  failed: number;
  failures: InviteFailure[];
  skipped: number;
  remaining: number;
  stopped_early: boolean;
  stop_reason: "SEND_FAILURES" | "STAMP_FAILED" | null;
}

/** Grace window on the previous token is still live — a rotation now would cut it short. */
function hasLiveGrace(entry: InterestEntry): boolean {
  return !!entry.superseded_expires_at && Date.parse(entry.superseded_expires_at) > Date.now();
}

function InterestRowSkeleton() {
  return (
    <tr>
      <td className="px-5 py-4"><Pulse className="h-4 w-28" /></td>
      <td className="px-5 py-4"><Pulse className="h-4 w-36" /></td>
      <td className="px-5 py-4"><Pulse className="h-4 w-20" /></td>
      <td className="px-5 py-4"><Pulse className="h-4 w-20" /></td>
      <td className="px-5 py-4"><Pulse className="h-4 w-16" /></td>
      <td className="px-5 py-4"><Pulse className="h-4 w-16" /></td>
      <td className="px-5 py-4"><Pulse className="h-4 w-12" /></td>
      <td className="px-5 py-4"><Pulse className="h-8 w-24 rounded-lg" /></td>
    </tr>
  );
}

// ── Intake Detail Page ────────────────────────────────────────────────────────

export default function IntakeDetailPage({
  params,
}: {
  params: { id: string };
}) {
  if (params.id === "new") redirect("/admin/intakes/new");

  const toast = useToast();
  const tl = useTenantLabels();
  const role = useRole();
  const isOwner = role === "owner";
  const [intake, setIntake] = useState<Intake | null>(null);
  const [classes, setClasses] = useState<Class[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editingClass, setEditingClass] = useState<Class | null>(null);
  const [addingClasses, setAddingClasses] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmAddAll, setConfirmAddAll] = useState(false);
  const [showAddCustom, setShowAddCustom] = useState(false);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [editingIntake, setEditingIntake] = useState(false);
  const [editName, setEditName] = useState("");
  const [editYear, setEditYear] = useState(new Date().getFullYear());
  const [editPriorityOpenAt, setEditPriorityOpenAt] = useState("");
  const [editOrganiserTerms, setEditOrganiserTerms] = useState("");
  const [editEmailTerms, setEditEmailTerms] = useState("");
  const [editFontCssUrl, setEditFontCssUrl] = useState("");
  const [editFontFamily, setEditFontFamily] = useState("");
  const [editTicketProtection, setEditTicketProtection] = useState(false);
  const [editQrFormat, setEditQrFormat] = useState<TicketQrFormat>("uuid");
  // From GET /api/intakes/[id]. Missing (an older server) counts as true, so
  // the switch is disabled rather than offered; the database decides anyway.
  const [hasOrders, setHasOrders] = useState(true);
  const [savingIntake, setSavingIntake] = useState(false);

  // ── Channel management (language_school only) ─────────────────────────────
  const isLanguageSchool = tl.orgType === "language_school";
  const [channelMap, setChannelMap] = useState<Record<string, ClassChannel>>({});
  const [tgConnected, setTgConnected] = useState(false);
  const [linkingChannel, setLinkingChannel] = useState<Class | null>(null);
  const [channelIdInput, setChannelIdInput] = useState("");
  const [channelSaving, setChannelSaving] = useState(false);

  // ── Interest list / priority window (hidden for language_school) ──────────
  //
  // The API routes under /api/admin/interest are deliberately NOT gated by
  // org_type — every route scopes to the caller's own tenant, so a school
  // owner would just see their own empty list. This is a UI-only gate, so
  // that offering the feature to schools later is a UI change, not an API one.
  const showInterest = tl.orgType !== "language_school";
  const [interest, setInterest] = useState<InterestEntry[]>([]);
  const [interestFields, setInterestFields] = useState<InterestField[]>([]);
  const [interestLoading, setInterestLoading] = useState(true);
  const [interestError, setInterestError] = useState<string | null>(null);
  const [sendingInvites, setSendingInvites] = useState(false);
  const [inviteSummary, setInviteSummary] = useState<InviteRunResult | null>(null);
  const [actingEntryId, setActingEntryId] = useState<string | null>(null);
  const [confirmResendEntry, setConfirmResendEntry] = useState<InterestEntry | null>(null);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const fetches: Promise<Response>[] = [
        fetch(`/api/intakes/${params.id}`),
        fetch(`/api/intakes/${params.id}/classes`),
      ];
      // Fetch channels + telegram status for language schools
      if (isLanguageSchool) {
        fetches.push(
          fetch(`/api/admin/channels?intake_id=${params.id}`),
          fetch("/api/telegram/settings"),
        );
      }
      const results = await Promise.all(fetches);
      const [iRes, cRes] = results;
      if (!iRes.ok) throw new Error(`Failed to fetch intake (${iRes.status})`);
      if (!cRes.ok) throw new Error(`Failed to fetch classes (${cRes.status})`);
      const [intakeData, classesData] = await Promise.all([iRes.json(), cRes.json()]);
      setIntake(intakeData as Intake);
      setHasOrders((intakeData as { has_orders?: unknown }).has_orders !== false);
      setClasses(classesData as Class[]);

      if (isLanguageSchool && results[2] && results[3]) {
        if (results[2].ok) {
          const channelData = await results[2].json();
          const map: Record<string, ClassChannel> = {};
          for (const ch of channelData.channels ?? []) {
            map[ch.class_id] = ch as ClassChannel;
          }
          setChannelMap(map);
        }
        if (results[3].ok) {
          const tgData = await results[3].json();
          setTgConnected(telegramBotIsReady(tgData));
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load data.");
    } finally {
      setLoading(false);
    }
  }, [params.id, isLanguageSchool]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // ── Interest list ────────────────────────────────────────────────────────────

  const fetchInterest = useCallback(async () => {
    if (!showInterest) { setInterestLoading(false); return; }
    setInterestLoading(true);
    setInterestError(null);
    try {
      const res = await fetch(`/api/admin/interest/${params.id}`);
      if (!res.ok) throw new Error(`Failed to fetch interest list (${res.status})`);
      const data = await res.json();
      setInterest((data.entries ?? []) as InterestEntry[]);
      setInterestFields((data.fields ?? []) as InterestField[]);
    } catch (err) {
      setInterestError(err instanceof Error ? err.message : "Failed to load interest list.");
    } finally {
      setInterestLoading(false);
    }
  }, [params.id, showInterest]);

  useEffect(() => {
    fetchInterest();
  }, [fetchInterest]);

  // Shared by the per-row Revoke button and the invite-failures list below —
  // both revoke by id and only differ in what label the toast uses.
  async function revokeById(id: string, label: string) {
    setActingEntryId(id);
    try {
      const res = await fetch(`/api/admin/interest/entry/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "revoke" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message ?? data.error ?? "Failed to revoke access.");
      const updated = data.entry as InterestEntry | null;
      if (updated) {
        setInterest((prev) => prev.map((e) => (e.id === id ? updated : e)));
      }
      toast.success(`Access revoked for ${label}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to revoke access.");
    } finally {
      setActingEntryId(null);
    }
  }

  async function handleRevoke(entry: InterestEntry) {
    await revokeById(entry.id, entry.name);
  }

  // The invite route retries oldest-first, so a permanently undeliverable
  // address sits at the head of the queue and blocks every row behind it
  // until it is corrected or revoked — this is how the organiser unblocks it
  // directly from the failures list without hunting for the row in the table.
  async function handleRevokeFailure(failure: InviteFailure) {
    await revokeById(failure.id, failure.email);
  }

  // Rotating while the previous token's grace window is still live shortens a
  // grace period someone was promised — warn before doing it. See
  // hasLiveGrace() and superseded_expires_at on the entry.
  function requestResend(entry: InterestEntry) {
    if (hasLiveGrace(entry)) {
      setConfirmResendEntry(entry);
    } else {
      handleResend(entry);
    }
  }

  async function handleResend(entry: InterestEntry) {
    setConfirmResendEntry(null);
    setActingEntryId(entry.id);
    try {
      const res = await fetch(`/api/admin/interest/entry/${entry.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "resend" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message ?? data.error ?? "Failed to resend the link.");
      const updated = data.entry as InterestEntry | null;
      if (updated) {
        setInterest((prev) => prev.map((e) => (e.id === entry.id ? updated : e)));
      }
      toast.success(`Link resent to ${entry.name}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to resend the link.");
    } finally {
      setActingEntryId(null);
    }
  }

  // Drains the invite queue by repeatedly calling the invite endpoint (each
  // call handles one 25-row chunk).
  //
  // The loop stops when `sent === 0` OR when `stop_reason` is non-null — not
  // merely when `remaining` reaches 0, and NOT on the counts alone even when
  // `sent > 0`. `remaining` counts rows that just failed, so during a
  // mail-provider outage it never decreases and looping on it would never
  // end. And a row can be delivered to and still remain eligible: if the
  // invite route sends the mail but then fails to stamp `invited_at`, the row
  // keeps invited_at NULL, so `sent > 0 && remaining > 0` both hold forever —
  // continuing on the counts alone would rotate and re-email that same person
  // on every subsequent call. `stop_reason` is the route's own signal that
  // continuing is unsafe regardless of what sent/remaining say; see the "drain
  // contract" comment atop src/app/api/admin/interest/[intakeId]/invite/route.ts.
  async function handleSendInvites() {
    if (!intake?.priority_open_at) {
      toast.error("Schedule the priority window before sending invitations.");
      return;
    }
    setSendingInvites(true);
    const totals: InviteRunResult = {
      sent: 0,
      failed: 0,
      failures: [],
      skipped: 0,
      remaining: 0,
      stopped_early: false,
      stop_reason: null,
    };
    try {
      let keepGoing = true;
      while (keepGoing) {
        const res = await fetch(`/api/admin/interest/${params.id}/invite`, { method: "POST" });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message ?? data.error ?? "Failed to send invitations.");
        const chunk = data as InviteRunResult;
        totals.sent += chunk.sent;
        totals.failed += chunk.failed;
        totals.failures = [...totals.failures, ...(chunk.failures ?? [])];
        totals.skipped += chunk.skipped;
        totals.remaining = chunk.remaining;
        totals.stopped_early = chunk.stopped_early;
        totals.stop_reason = chunk.stop_reason;
        setInviteSummary({ ...totals });
        keepGoing = chunk.sent > 0 && chunk.remaining > 0 && !chunk.stop_reason;
      }
      if (totals.sent > 0) toast.success(`${totals.sent} invitation(s) sent.`);
      if (totals.stop_reason === "STAMP_FAILED") {
        // The more serious of the two: mail already went out for this row, but
        // it is still marked not-yet-invited, so pressing the button again
        // will email that person a second time. Say so plainly rather than
        // letting the organiser discover it as a duplicate complaint.
        toast.error(
          "Mail was delivered but not recorded for one recipient — resuming will email them again. Review the failed address below first.",
        );
      } else if (totals.stop_reason === "SEND_FAILURES") {
        toast.error("Stopped after repeated send failures — the mail provider may be down. Try again later.");
      } else if (totals.sent === 0 && totals.remaining === 0 && totals.failed === 0) {
        toast.info("Everyone on the list has already been invited.");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to send invitations.");
    } finally {
      setSendingInvites(false);
      fetchInterest();
    }
  }

  // ── Channel link/unlink ─────────────────────────────────────────────────────

  async function handleLinkChannel() {
    if (!linkingChannel || !channelIdInput.trim()) return;
    setChannelSaving(true);
    try {
      const res = await fetch("/api/admin/channels", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          class_id: linkingChannel.id,
          intake_id: params.id,
          telegram_channel_id: channelIdInput.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `${res.status}`);
      setChannelMap((prev) => ({ ...prev, [linkingChannel.id]: data.channel as ClassChannel }));
      setLinkingChannel(null);
      setChannelIdInput("");
      toast.success(data.message ?? "Channel linked!");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to link channel.");
    } finally {
      setChannelSaving(false);
    }
  }

  async function handleUnlinkChannel(classId: string) {
    const ch = channelMap[classId];
    if (!ch) return;
    try {
      const res = await fetch(`/api/admin/channels/${ch.id}`, { method: "DELETE" });
      if (!res.ok) throw new Error(`${res.status}`);
      setChannelMap((prev) => {
        const next = { ...prev };
        delete next[classId];
        return next;
      });
      toast.success("Channel unlinked.");
    } catch {
      toast.error("Failed to unlink channel.");
    }
  }

  // ── Add All 5 Classes ───────────────────────────────────────────────────────

  async function handleAddAllClasses() {
    setAddingClasses(true);
    setConfirmAddAll(false);
    const results = await Promise.allSettled(
      JLPT_LEVELS.map((level) =>
        fetch(`/api/intakes/${params.id}/classes`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            level,
            fee_amount: DEFAULT_FEES[level],
            seat_total: 30,
            status: "draft",
          }),
        }).then(async (r) => {
          if (r.status === 409) return { skipped: true, level };
          if (!r.ok) throw new Error(`${level}: ${r.status}`);
          return { skipped: false, level };
        }),
      ),
    );

    const created = results.filter(
      (r) => r.status === "fulfilled" && !r.value.skipped,
    ).length;
    const skipped = results.filter(
      (r) => r.status === "fulfilled" && r.value.skipped,
    ).length;
    const failed  = results.filter((r) => r.status === "rejected").length;

    if (failed > 0) {
      toast.error(`${failed} class(es) failed to create.`);
    } else if (skipped > 0 && created === 0) {
      toast.info("All classes already exist.");
    } else if (skipped > 0) {
      toast.success(`${created} class(es) created. ${skipped} already existed.`);
    } else {
      toast.success("All 5 classes created with default fees and 30 seats each.");
    }

    await fetchData();
    setAddingClasses(false);
  }

  // ── Copy Enrollment Link ────────────────────────────────────────────────────

  async function handleCopyLink() {
    if (!intake) return;
    const slug = intakeToSlug(intake);
    const url = `${window.location.origin}/enroll/${slug}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      toast.success("Enrollment link copied!");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Failed to copy. Try manually: " + url);
    }
  }

  async function handleCopyClassLink(level: string) {
    if (!intake) return;
    const slug = intakeToSlug(intake);
    const url = `${window.location.origin}/enroll/${slug}?level=${level}`;
    try {
      await navigator.clipboard.writeText(url);
      toast.success(`${level} enrollment link copied!`);
    } catch {
      toast.error("Failed to copy. Try manually: " + url);
    }
  }

  // ── Change Intake Status ────────────────────────────────────────────────────

  async function handleStatusChange(newStatus: IntakeStatus) {
    setUpdatingStatus(true);
    setConfirmOpen(false);
    try {
      const res = await fetch(`/api/intakes/${params.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus }),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message ?? err.error ?? "Failed to update status.");
      }
      const updated = (await res.json()) as Intake;
      setIntake(updated);
      toast.success(`Status changed to "${newStatus}".`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update status.");
    } finally {
      setUpdatingStatus(false);
    }
  }

  function requestStatusChange(newStatus: IntakeStatus) {
    if (newStatus === "open") {
      setConfirmOpen(true);
    } else {
      handleStatusChange(newStatus);
    }
  }

  // ── Edit Intake ─────────────────────────────────────────────────────────────

  function openEditIntake() {
    if (!intake) return;
    setEditName(intake.name);
    setEditYear(intake.year);
    setEditPriorityOpenAt(toDatetimeLocal(intake.priority_open_at));
    setEditOrganiserTerms(intake.organiser_terms ?? "");
    setEditEmailTerms(intake.email_terms ?? "");
    setEditFontCssUrl(intake.font_css_url ?? "");
    setEditFontFamily(intake.font_family ?? "");
    setEditTicketProtection(intake.ticket_protection === true);
    setEditQrFormat(savedQrFormat(intake));
    setEditingIntake(true);
  }

  // Account-bound tickets need the signed QR (intakes_ticket_protection_needs_jwt).
  // Switching protection off leaves the format as chosen; the organiser can move
  // it back to the ticket id themselves.
  function handleTicketProtectionChange(value: boolean) {
    setEditTicketProtection(value);
    if (value) setEditQrFormat("jwt");
  }

  async function handleSaveIntake(e: React.FormEvent) {
    e.preventDefault();
    if (!editName.trim()) { toast.error("Name is required."); return; }
    if (!editYear || editYear < 2020 || editYear > 2100) { toast.error("Year must be between 2020 and 2100."); return; }
    setSavingIntake(true);
    try {
      // organiser_terms is always sent: blank clears it (the server trims and
      // stores empty as null), so an organiser can remove their rules.
      const payload: Record<string, unknown> = {
        name: editName.trim(),
        year: editYear,
        organiser_terms: editOrganiserTerms,
      };
      // Only sent when edited, so this page keeps saving other changes if the
      // code reaches a database that does not have the column yet.
      if (editEmailTerms !== (intake?.email_terms ?? "")) {
        payload.email_terms = editEmailTerms;
      }
      // Only sent when the interest surface is shown — a language-school
      // tenant never renders this field, so it must never send a value
      // (including a clearing null) for one.
      if (showInterest) {
        payload.priority_open_at = fromDatetimeLocal(editPriorityOpenAt);
        // Same gate: only event templates use a custom font. Blank in both
        // clears it; the server validates the pair (see @/lib/eventFont).
        payload.font_css_url = editFontCssUrl;
        payload.font_family = editFontFamily;
        // Only sent when switched: the database refuses any change once the
        // event has orders (409, shown as the toast below).
        if (editTicketProtection !== (intake?.ticket_protection === true)) {
          payload.ticket_protection = editTicketProtection;
        }
        // Same rule: only sent when changed. Turning protection on moves the
        // choice to the signed code (see handleTicketProtectionChange).
        if (editQrFormat !== savedQrFormat(intake)) {
          payload.ticket_qr_format = editQrFormat;
        }
      }
      const res = await fetch(`/api/intakes/${params.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await res.json();
        // Surfaces the trigger's readable message (e.g. the priority window
        // opening later than a tier's sale time) rather than a generic failure.
        throw new Error(err.message ?? err.error ?? "Failed to update.");
      }
      const updated = (await res.json()) as Intake;
      setIntake(updated);
      setEditingIntake(false);
      toast.success(`${tl.intake} updated.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update.");
    } finally {
      setSavingIntake(false);
    }
  }

  // ── Error state ─────────────────────────────────────────────────────────────
  if (!loading && error) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center gap-4 p-8">
        <p className="text-gray-500 text-sm">{error}</p>
        <div className="flex gap-3">
          <Link
            href="/admin/intakes"
            className="px-4 py-2 border border-gray-300 text-gray-700 rounded-lg text-sm hover:bg-gray-50 transition-colors"
          >
            ← Back to Intakes
          </Link>
          <button
            onClick={fetchData}
            className="px-4 py-2 bg-[#1a3f8a] text-white rounded-lg text-sm"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  const allDefaultsExist = JLPT_LEVELS.every((l) => classes.some((c) => c.level === l));

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <div className="min-h-screen bg-[#f0f4ff] px-6 py-8 lg:px-8">

      {/* Breadcrumb */}
      <div className="flex items-center gap-2 text-sm text-gray-400 mb-6">
        <Link href="/admin/intakes" className="hover:text-[#1a3f8a] transition-colors">
          {tl.intake}s
        </Link>
        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
        </svg>
        <span className="text-gray-600 font-medium">
          {loading ? "…" : (intake?.name ?? tl.intake)}
        </span>
      </div>

      {/* Intake header card */}
      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm px-6 py-5 mb-6">
        {loading ? (
          <div className="flex items-center justify-between">
            <div className="space-y-2">
              <Pulse className="h-6 w-56" />
              <Pulse className="h-4 w-20 rounded-full" />
            </div>
            <div className="flex gap-2">
              <Pulse className="h-9 w-36 rounded-xl" />
              <Pulse className="h-9 w-32 rounded-xl" />
            </div>
          </div>
        ) : intake ? (
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-center gap-3">
              <div
                className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0 text-white font-bold text-lg"
                style={{ backgroundColor: "#1a3f8a" }}
              >
                {intake.name.charAt(0)}
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h1 className="text-xl font-bold text-gray-900 leading-tight">
                    {intake.name}
                  </h1>
                  {isOwner && (
                    <button
                      onClick={openEditIntake}
                      title={`Edit ${tl.intake}`}
                      className="p-1 rounded-md text-gray-400 hover:text-[#1a3f8a] hover:bg-blue-50 transition-colors"
                    >
                      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0115.75 21H5.25A2.25 2.25 0 013 18.75V8.25A2.25 2.25 0 015.25 6H10" />
                      </svg>
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-2 mt-1">
                  <StatusBadge status={intake.status} />
                  {isOwner && <select
                    value={intake.status}
                    onChange={(e) => requestStatusChange(e.target.value as IntakeStatus)}
                    disabled={updatingStatus}
                    className={`text-xs font-medium rounded-lg border px-2 py-1 bg-white focus:outline-none focus:ring-2 focus:ring-[#1a3f8a] focus:border-transparent transition-colors disabled:opacity-50 ${
                      intake.status === "open"
                        ? "border-emerald-300 text-emerald-700"
                        : intake.status === "closed"
                          ? "border-red-300 text-red-600"
                          : "border-gray-300 text-gray-600"
                    }`}
                  >
                    <option value="draft">Draft</option>
                    <option value="open">Open</option>
                    <option value="closed">Closed</option>
                  </select>}
                  <span className="text-xs text-gray-400">·</span>
                  <span className="text-xs text-gray-500">{intake.year}</span>
                  <span className="text-xs text-gray-400">·</span>
                  <span className="text-xs text-gray-500">
                    {classes.length} {tl.class.toLowerCase()}{classes.length !== 1 ? "s" : ""} configured
                  </span>
                </div>
              </div>
            </div>

            {/* Action buttons */}
            <div className="flex flex-wrap items-center gap-2">
              {/* Copy Enrollment Link */}
              <button
                onClick={handleCopyLink}
                className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium border transition-all ${
                  copied
                    ? "bg-[#1a6b3c] border-[#1a6b3c] text-white"
                    : "bg-white border-gray-300 text-gray-700 hover:border-[#0891b2] hover:text-[#0891b2]"
                }`}
              >
                {copied ? (
                  <>
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                    </svg>
                    Copied!
                  </>
                ) : (
                  <>
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M13.19 8.688a4.5 4.5 0 011.242 7.244l-4.5 4.5a4.5 4.5 0 01-6.364-6.364l1.757-1.757m13.35-.622l1.757-1.757a4.5 4.5 0 00-6.364-6.364l-4.5 4.5a4.5 4.5 0 001.242 7.244" />
                    </svg>
                    Copy Enrollment Link
                  </>
                )}
              </button>

              {/* Add Default Classes (N5–N1) — language_school only, owner only */}
              {isOwner && tl.orgType === "language_school" && !allDefaultsExist && (
                <button
                  onClick={() => setConfirmAddAll(true)}
                  disabled={addingClasses}
                  className="flex items-center gap-2 px-4 py-2 bg-[#1a3f8a] text-white rounded-xl text-sm font-medium hover:bg-blue-900 disabled:opacity-60 transition-colors shadow-sm"
                >
                  {addingClasses ? (
                    <>
                      <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                      </svg>
                      Adding Classes…
                    </>
                  ) : (
                    <>
                      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
                      </svg>
                      Add Default Classes (N5–N1)
                    </>
                  )}
                </button>
              )}

              {/* Add Custom Class — owner only */}
              {isOwner && (
                <button
                  onClick={() => setShowAddCustom(true)}
                  className="flex items-center gap-2 px-4 py-2 border border-gray-300 text-gray-700 rounded-xl text-sm font-medium hover:border-[#1a3f8a] hover:text-[#1a3f8a] transition-colors"
                >
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
                  </svg>
                  + Add Custom {tl.class}
                </button>
              )}
            </div>
          </div>
        ) : null}

        {/* Enrollment link hint */}
        {intake && (
          <div className="mt-4 pt-4 border-t border-gray-100 flex items-center gap-2">
            <svg className="w-3.5 h-3.5 text-gray-400 shrink-0" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M11.25 11.25l.041-.02a.75.75 0 011.063.852l-.708 2.836a.75.75 0 001.063.853l.041-.021M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-9-3.75h.008v.008H12V8.25z" />
            </svg>
            <p className="text-xs text-gray-400">
              Public enrollment URL:{" "}
              <code className="font-mono text-[#0891b2]">
                {typeof window !== "undefined" ? window.location.origin : ""}/enroll/{intakeToSlug(intake)}
              </code>
              {intake.status !== "open" && (
                <span className="ml-1.5 text-amber-600">(only works when intake is Open)</span>
              )}
            </p>
          </div>
        )}
      </div>

      {/* Classes table */}
      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-100">
          <h2 className="text-sm font-bold text-gray-700 uppercase tracking-wider">
            {tl.class}s
          </h2>
          <p className="text-xs text-gray-400 font-myanmar mt-0.5">
            {classes.length > 0
              ? classes.map((c) => c.level).join(" · ")
              : `No ${tl.class.toLowerCase()}s yet`}
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[700px] text-sm">
            <thead>
              <tr className="bg-gray-50 border-b border-gray-100 text-left">
                <th className="px-5 py-3.5 text-xs font-semibold text-gray-500 uppercase tracking-wider">{tl.class}</th>
                {tl.orgType !== "event" && (
                  <th className="px-5 py-3.5 text-xs font-semibold text-gray-500 uppercase tracking-wider">Mode</th>
                )}
                <th className="px-5 py-3.5 text-xs font-semibold text-gray-500 uppercase tracking-wider">{tl.fee}</th>
                <th className="px-5 py-3.5 text-xs font-semibold text-gray-500 uppercase tracking-wider">{tl.seat}s</th>
                <th className="px-5 py-3.5 text-xs font-semibold text-gray-500 uppercase tracking-wider">Enrollment Window</th>
                <th className="px-5 py-3.5 text-xs font-semibold text-gray-500 uppercase tracking-wider">Status</th>
                {isLanguageSchool && tgConnected && (
                  <th className="px-5 py-3.5 text-xs font-semibold text-gray-500 uppercase tracking-wider">Channel</th>
                )}
                <th className="px-5 py-3.5 text-xs font-semibold text-gray-500 uppercase tracking-wider">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading ? (
                Array.from({ length: 3 }).map((_, i) => <ClassRowSkeleton key={i} />)
              ) : classes.length === 0 ? (
                <tr>
                  <td colSpan={tl.orgType === "event" ? 6 : (isLanguageSchool && tgConnected ? 8 : 7)} className="px-5 py-12 text-center text-sm text-gray-400">
                    No {tl.class.toLowerCase()}s yet.{" "}
                    {tl.orgType === "language_school"
                      ? <>Use &ldquo;Add Default Classes (N5–N1)&rdquo; or &ldquo;+ Add Custom {tl.class}&rdquo; to get started.</>
                      : <>Use &ldquo;+ Add Custom {tl.class}&rdquo; to get started.</>}
                  </td>
                </tr>
              ) : (
                classes.map((cls) => {
                  const taken = cls.seat_total - cls.seat_remaining;
                  const hasWindow = cls.enrollment_open_at || cls.enrollment_close_at;
                  const color = LEVEL_COLORS[cls.level] ?? DEFAULT_LEVEL_COLOR;

                  return (
                    <tr
                      key={cls.id}
                      className="hover:bg-[#f0f4ff]/40 transition-colors"
                    >
                      {/* Level */}
                      <td className="px-5 py-4">
                        <span
                          className="inline-flex items-center justify-center min-w-[2.5rem] h-8 px-2 rounded-lg text-xs font-bold text-white"
                          style={{ backgroundColor: color }}
                        >
                          {cls.level}
                        </span>
                      </td>

                      {/* Mode — hidden for event org */}
                      {tl.orgType !== "event" && (
                        <td className="px-5 py-4">
                          <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                            (cls.mode ?? "offline") === "online"
                              ? "bg-blue-50 text-blue-700"
                              : "bg-emerald-50 text-emerald-700"
                          }`}>
                            {(cls.mode ?? "offline") === "online" ? "💻 Online" : "🏫 Offline"}
                          </span>
                        </td>
                      )}

                      {/* Fee */}
                      <td className="px-5 py-4 tabular-nums text-gray-700 font-medium">
                        {formatCurrencySimple(cls.fee_amount, tl.currency)}
                      </td>

                      {/* Seats */}
                      <td className={`px-5 py-4 tabular-nums ${seatColor(cls.seat_remaining, cls.seat_total)}`}>
                        {taken}
                        <span className="text-gray-300 mx-0.5">/</span>
                        {cls.seat_total}
                        {cls.seat_remaining === 0 && (
                          <span className="ml-1.5 text-xs">(Full)</span>
                        )}
                      </td>

                      {/* Enrollment Window */}
                      <td className="px-5 py-4 text-gray-500 text-xs">
                        {hasWindow ? (
                          <span>
                            {fmtDate(cls.enrollment_open_at)}
                            <span className="mx-1.5 text-gray-300">→</span>
                            {fmtDate(cls.enrollment_close_at)}
                          </span>
                        ) : (
                          <span className="text-gray-300 italic">Not set</span>
                        )}
                      </td>

                      {/* Status */}
                      <td className="px-5 py-4">
                        <StatusBadge status={cls.status} />
                      </td>

                      {/* Channel (language_school only) */}
                      {isLanguageSchool && tgConnected && (
                        <td className="px-5 py-4">
                          {channelMap[cls.id] ? (
                            <div className="flex items-center gap-1.5">
                              <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2.5 py-0.5 text-xs font-medium text-sky-700">
                                <svg className="w-3 h-3" viewBox="0 0 24 24" fill="currentColor">
                                  <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z"/>
                                </svg>
                                {channelMap[cls.id].telegram_channel_name ?? "Linked"}
                              </span>
                              {isOwner && (
                                <button
                                  onClick={() => handleUnlinkChannel(cls.id)}
                                  title="Unlink channel"
                                  className="p-1 text-gray-400 hover:text-red-500 transition-colors"
                                >
                                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                                  </svg>
                                </button>
                              )}
                            </div>
                          ) : isOwner ? (
                            <button
                              onClick={() => { setLinkingChannel(cls); setChannelIdInput(""); }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 border border-dashed border-sky-300 text-sky-600 text-xs font-medium rounded-lg hover:bg-sky-50 transition-colors"
                            >
                              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
                              </svg>
                              Link
                            </button>
                          ) : (
                            <span className="text-xs text-gray-300 italic">Not linked</span>
                          )}
                        </td>
                      )}

                      {/* Actions */}
                      <td className="px-5 py-4">
                        <div className="flex items-center gap-1.5">
                          {isOwner && (
                            <button
                              onClick={() => setEditingClass(cls)}
                              className="flex items-center gap-1.5 px-3 py-1.5 border border-gray-300 text-gray-600 text-xs font-medium rounded-lg hover:border-[#1a3f8a] hover:text-[#1a3f8a] transition-colors"
                            >
                              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0115.75 21H5.25A2.25 2.25 0 013 18.75V8.25A2.25 2.25 0 015.25 6H10" />
                              </svg>
                              Edit
                            </button>
                          )}
                          <button
                            onClick={() => handleCopyClassLink(cls.level)}
                            title={`Copy ${cls.level} enrollment link`}
                            className="flex items-center gap-1.5 px-3 py-1.5 border border-gray-300 text-gray-600 text-xs font-medium rounded-lg hover:border-[#0891b2] hover:text-[#0891b2] transition-colors"
                          >
                            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                              <path strokeLinecap="round" strokeLinejoin="round" d="M13.19 8.688a4.5 4.5 0 011.242 7.244l-4.5 4.5a4.5 4.5 0 01-6.364-6.364l1.757-1.757m13.35-.622l1.757-1.757a4.5 4.5 0 00-6.364-6.364l-4.5 4.5a4.5 4.5 0 001.242 7.244" />
                            </svg>
                            Link
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Priority interest list — hidden for language_school. The API routes
          are NOT gated by org_type (every route scopes to the caller's own
          tenant), so this is purely a UI decision. */}
      {showInterest && (
        <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden mt-6">
          <div className="px-6 py-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-gray-700 uppercase tracking-wider">
                Priority Interest List
              </h2>
              <p className="text-xs text-gray-400 font-myanmar mt-0.5">
                {mm(tl.orgType, "interestListSubtitle")}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-gray-500">
                {interestLoading ? "…" : `${interest.length} signed up`}
              </span>
              {isOwner && (
                <>
                  <a
                    href={`/api/admin/interest/${params.id}?format=csv`}
                    className="flex items-center gap-1.5 px-3 py-1.5 border border-gray-300 text-gray-600 text-xs font-medium rounded-lg hover:border-[#1a3f8a] hover:text-[#1a3f8a] transition-colors"
                  >
                    Export CSV
                  </a>
                  <button
                    onClick={handleSendInvites}
                    disabled={sendingInvites || !intake?.priority_open_at}
                    title={!intake?.priority_open_at ? "Schedule the priority window first." : undefined}
                    className="flex items-center gap-1.5 px-3 py-1.5 bg-[#1a3f8a] text-white text-xs font-medium rounded-lg hover:bg-blue-900 disabled:opacity-50 transition-colors"
                  >
                    {sendingInvites ? "Sending…" : "Send Invitations"}
                  </button>
                </>
              )}
            </div>
          </div>

          {/* priority window not scheduled */}
          {!interestLoading && intake && !intake.priority_open_at && (
            <div className="px-6 py-3 border-b border-gray-100 bg-amber-50 text-xs text-amber-700">
              The priority window has not been scheduled yet — edit the {tl.intake} above and set
              &ldquo;Priority Window Opens&rdquo; before sending invitations.
            </div>
          )}

          {/* Invite run summary — sent, failed, skipped, remaining, and stop_reason, all surfaced. */}
          {inviteSummary && (
            <div className="px-6 py-3 border-b border-gray-100 bg-blue-50/60 text-xs text-gray-700 space-y-2">
              <p>
                <span className="font-semibold text-[#1a6b3c]">{inviteSummary.sent}</span> sent
                <span className="text-gray-300"> · </span>
                <span className={inviteSummary.failed > 0 ? "font-semibold text-[#c0392b]" : ""}>
                  {inviteSummary.failed}
                </span>{" "}
                failed
                <span className="text-gray-300"> · </span>
                {inviteSummary.skipped} skipped
                <span className="text-gray-300"> · </span>
                {inviteSummary.remaining} remaining
              </p>

              {/* STAMP_FAILED: mail already went out for this row, but it is still
                  marked not-yet-invited — resuming re-emails that person. The more
                  serious of the two stop reasons, so it must not read like a
                  generic error. */}
              {inviteSummary.stop_reason === "STAMP_FAILED" && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[#c0392b]">
                  <p className="font-semibold">Mail delivered, but not recorded.</p>
                  <p className="mt-0.5">
                    A reminder was sent, but the system failed to record that it went out — that
                    row is still marked as not-yet-invited. Pressing &ldquo;Send
                    Invitations&rdquo; again will email that person a second time. Review the
                    address below — fix or revoke it — before resuming.
                  </p>
                </div>
              )}

              {/* SEND_FAILURES: three sends in a row failed, almost always a mail-provider outage. */}
              {inviteSummary.stop_reason === "SEND_FAILURES" && (
                <p className="text-amber-700">
                  Stopped after three consecutive send failures — this almost always means the
                  mail provider is down, not that these particular addresses are bad. Wait and
                  try again rather than resending immediately.
                </p>
              )}

              {/* The addresses that failed, named so the organiser can act. The
                  route retries oldest-first, so a permanently undeliverable
                  address here blocks everyone behind it in the queue until it
                  is fixed or revoked. */}
              {inviteSummary.failures.length > 0 && (
                <div className="rounded-lg border border-gray-200 bg-white px-3 py-2">
                  <p className="font-medium text-gray-600 mb-1">
                    {inviteSummary.failures.length} address
                    {inviteSummary.failures.length !== 1 ? "es" : ""} failed:
                  </p>
                  <ul className="space-y-1">
                    {inviteSummary.failures.map((f) => (
                      <li key={f.id} className="flex items-center justify-between gap-2">
                        <span>
                          <span className="font-mono text-gray-700">{f.email}</span>
                          <span className="text-gray-400"> — {f.reason}</span>
                        </span>
                        {isOwner && (
                          <button
                            onClick={() => handleRevokeFailure(f)}
                            disabled={actingEntryId === f.id}
                            className="shrink-0 px-2 py-0.5 border border-gray-300 text-gray-600 text-xs font-medium rounded-lg hover:border-[#c0392b] hover:text-[#c0392b] disabled:opacity-50 transition-colors"
                          >
                            {actingEntryId === f.id ? "…" : "Revoke"}
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-sm">
              <thead>
                <tr className="bg-gray-50 border-b border-gray-100 text-left">
                  <th className="px-5 py-3.5 text-xs font-semibold text-gray-500 uppercase tracking-wider">Name</th>
                  <th className="px-5 py-3.5 text-xs font-semibold text-gray-500 uppercase tracking-wider">Email</th>
                  <th className="px-5 py-3.5 text-xs font-semibold text-gray-500 uppercase tracking-wider">Signed Up</th>
                  <th className="px-5 py-3.5 text-xs font-semibold text-gray-500 uppercase tracking-wider">Last Link Sent</th>
                  <th className="px-5 py-3.5 text-xs font-semibold text-gray-500 uppercase tracking-wider">Invited</th>
                  <th className="px-5 py-3.5 text-xs font-semibold text-gray-500 uppercase tracking-wider">First Used</th>
                  <th className="px-5 py-3.5 text-xs font-semibold text-gray-500 uppercase tracking-wider">Converted</th>
                  <th className="px-5 py-3.5 text-xs font-semibold text-gray-500 uppercase tracking-wider">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {interestLoading ? (
                  Array.from({ length: 3 }).map((_, i) => <InterestRowSkeleton key={i} />)
                ) : interestError ? (
                  <tr>
                    <td colSpan={8} className="px-5 py-12 text-center text-sm text-gray-400">
                      {interestError}
                    </td>
                  </tr>
                ) : interest.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-5 py-12 text-center text-sm text-gray-400">
                      No signups yet.
                    </td>
                  </tr>
                ) : (
                  interest.map((entry) => {
                    const revoked = !!entry.revoked_at;
                    const liveGrace = hasLiveGrace(entry);
                    const busy = actingEntryId === entry.id;
                    return (
                      <tr key={entry.id} className="hover:bg-[#f0f4ff]/40 transition-colors">
                        <td className="px-5 py-4 text-gray-700 font-medium">
                          {entry.name}
                          {/* Custom-field answers. A ticked checkbox is stored as "true". */}
                          {interestFields.some((f) => entry.form_data?.[f.field_key]) && (
                            <dl className="mt-1 space-y-0.5 text-xs font-normal text-gray-500">
                              {interestFields.map((f) => {
                                const answer = entry.form_data?.[f.field_key];
                                if (!answer) return null;
                                return (
                                  <div key={f.field_key}>
                                    <dt className="inline text-gray-400">{f.field_label}: </dt>
                                    <dd className="inline">
                                      {f.field_type === "checkbox" && answer === "true" ? "Yes" : answer}
                                    </dd>
                                  </div>
                                );
                              })}
                            </dl>
                          )}
                        </td>
                        <td className="px-5 py-4 text-gray-500">{entry.email}</td>
                        <td className="px-5 py-4 text-gray-500 text-xs">{fmtDateTime(entry.created_at)}</td>
                        <td className="px-5 py-4 text-gray-500 text-xs">{fmtDateTime(entry.last_link_sent_at)}</td>
                        <td className="px-5 py-4 text-gray-500 text-xs">{fmtDateTime(entry.invited_at)}</td>
                        <td className="px-5 py-4 text-gray-500 text-xs">{fmtDateTime(entry.first_used_at)}</td>
                        <td className="px-5 py-4">
                          {entry.first_converted_enrollment_id ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
                              Converted
                            </span>
                          ) : (
                            <span className="text-xs text-gray-300">—</span>
                          )}
                        </td>
                        <td className="px-5 py-4">
                          {revoked ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-medium text-gray-500">
                              Revoked
                            </span>
                          ) : isOwner ? (
                            <div className="flex items-center gap-1.5">
                              <button
                                onClick={() => requestResend(entry)}
                                disabled={busy}
                                title={liveGrace ? "Previous link is still inside its grace window" : "Resend the link"}
                                className="flex items-center gap-1 px-2.5 py-1 border border-gray-300 text-gray-600 text-xs font-medium rounded-lg hover:border-[#0891b2] hover:text-[#0891b2] disabled:opacity-50 transition-colors"
                              >
                                {busy ? "…" : "Resend"}
                                {liveGrace && !busy && <span className="text-amber-500">⚠</span>}
                              </button>
                              <button
                                onClick={() => handleRevoke(entry)}
                                disabled={busy}
                                className="flex items-center gap-1 px-2.5 py-1 border border-gray-300 text-gray-600 text-xs font-medium rounded-lg hover:border-[#c0392b] hover:text-[#c0392b] disabled:opacity-50 transition-colors"
                              >
                                {busy ? "…" : "Revoke"}
                              </button>
                            </div>
                          ) : (
                            <span className="text-xs text-gray-300">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Edit class modal */}
      {editingClass && (
        <EditClassModal
          cls={editingClass}
          onClose={() => setEditingClass(null)}
          onSaved={(updated) => {
            setClasses((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
            setEditingClass(null);
          }}
          showEventFields={tl.orgType !== "language_school"}
        />
      )}

      {/* Confirm "Add Default Classes (N5–N1)" */}
      {confirmAddAll && (
        <ConfirmModal
          variant="success"
          title="Add Default Classes (N5–N1)?"
          message={`This will create N5, N4, N3, N2, N1 classes with default fees (300,000 – 500,000 ${tl.currency}) and 30 seats each. Any levels that already exist will be skipped.`}
          confirmLabel="Add Classes"
          onConfirm={handleAddAllClasses}
          onCancel={() => setConfirmAddAll(false)}
        />
      )}

      {/* Add Custom Class modal */}
      {showAddCustom && intake && (
        <AddCustomClassModal
          intakeId={params.id}
          tenantId={intake.tenant_id}
          onClose={() => setShowAddCustom(false)}
          onCreated={() => {
            setShowAddCustom(false);
            fetchData();
          }}
          showEventFields={tl.orgType !== "language_school"}
        />
      )}

      {/* Link Channel modal */}
      {linkingChannel && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="absolute inset-0 bg-black/50 backdrop-blur-sm"
            onClick={() => setLinkingChannel(null)}
            aria-hidden="true"
          />
          <div className="relative w-full max-w-md bg-white rounded-2xl shadow-xl p-6">
            <div className="flex items-center gap-3 mb-6">
              <div className="w-10 h-10 rounded-xl bg-[#0088cc] flex items-center justify-center text-white shrink-0">
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M13.19 8.688a4.5 4.5 0 011.242 7.244l-4.5 4.5a4.5 4.5 0 01-6.364-6.364l1.757-1.757m13.35-.622l1.757-1.757a4.5 4.5 0 00-6.364-6.364l-4.5 4.5a4.5 4.5 0 001.242 7.244" />
                </svg>
              </div>
              <div>
                <h2 className="text-lg font-bold text-gray-900">Link Telegram Channel</h2>
                <p className="text-xs text-gray-400 mt-0.5">
                  {linkingChannel.level} — {intake?.name} {intake?.year}
                </p>
              </div>
              <button
                onClick={() => setLinkingChannel(null)}
                className="ml-auto p-1.5 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 transition-colors"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <div className="space-y-4">
              <div className="rounded-xl bg-sky-50 px-4 py-3">
                <p className="text-xs text-sky-700">
                  <span className="font-medium">Before linking:</span> Add your bot as an
                  admin to the private channel with &ldquo;Invite Users via Link&rdquo;
                  permission, and enable &ldquo;Approve New Members&rdquo; in channel settings.
                </p>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">
                  Channel ID (numeric)
                </label>
                <input
                  type="text"
                  value={channelIdInput}
                  onChange={(e) => setChannelIdInput(e.target.value)}
                  placeholder="e.g. -1001234567890"
                  className="w-full border border-gray-300 rounded-xl px-4 py-2.5 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[#0088cc] focus:border-transparent"
                />
                <div className="mt-2 rounded-lg bg-gray-50 p-3 space-y-1.5">
                  <p className="text-xs font-medium text-gray-600">How to find Channel ID:</p>
                  <ol className="text-xs text-gray-500 list-decimal list-inside space-y-1">
                    <li>Open your private channel in Telegram</li>
                    <li>Forward any message to <span className="font-mono text-[#0088cc]">@RawDataBot</span></li>
                    <li>Copy the number that starts with <span className="font-mono">-100</span></li>
                  </ol>
                  <p className="text-xs text-red-400 mt-1">
                    Do NOT paste invite links (t.me/+xxx) — only numeric IDs work.
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  onClick={() => setLinkingChannel(null)}
                  className="px-4 py-2 text-sm font-medium text-gray-600 hover:bg-gray-100 rounded-xl transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={handleLinkChannel}
                  disabled={channelSaving || !channelIdInput.trim()}
                  className="px-4 py-2 text-sm font-medium text-white bg-[#0088cc] rounded-xl hover:bg-[#006daa] disabled:opacity-50 transition-colors"
                >
                  {channelSaving ? "Linking…" : "Link Channel"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Edit Intake modal */}
      {editingIntake && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="absolute inset-0 bg-black/50 backdrop-blur-sm"
            onClick={() => setEditingIntake(false)}
            aria-hidden="true"
          />
          <div className="relative w-full max-w-md bg-white rounded-2xl shadow-xl p-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center gap-3 mb-6">
              <div className="w-10 h-10 rounded-xl bg-[#1a3f8a] flex items-center justify-center text-white shrink-0">
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0115.75 21H5.25A2.25 2.25 0 013 18.75V8.25A2.25 2.25 0 015.25 6H10" />
                </svg>
              </div>
              <div>
                <h2 className="text-lg font-bold text-gray-900">Edit {tl.intake}</h2>
                <p className="text-xs text-gray-400 mt-0.5">Update name, year or event rules</p>
              </div>
              <button
                onClick={() => setEditingIntake(false)}
                className="ml-auto p-1.5 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 transition-colors"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <form onSubmit={handleSaveIntake} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">{tl.intake} Name</label>
                <input
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  required
                  className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#1a3f8a] focus:border-transparent"
                  autoFocus
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">Year</label>
                <input
                  type="number"
                  value={editYear}
                  onChange={(e) => setEditYear(Number(e.target.value))}
                  min={2020}
                  max={2100}
                  required
                  className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#1a3f8a] focus:border-transparent"
                />
              </div>

              {/* Priority window — hidden for language_school, same gate as the interest list below */}
              {showInterest && (
                <div className="border-t border-gray-100 pt-4">
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">
                    Priority Window Opens
                  </label>
                  <input
                    type="datetime-local"
                    value={editPriorityOpenAt}
                    onChange={(e) => setEditPriorityOpenAt(e.target.value)}
                    className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#1a3f8a] focus:border-transparent"
                  />
                  <p className="mt-1.5 text-xs text-gray-400">
                    People on the interest list get access from this moment. The general
                    public still gets access only at each {tl.class.toLowerCase()}&rsquo;s own
                    sale time. Leave blank to disable the priority window.
                  </p>
                  <p className="mt-0.5 text-xs text-gray-400 font-myanmar">
                    {mm(tl.orgType, "priorityWindowHelp")}
                  </p>
                </div>
              )}

              {/* Organiser rules — shown to buyers, who must accept them to order */}
              <div className="border-t border-gray-100 pt-4">
                <label className="block text-sm font-medium text-gray-700 mb-1.5">
                  Event Rules Shown to Buyers
                </label>
                <textarea
                  value={editOrganiserTerms}
                  onChange={(e) => setEditOrganiserTerms(e.target.value)}
                  maxLength={ORGANISER_TERMS_MAX}
                  rows={5}
                  placeholder="e.g. Ages 18+. Bags are searched at entry. No re-entry."
                  className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#1a3f8a] focus:border-transparent"
                />
                <p className="mt-1.5 text-xs text-gray-400">
                  Buyers see these above the agreement checkbox and must accept them to order.
                  Editing them asks anyone with the order page already open to reload.
                  Leave blank for none. {editOrganiserTerms.length}/{ORGANISER_TERMS_MAX}
                </p>
              </div>

              {/* Printed in the confirmation email only; never shown at checkout */}
              <div className="border-t border-gray-100 pt-4">
                <label className="block text-sm font-medium text-gray-700 mb-1.5">
                  Terms in the Confirmation Email
                </label>
                <textarea
                  value={editEmailTerms}
                  onChange={(e) => setEditEmailTerms(e.target.value)}
                  maxLength={EMAIL_TERMS_MAX}
                  rows={5}
                  placeholder="e.g. Non-Refundable: All ticket purchases are final."
                  className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#1a3f8a] focus:border-transparent"
                />
                <p className="mt-1.5 text-xs text-gray-400">
                  Printed as typed at the bottom of the email buyers get once their order is confirmed.
                  Buyers do not see or accept these at checkout. Emails already sent do not change.
                  Leave blank for none. {editEmailTerms.length}/{EMAIL_TERMS_MAX}
                </p>
              </div>

              {/* Custom web font — event templates only, same gate as the priority window */}
              {showInterest && (
                <div className="border-t border-gray-100 pt-4">
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">
                    Custom Font (Adobe Fonts)
                  </label>
                  <input
                    type="url"
                    value={editFontCssUrl}
                    onChange={(e) => setEditFontCssUrl(e.target.value)}
                    placeholder="https://use.typekit.net/abc1234.css"
                    className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[#1a3f8a] focus:border-transparent"
                  />
                  <input
                    type="text"
                    value={editFontFamily}
                    onChange={(e) => setEditFontFamily(e.target.value)}
                    placeholder="Font name, e.g. antique-olive-nord"
                    className="mt-2 w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[#1a3f8a] focus:border-transparent"
                  />
                  <p className="mt-1.5 text-xs text-gray-400">
                    Changes the font on this event&rsquo;s public page only. In Adobe Fonts, add the
                    font to a web project, then copy its link and the CSS font name shown there.
                    Myanmar text keeps its usual font. Leave both blank to use the template&rsquo;s fonts.
                  </p>
                </div>
              )}

              {/* Account-bound tickets — events only, same gate as the priority window */}
              {showInterest && (
                <div className="border-t border-gray-100 pt-4">
                  <AccountBoundToggle
                    checked={editTicketProtection}
                    hasOrders={hasOrders}
                    onChange={handleTicketProtectionChange}
                  />
                </div>
              )}

              {/* Ticket QR code — events only, same gate */}
              {showInterest && (
                <div className="border-t border-gray-100 pt-4">
                  <QrFormatSelect
                    value={editQrFormat}
                    hasOrders={hasOrders}
                    ticketProtection={editTicketProtection}
                    onChange={setEditQrFormat}
                  />
                </div>
              )}

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingIntake(false)}
                  className="flex-1 px-4 py-2.5 border border-gray-300 rounded-xl text-sm text-gray-700 hover:bg-gray-50 transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingIntake}
                  className="flex-1 px-4 py-2.5 bg-[#1a3f8a] text-white rounded-xl text-sm font-medium hover:bg-blue-900 disabled:opacity-50 transition-colors"
                >
                  {savingIntake ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Confirm opening intake */}
      {confirmOpen && (
        <ConfirmModal
          variant="success"
          title={`Open "${intake?.name}"?`}
          message={tl.orgType === "event"
            ? "This will make ticket sales live. Customers can start purchasing immediately."
            : "This will make the enrollment portal live. Students can start enrolling immediately."}
          confirmLabel={tl.orgType === "event" ? "Open Sales" : "Open Enrollment"}
          onConfirm={() => handleStatusChange("open")}
          onCancel={() => setConfirmOpen(false)}
        />
      )}

      {/* Confirm resend into a still-live grace window — a resend always
          rotates, and rotating again while the prior token is still valid
          shortens a grace period someone was promised. */}
      {confirmResendEntry && (
        <ConfirmModal
          variant="danger"
          title={`Resend to ${confirmResendEntry.name}?`}
          message={`Their previous link is still active until ${fmtDateTime(confirmResendEntry.superseded_expires_at)}. Resending rotates the link again, which cuts that grace period short — anyone still relying on the old link will lose access sooner than promised.`}
          confirmLabel="Resend Anyway"
          onConfirm={() => handleResend(confirmResendEntry)}
          onCancel={() => setConfirmResendEntry(null)}
        />
      )}
    </div>
  );
}

/** The event's saved QR format; an unreadable value is shown as the default. */
function savedQrFormat(intake: Intake | null): TicketQrFormat {
  const format = intake?.ticket_qr_format;
  return isTicketQrFormat(format) ? format : "uuid";
}
