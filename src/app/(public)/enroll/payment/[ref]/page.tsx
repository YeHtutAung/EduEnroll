"use client";

import { isLinkOnlyTier } from "@/lib/interest/priorityUnlock";
import { readableTextColor } from "@/lib/readableText";
import { useEffect, useState, useRef, useCallback } from "react";
import { useParams } from "next/navigation";
import QRCode from "qrcode";
import { verifyStripeReturn } from "@/lib/payments/verifyStripeReturn";
import { enrollmentStatusLabels, paymentPageCopy } from "@/lib/enrollment/orderWording";
import type { EnrollmentStatus } from "@/types/database";
import { formatCurrencySimple, formatAmount } from "@/lib/utils";
import QRPaymentModal from "@/components/payments/QRPaymentModal";
import PayNowQrSaveButton from "@/components/payments/PayNowQrSaveButton";
import ETicketEmailNotice from "@/components/payments/ETicketEmailNotice";
import OpenMyTickets from "@/components/enroll/OpenMyTickets";
import { accountTicketCountOf, orderTicketsMissing } from "@/lib/tickets/accountTickets";
import BrandHeader from "@/components/enrollment/BrandHeader";
import { OrderItemAmount } from "@/components/payments/OrderItemAmount";
import html2canvas from "html2canvas";
import { buildTicketPdf } from "@/lib/tickets/render/ticketPdf";
import { buildQrMap } from "@/lib/tickets/render/ticketPng";
import { successRedirectUrl } from "@/lib/enrollment/successRedirect";
import type { QrMap, TicketData, TicketRenderContext } from "@/lib/tickets/render/types";
import type { SponsorPlacements } from "@/types/database";
import { normaliseMmqrProvider, type MmqrProvider } from "@/lib/mmqrProvider";
import { jsPDF } from "jspdf";
import { changedAmounts } from "@/lib/payments/amountChanged";
import DiscountRow from "@/components/payments/DiscountRow";
import PromoCodeBox from "@/components/payments/PromoCodeBox";
// ─── Types ────────────────────────────────────────────────────────────────────

interface CartItem {
  class_level: string;
  quantity: number;
  fee_amount: number;
  subtotal: number;
  image_url?: string | null;
}

interface EnrollmentInfo {
  enrollment_ref: string;
  /**
   * From /api/public/status, so it arrives with `status` rather than from the
   * later intake fetch — reading the late copy would reintroduce exactly the
   * kind of unknown-state race the ticket gating exists to close.
   */
  org_type?: string | null;
  student_name_en: string;
  student_name_mm: string | null;
  class_id: string | null;
  class_level: string | null;
  fee_amount: number | null;
  unit_fee_amount?: number | null;
  fee_formatted: string | null;
  currency?: string;
  quantity: number;
  /** People admitted (quantity x pack_size); absent from older responses. */
  ticket_count?: number;
  intake_slug: string | null;
  status: string;
  status_label_en: string;
  status_label_mm: string;
  enrolled_at?: string;
  auto_cancel_minutes?: number;
  telegram_bot_username?: string | null;
  payment_mode?: "bank_transfer" | "mmqr" | "stripe" | "paypay" | "hitpay";
  mmqr_provider?: MmqrProvider;
  // Worked out by the server, from the saved price once payment has started.
  discount_amount: number;
  promo_code: string | null;
  promo_available?: boolean;
  price_locked?: boolean;
  platform_fee: number;
  total_amount: number;
  class_image_url?: string | null;
  items?: CartItem[] | null;
  payment?: {
    admin_note?: string | null;
    received_amount?: number | null;
    total_amount?: number | null;
    platform_fee?: number | null;
    remaining_amount?: number | null;
    status?: string | null;
  } | null;
}

/** What the next payment asks for: a part-paid order's balance, else the total. */
function amountDue(order: EnrollmentInfo): number {
  return (order.status === "partial_payment" && order.payment?.remaining_amount) || order.total_amount;
}

interface AvailableClass {
  id: string;
  level: string;
  fee_amount: number;
  fee_formatted: string;
  seat_remaining: number;
  status: string;
  image_url: string | null;
  enrollment_open_at?: string | null;
  enrollment_close_at?: string | null;
}

interface BankAccountInfo {
  bank_name: string;
  account_number: string;
  account_holder: string;
  qr_code_url: string | null;
}

// ─── Bank badge colors ───────────────────────────────────────────────────────

const BANK_COLORS: Record<string, string> = {
  KBZ:          "bg-green-100 text-green-800",
  AYA:          "bg-blue-100 text-blue-800",
  CB:           "bg-yellow-100 text-yellow-800",
  UAB:          "bg-purple-100 text-purple-800",
  Yoma:         "bg-orange-100 text-orange-800",
  "Wave Money": "bg-sky-100 text-sky-800",
  KPay:         "bg-green-100 text-green-800",
  "OK$":        "bg-orange-100 text-orange-800",
};

// ─── Copy button ─────────────────────────────────────────────────────────────

function CopyButton({
  text,
  size = "normal",
}: {
  text: string;
  size?: "normal" | "small";
}) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      const input = document.createElement("input");
      input.value = text;
      document.body.appendChild(input);
      input.select();
      document.execCommand("copy");
      document.body.removeChild(input);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  }

  const base =
    size === "small"
      ? "rounded px-2 py-1 text-xs font-medium transition-colors"
      : "rounded-lg px-4 py-2 text-sm font-semibold transition-colors";

  return (
    <button
      onClick={handleCopy}
      className={`${base} ${
        copied
          ? "bg-green-100 text-green-700"
          : "bg-white text-gray-600 hover:bg-gray-100 border border-gray-300"
      }`}
    >
      {copied ? (
        <span className="inline-flex items-center gap-1">
          <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
          {size === "small" ? "Copied!" : "Copied! / "}
          {size !== "small" && <span className="font-myanmar">ကူးယူပြီး</span>}
        </span>
      ) : (
        <span className="inline-flex items-center gap-1">
          <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path
              strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
              d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
            />
          </svg>
          Copy
        </span>
      )}
    </button>
  );
}

// ─── Telegram connect button (generates one-time token) ─────────────────────

function TelegramConnectButton({ enrollmentRef, classLevel }: { enrollmentRef: string; classLevel: string }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [deepLink, setDeepLink] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function fetchLink() {
      try {
        const res = await fetch("/api/public/telegram-link-token", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enrollment_ref: enrollmentRef }),
        });
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          setError(data.error || "Something went wrong.");
          return;
        }
        setDeepLink(data.deepLink);
      } catch {
        if (!cancelled) setError("Network error. Please try again.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    fetchLink();
    return () => { cancelled = true; };
  }, [enrollmentRef]);

  return (
    <div className="mb-8 rounded-xl border border-sky-200 bg-sky-50 p-4 text-center">
      <p className="mb-2 text-sm font-medium text-sky-900">
        To connect {classLevel} channel via Telegram
      </p>
      <p className="font-myanmar mb-3 text-xs text-sky-700">
        {classLevel} channel ကို Telegram မှတဆင့် ချိတ်ဆက်ရန်
      </p>
      {loading ? (
        <span className="inline-flex items-center gap-2 rounded-lg bg-[#0088cc] px-5 py-2.5 text-sm font-semibold text-white opacity-50">
          <svg className="h-5 w-5 animate-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="12" r="10" strokeOpacity="0.25" />
            <path d="M12 2a10 10 0 0 1 10 10" strokeLinecap="round" />
          </svg>
          Loading...
        </span>
      ) : deepLink ? (
        <a
          href={deepLink}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-2 rounded-lg bg-[#0088cc] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#006daa] transition-colors"
        >
          <svg className="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
            <path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z"/>
          </svg>
          Connect Telegram
        </a>
      ) : null}
      {error && (
        <p className="mt-2 text-xs text-red-600">{error}</p>
      )}
    </div>
  );
}

// ─── Loading skeleton ────────────────────────────────────────────────────────

function LoadingSkeleton() {
  return (
    <div className="mx-auto max-w-lg animate-pulse">
      <div className="mx-auto mb-6 h-16 w-16 rounded-full bg-gray-200" />
      <div className="mx-auto mb-4 h-7 w-64 rounded bg-gray-200" />
      <div className="mx-auto mb-8 h-5 w-48 rounded bg-gray-100" />
      <div className="mb-6 h-24 rounded-xl bg-gray-100" />
      <div className="mb-6 space-y-3">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="h-5 rounded bg-gray-100" />
        ))}
      </div>
      <div className="space-y-3">
        {[1, 2].map((i) => (
          <div key={i} className="h-20 rounded-xl bg-gray-100" />
        ))}
      </div>
    </div>
  );
}

// ─── Error page ──────────────────────────────────────────────────────────────

function ErrorPage({ message, orgType }: { message: string; orgType: string }) {
  const { notFoundTitle } = paymentPageCopy(orgType);

  return (
    <div className="flex flex-col items-center py-20 text-center">
      <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-red-50">
        <svg className="h-8 w-8 text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
            d="M12 9v2m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
        </svg>
      </div>
      <h2 className="mb-2 text-xl font-semibold text-gray-900">{notFoundTitle.en}</h2>
      <p className="font-myanmar text-gray-500">{notFoundTitle.mm}</p>
      <p className="mt-4 max-w-sm text-sm text-gray-500">{message}</p>
    </div>
  );
}

// ─── Upload section (multi-file) ─────────────────────────────────────────────

function UploadSection({
  enrollmentRef,
  onUploadSuccess,
  isPartialReUpload,
  orgType,
  amountDue,
  onAmountChanged,
}: {
  enrollmentRef: string;
  /** What the page tells the buyer to transfer. */
  amountDue: number;
  onAmountChanged: () => void;
  onUploadSuccess: () => void;
  isPartialReUpload?: boolean;
  orgType: string;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadingRef = useRef(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadError, setUploadError] = useState<{ en: string; mm: string } | null>(null);
  const [uploadDone, setUploadDone] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const [agreedNoRefund, setAgreedNoRefund] = useState(false);

  function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const newFiles = Array.from(e.target.files ?? []);
    if (newFiles.length === 0) return;
    setUploadError(null);

    const allFiles = [...selectedFiles, ...newFiles];

    // Validate total count
    if (allFiles.length > 5) {
      setUploadError({
        en: "Maximum 5 images allowed.",
        mm: "အများဆုံး ဓာတ်ပုံ ၅ ခုသာ တင်နိုင်ပါသည်။",
      });
      return;
    }

    // Validate each new file
    for (const file of newFiles) {
      if (!file.type.startsWith("image/")) {
        setUploadError({
          en: "Please select image files only.",
          mm: "ဓာတ်ပုံဖိုင်များသာ ရွေးချယ်ပါ။",
        });
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        setUploadError({
          en: "Each file must be smaller than 5 MB.",
          mm: "ဖိုင်တစ်ခုစီ ၅ MB ထက် မကြီးရပါ။",
        });
        return;
      }
    }

    setSelectedFiles(allFiles);

    // Create preview URLs
    previews.forEach((p) => URL.revokeObjectURL(p));
    setPreviews(allFiles.map((f) => URL.createObjectURL(f)));

    // Reset file input so the same file can be selected again
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  function removeFile(index: number) {
    const newFiles = selectedFiles.filter((_, i) => i !== index);
    setSelectedFiles(newFiles);
    URL.revokeObjectURL(previews[index]);
    setPreviews(newFiles.map((f) => URL.createObjectURL(f)));
  }

  async function handleUpload() {
    if (selectedFiles.length === 0 || uploadingRef.current) return;
    uploadingRef.current = true;
    setUploading(true);
    setUploadProgress(0);
    setUploadError(null);

    try {
      const formData = new FormData();
      formData.append("enrollment_ref", enrollmentRef);
      formData.append("expected_total", String(amountDue));
      for (const file of selectedFiles) {
        formData.append("proof_image", file);
      }

      const result = await new Promise<{ ok: boolean; body: Record<string, string> }>(
        (resolve, reject) => {
          const xhr = new XMLHttpRequest();

          xhr.upload.addEventListener("progress", (e) => {
            if (e.lengthComputable) {
              const pct = Math.round((e.loaded / e.total) * 100);
              setUploadProgress(pct);
            }
          });

          xhr.addEventListener("load", () => {
            let body = {};
            try { body = JSON.parse(xhr.responseText); } catch { /* empty */ }
            resolve({ ok: xhr.status >= 200 && xhr.status < 300, body: body as Record<string, string> });
          });

          xhr.addEventListener("error", () => reject(new Error("network")));
          xhr.addEventListener("abort", () => reject(new Error("aborted")));

          xhr.open("POST", "/api/public/payments/upload");
          xhr.send(formData);
        },
      );

      if (!result.ok) {
        // The chosen receipts stay selected; the buyer checks the new amount and
        // presses the button again.
        if (changedAmounts(result.body)) onAmountChanged();
        setUploadError({
          en: result.body.message || "Upload failed. Please try again.",
          mm: result.body.message_mm || "တင်သွင်းမှု မအောင်မြင်ပါ။ ထပ်မံကြိုးစားပါ။",
        });
        return;
      }

      setUploadProgress(100);
      setUploadDone(true);
      onUploadSuccess();
    } catch {
      setUploadError({
        en: "Network error. Please check your connection and try again.",
        mm: "ကွန်ရက်ချိတ်ဆက်မှု မအောင်မြင်ပါ။ ထပ်မံကြိုးစားပါ။",
      });
    } finally {
      uploadingRef.current = false;
      setUploading(false);
    }
  }

  function handleRetry() {
    setUploadError(null);
    setUploadProgress(0);
  }

  // ── Success screen ──────────────────────────────────────────
  if (uploadDone) {
    const copy = paymentPageCopy(orgType);

    return (
      <div className="rounded-xl border border-green-200 bg-green-50 p-8 text-center">
        <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-green-100">
          <svg className="h-8 w-8 text-green-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
        </div>
        <h3 className="text-xl font-bold text-green-800">
          {isPartialReUpload ? "Additional receipts submitted!" : "Payment submitted for review!"}
        </h3>
        <p className="font-myanmar mt-1 text-green-700">
          စစ်ဆေးရန် တင်ပြပြီးပါပြီ
        </p>

        <div className="mt-5 rounded-lg bg-white/70 px-4 py-3">
          <p className="text-xs text-gray-500">{copy.referenceLabel}</p>
          <p className="font-mono text-lg font-bold text-[#1a6b3c]">{enrollmentRef}</p>
        </div>

        <p className="mt-5 text-sm text-gray-600">
          {copy.reviewNote.en}
        </p>
        <p className="font-myanmar mt-1 text-sm text-gray-500">
          {copy.reviewNote.mm}
        </p>

        <div className="mt-4 flex items-center justify-center gap-2 text-xs text-gray-500">
          <svg className="h-3.5 w-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          <span>Verification usually takes 1–2 hours during business hours.</span>
        </div>
        <p className="font-myanmar mt-0.5 text-xs text-gray-400">
          ရုံးချိန်အတွင်း ၁-၂ နာရီ ကြာမြင့်ပါသည်။
        </p>
      </div>
    );
  }

  // ── Upload form ─────────────────────────────────────────────
  return (
    <div id="upload-section">
      <h3 className="mb-2 text-lg font-semibold text-gray-900">
        {isPartialReUpload ? "Upload Additional Receipt" : "Upload Transfer Screenshot"}
      </h3>
      <p className="font-myanmar mb-5 text-sm text-gray-500">
        {isPartialReUpload ? "နောက်ထပ် ငွေလွှဲပြေစာ တင်သွင်းပါ" : "ငွေလွှဲပြေစာ တင်သွင်းပါ"}
      </p>

      {/* Selected file previews */}
      {previews.length > 0 && (
        <div className="mb-4 grid grid-cols-3 gap-2">
          {previews.map((src, i) => (
            <div key={i} className="relative group">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={src} alt={`Receipt ${i + 1}`} className="w-full h-24 object-cover rounded-lg border border-gray-200" />
              <button
                onClick={() => removeFile(i)}
                className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-red-500 text-white text-xs flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                aria-label="Remove"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      {/* File picker area */}
      {selectedFiles.length < 5 && (
        <div
          onClick={() => fileInputRef.current?.click()}
          className={`cursor-pointer rounded-xl border-2 border-dashed p-6 text-center transition-colors ${
            selectedFiles.length > 0 ? "border-[#1a6b3c] bg-green-50/50" : "border-gray-300 hover:border-gray-400 hover:bg-gray-50"
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            onChange={handleFileSelect}
            className="hidden"
          />
          <div>
            <svg className="mx-auto mb-3 h-10 w-10 text-gray-300" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.2}
                d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.2}
                d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
            <p className="text-sm font-medium text-gray-600">
              {selectedFiles.length > 0 ? "Add more screenshots" : "Tap to select screenshots"}
            </p>
            <p className="font-myanmar mt-1 text-xs text-gray-400">
              {selectedFiles.length > 0 ? "နောက်ထပ် ဓာတ်ပုံ ထည့်ပါ" : "ဓာတ်ပုံ ရွေးချယ်ရန် နှိပ်ပါ"}
            </p>
            <p className="mt-2 text-xs text-gray-400">
              Up to 5 images, max 5 MB each ({selectedFiles.length}/5 selected)
            </p>
          </div>
        </div>
      )}

      {/* Bank transfer limit notice */}
      <div className="mt-4 rounded-lg bg-amber-50 border border-amber-200 px-4 py-3">
        <p className="text-xs font-medium text-amber-800">
          Bank transfer limit is 1,000,000 MMK per transaction. If your total exceeds this, you may need to transfer in multiple transactions. Upload all receipt screenshots here.
        </p>
        <p className="font-myanmar mt-1 text-xs text-amber-700">
          ဘဏ်ငွေလွှဲ ကန့်သတ်ချက် ၁,၀၀၀,၀၀၀ ကျပ်။ စုစုပေါင်း ပိုများပါက ငွေလွှဲမှု အကြိမ်ကြိမ် လုပ်ပြီး ပြေစာ အားလုံး ဒီမှာ တင်ပါ။
        </p>
      </div>

      {/* Non-refundable T&C checkbox */}
      <label
        className={`mt-4 flex items-start gap-3 rounded-lg border px-4 py-3 cursor-pointer transition-colors ${
          agreedNoRefund
            ? "border-[#1a6b3c] bg-[#1a6b3c]/5"
            : "border-gray-300 bg-white"
        }`}
      >
        <input
          type="checkbox"
          checked={agreedNoRefund}
          onChange={(e) => setAgreedNoRefund(e.target.checked)}
          className="mt-0.5 h-4 w-4 shrink-0 rounded border-gray-300 text-[#1a6b3c] focus:ring-[#1a6b3c] accent-[#1a6b3c]"
        />
        <div className="text-xs leading-relaxed">
          <p className="text-gray-700">
            I understand that my partial payment (deposit) is{" "}
            <span className="font-bold text-red-600">non-refundable</span>{" "}
            under any circumstances, including change of mind or schedule conflict.
          </p>
          <p className="font-myanmar mt-1 text-gray-600">
            တစ်စိတ်တစ်ပိုင်း ငွေပေးချေမှု (စရံငွေ) သည်{" "}
            <span className="font-bold text-red-600">မည်သည့်အကြောင်းကြောင့်မျှ ပြန်မအမ်း</span>
            ကြောင်း နားလည်သဘောတူပါသည်။
          </p>
        </div>
      </label>

      {/* Error message */}
      {uploadError && (
        <div className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3">
          <p className="text-sm font-medium text-red-700">{uploadError.en}</p>
          <p className="font-myanmar mt-0.5 text-sm text-red-600">{uploadError.mm}</p>
          {uploading === false && (
            <button
              onClick={handleRetry}
              className="mt-2 text-sm font-semibold text-red-700 underline hover:text-red-800"
            >
              Try again / <span className="font-myanmar">ထပ်မံကြိုးစားပါ</span>
            </button>
          )}
        </div>
      )}

      {/* Progress bar */}
      {uploading && (
        <div className="mt-4">
          <div className="mb-1.5 flex items-center justify-between text-xs text-gray-500">
            <span>Uploading {selectedFiles.length} image{selectedFiles.length > 1 ? "s" : ""}...</span>
            <span>{uploadProgress}%</span>
          </div>
          <div className="h-2.5 overflow-hidden rounded-full bg-gray-200">
            <div
              className="h-full rounded-full bg-[#1a6b3c] transition-all duration-300"
              style={{ width: `${uploadProgress}%` }}
            />
          </div>
        </div>
      )}

      {/* Submit button */}
      <button
        onClick={handleUpload}
        disabled={selectedFiles.length === 0 || uploading || !agreedNoRefund}
        className={`mt-5 w-full rounded-lg py-3.5 text-sm font-semibold transition-colors ${
          selectedFiles.length > 0 && !uploading && agreedNoRefund
            ? "bg-[#1a6b3c] text-white hover:bg-[#155d33]"
            : "cursor-not-allowed bg-gray-200 text-gray-400"
        }`}
      >
        {uploading ? (
          <span className="inline-flex items-center justify-center gap-2">
            <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
            </svg>
            Uploading...
          </span>
        ) : (
          <>
            Submit {selectedFiles.length > 1 ? `${selectedFiles.length} Receipts` : "Payment Proof"} / <span className="font-myanmar">တင်သွင်းမည်</span>
          </>
        )}
      </button>
    </div>
  );
}

// ─── Payment deadline countdown ──────────────────────────────────────────────

function PaymentCountdown({
  enrolledAt,
  autoCancelMinutes,
  onExpire,
}: {
  enrolledAt: string;
  autoCancelMinutes: number;
  onExpire?: () => void;
}) {
  const [remaining, setRemaining] = useState<number | null>(null);

  useEffect(() => {
    const deadline = new Date(enrolledAt).getTime() + autoCancelMinutes * 60 * 1000;

    let fired = false;
    function tick() {
      const diff = deadline - Date.now();
      setRemaining(diff > 0 ? diff : 0);
      if (diff <= 0 && !fired) {
        fired = true;
        onExpire?.();
      }
    }

    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [enrolledAt, autoCancelMinutes, onExpire]);

  if (remaining === null) return null;

  const totalSec = Math.floor(remaining / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;

  const expired = remaining === 0;
  const urgent = totalSec < 300; // less than 5 minutes

  // Format display
  let timeDisplay: string;
  if (days > 0) {
    timeDisplay = `${days}d ${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  } else {
    timeDisplay = `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }

  // Human-readable duration for display text
  const durationTextMm = autoCancelMinutes < 60
    ? `${autoCancelMinutes} မိနစ်အတွင်း ငွေပေးချေမှုကို အပြီးသတ်ပေးပါ`
    : autoCancelMinutes < 1440
      ? `${(autoCancelMinutes / 60).toFixed(0)} နာရီအတွင်း ငွေပေးချေမှုကို အပြီးသတ်ပေးပါ`
      : `${Math.round(autoCancelMinutes / 1440)} ရက်အတွင်း ငွေပေးချေမှုကို အပြီးသတ်ပေးပါ`;

  const durationTextEn = autoCancelMinutes < 60
    ? `Please complete payment within ${autoCancelMinutes} minute${autoCancelMinutes !== 1 ? "s" : ""}`
    : autoCancelMinutes < 1440
      ? `Please complete payment within ${(autoCancelMinutes / 60).toFixed(0)} hour${autoCancelMinutes >= 120 ? "s" : ""}`
      : `Please complete payment within ${Math.round(autoCancelMinutes / 1440)} day${autoCancelMinutes >= 2880 ? "s" : ""}`;

  if (expired) {
    return (
      <div className="mb-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-center">
        <p className="text-sm font-bold font-mono text-red-600">00:00:00</p>
        <p className="font-myanmar mt-1 text-xs text-red-700">
          ငွေပေးချေရန် အချိန်ကုန်သွားပါပြီ။
        </p>
        <p className="text-xs text-red-600">
          Payment deadline has passed.
        </p>
      </div>
    );
  }

  return (
    <div className={`mb-6 rounded-lg border px-4 py-3 flex items-center justify-between ${
      urgent
        ? "border-red-200 bg-red-50"
        : "border-gray-200 bg-gray-50"
    }`}>
      <div>
        <p className={`text-xs ${urgent ? "text-red-600" : "text-gray-500"}`}>
          {durationTextEn}
        </p>
        <p className={`font-myanmar text-xs ${urgent ? "text-red-500" : "text-gray-400"}`}>
          {durationTextMm}
        </p>
      </div>
      <p className={`text-lg font-bold font-mono ${
        urgent ? "text-red-600" : "text-gray-700"
      }`}>
        {timeDisplay}
      </p>
    </div>
  );
}

// ─── Partial payment banner ──────────────────────────────────────────────────

function PartialPaymentBanner({ enrollment }: { enrollment: EnrollmentInfo }) {
  const payment = enrollment.payment;
  if (!payment) return null;

  const currency = enrollment.currency ?? "MMK";
  const received = payment.received_amount;
  const remaining = payment.remaining_amount;
  const adminNote = payment.admin_note;

  return (
    <div className="mb-8 rounded-xl border border-amber-300 bg-amber-50 p-5">
      <div className="flex items-center gap-2 mb-3">
        <div className="w-8 h-8 rounded-full bg-amber-200 flex items-center justify-center shrink-0">
          <svg className="w-4 h-4 text-amber-700" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126z" />
          </svg>
        </div>
        <h3 className="text-base font-bold text-amber-900">Partial Payment Received</h3>
      </div>
      <p className="font-myanmar text-sm text-amber-800 mb-3">
        ငွေတစ်စိတ်တစ်ပိုင်း လက်ခံရရှိပြီး — ကျန်ငွေ ပေးချေပါ
      </p>

      {(received != null || remaining != null) && (
        <div className="rounded-lg bg-white/70 p-3 mb-3 space-y-1.5">
          {received != null && (
            <div className="flex justify-between text-sm">
              <span className="text-gray-600">Received / <span className="font-myanmar">လက်ခံရရှိ</span></span>
              <span className="font-semibold text-green-700">{formatCurrencySimple(received, currency)}</span>
            </div>
          )}
          {remaining != null && remaining > 0 && (
            <div className="flex justify-between text-sm">
              <span className="text-gray-600">Remaining / <span className="font-myanmar">ကျန်ငွေ</span></span>
              <span className="font-bold text-red-600">{formatCurrencySimple(remaining, currency)}</span>
            </div>
          )}
        </div>
      )}

      {adminNote && (
        <div className="rounded-lg bg-white/60 border border-amber-200 p-3">
          <p className="text-xs font-medium text-gray-500 mb-1">Message from admin</p>
          <p className="text-sm text-gray-800">{adminNote}</p>
        </div>
      )}
    </div>
  );
}

// ─── Org-aware labels (matches email template) ──────────────────────────────

const ORG_RECEIPT_LABELS: Record<string, { itemLabel: string; feeLabel: string; feeLabelMm: string; enrollLabel: string; enrollLabelMm: string; approvedTitle: string; approvedTitleMm: string; refLabel: string }> = {
  language_school: {
    itemLabel: "Class Level", feeLabel: "Fee", feeLabelMm: "ကျောင်းလခ",
    enrollLabel: "Enrollment", enrollLabelMm: "စာရင်းသွင်းမှု",
    approvedTitle: "Your Enrollment is Confirmed!", approvedTitleMm: "သင့်စာရင်းသွင်းမှု အတည်ပြုပြီးပါပြီ",
    refLabel: "Enrollment Reference",
  },
  event: {
    itemLabel: "Ticket", feeLabel: "Price", feeLabelMm: "စျေးနှုန်း",
    enrollLabel: "Order", enrollLabelMm: "အော်ဒါ",
    approvedTitle: "Your Order is Confirmed!", approvedTitleMm: "သင့်အော်ဒါ အတည်ပြုပြီးပါပြီ",
    refLabel: "Order Reference",
  },
  training_center: {
    itemLabel: "Course", feeLabel: "Fee", feeLabelMm: "သင်တန်းကြေး",
    enrollLabel: "Enrollment", enrollLabelMm: "စာရင်းသွင်းမှု",
    approvedTitle: "Your Enrollment is Confirmed!", approvedTitleMm: "သင့်စာရင်းသွင်းမှု အတည်ပြုပြီးပါပြီ",
    refLabel: "Enrollment Reference",
  },
};

// ─── Download receipt as PDF ─────────────────────────────────────────────────

function DownloadReceiptButton({
  enrollment,
  orgType,
  totalFee,
  discount,
  platformFee,
  feeFormatted,
  isCart,
  ticketFetch,
  qrMap,
  qrError,
}: {
  enrollment: EnrollmentInfo;
  orgType: string;
  /** Tickets before the discount. Discount and fee have their own lines, so the rows sum to the total. */
  totalFee: number;
  discount: number;
  platformFee: number;
  feeFormatted: string;
  isCart: boolean;
  /**
   * Null before the lookup starts. "loading" and "error" are NOT "no tickets" —
   * treating them as such is what let a confirmed event order download the
   * QR-less receipt.
   */
  ticketFetch:
    | { state: "loading" }
    | { state: "loaded"; tickets: TicketData[]; ctx: TicketRenderContext; accountTicketCount?: number }
    | { state: "error" }
    | null;
  qrMap: QrMap | null;
  qrError: boolean;
}) {
  const receiptRef = useRef<HTMLDivElement>(null);
  const [generating, setGenerating] = useState(false);

  const l = ORG_RECEIPT_LABELS[orgType] ?? ORG_RECEIPT_LABELS.language_school;

  // Collect images for the receipt
  const images = isCart
    ? (enrollment.items ?? []).filter((i) => i.image_url).map((i) => ({ url: i.image_url!, label: i.class_level }))
    : enrollment.class_image_url
      ? [{ url: enrollment.class_image_url, label: enrollment.class_level ?? "" }]
      : [];

  // Build ticket items
  const qty = enrollment.quantity ?? 1;
  const curr = enrollment.currency ?? "MMK";
  const ticketItems = isCart && enrollment.items
    ? enrollment.items.map((i) => ({ label: i.class_level, qty: i.quantity, subtotal: formatCurrencySimple(i.subtotal, curr) }))
    : [{ label: enrollment.class_level ?? "", qty, subtotal: formatCurrencySimple(totalFee, curr) }];

  const loaded = ticketFetch?.state === "loaded" ? ticketFetch : null;
  const tickets = loaded?.tickets ?? [];
  // Tickets on an account-bound event: issued, but opened only on
  // /account/tickets, never as a QR or PDF here (design 8.1).
  const accountTickets = loaded?.accountTicketCount ?? 0;
  const onlyAccountTickets = tickets.length === 0 && accountTickets > 0;

  // Whether this order has a ticket is still unknown: the lookup has not
  // started or has not answered. Downloading now would silently produce the
  // receipt, so the button waits.
  const ticketsUnknown = ticketFetch === null || ticketFetch.state === "loading";
  // Known-failed. We cannot tell a ticketless order from a ticketed one, so
  // this fails closed rather than guessing "no ticket" and handing out a
  // receipt to someone holding a paid seat.
  const ticketsFailed = ticketFetch?.state === "error" || qrError;

  // A confirmed EVENT order with no ticket is an anomaly — issuance failed —
  // and the receipt looks like proof of purchase while being no use at the
  // gate. Say so instead of handing one over. A language school issues no
  // tickets by design, so an empty list there is the normal case.
  //
  // Written as "not positively ticketless" rather than "is an event", so an
  // absent, empty or later-added org_type blocks rather than quietly handing
  // out a receipt. Unknown is not an answer here — it is the same failure the
  // rest of this gating exists to close, one field further out.
  const ticketsExpected = enrollment.org_type !== "language_school";
  const ticketsMissing =
    loaded !== null &&
    orderTicketsMissing({ ticketCount: tickets.length, accountTicketCount: accountTickets, ticketsExpected });

  const preparing = ticketsUnknown || (tickets.length > 0 && !qrMap && !qrError);
  const blocked = ticketsFailed || ticketsMissing;

  async function handleDownload() {
    if (generating || preparing || blocked) return;
    // The receipt node is only needed for the no-ticket fallback.
    if (tickets.length === 0 && !receiptRef.current) return;
    setGenerating(true);

    try {
      // A scannable e-ticket where one exists. This page used to hand out the
      // receipt screenshot below under an "E-Ticket" label, which carries no QR
      // and cannot be scanned at the gate.
      //
      // Placed before the receipt's image-wait: the ticket is drawn with jsPDF
      // primitives and does not read a single node from that hidden card.
      if (tickets.length > 0 && loaded) {
        // Regenerated defensively: the button can be tapped before the effect
        // that fills qrMap has settled.
        const map = await buildQrMap(tickets, qrMap ?? {});
        const pdf = await buildTicketPdf(loaded.ctx, tickets, map);
        pdf.save(`eticket-${enrollment.enrollment_ref}.pdf`);
        return;
      }

      const receipt = receiptRef.current;
      if (!receipt) return;

      // Wait for images to load
      const imgs = receipt.querySelectorAll("img");
      await Promise.all(
        Array.from(imgs).map(
          (img) =>
            new Promise<void>((resolve) => {
              if (img.complete) return resolve();
              img.onload = () => resolve();
              img.onerror = () => resolve();
            }),
        ),
      );

      const canvas = await html2canvas(receipt, {
        scale: 2,
        useCORS: true,
        backgroundColor: "#f5f7fa",
        logging: false,
      });

      const imgWidth = 148; // A5 width in mm
      const imgHeight = (canvas.height * imgWidth) / canvas.width;
      const pdf = new jsPDF({ unit: "mm", format: [imgWidth, imgHeight + 10] });
      const imgData = canvas.toDataURL("image/png");
      pdf.addImage(imgData, "PNG", 0, 5, imgWidth, imgHeight);
      pdf.save(`receipt-${enrollment.enrollment_ref}.pdf`);
    } catch (err) {
      console.error("[pdf] Failed to generate receipt:", err);
    } finally {
      setGenerating(false);
    }
  }

  return (
    <>
      {/* Hidden receipt for PDF capture */}
      <div style={{ position: "absolute", left: "-9999px", top: 0 }}>
        <div
          ref={receiptRef}
          style={{
            width: "520px",
            padding: "32px 20px",
            background: "#f5f7fa",
            fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
            color: "#1a1a1a",
          }}
        >
          <div style={{ background: "#fff", borderRadius: "12px", overflow: "hidden", boxShadow: "0 1px 3px rgba(0,0,0,0.08)" }}>
            {/* Green accent bar */}
            <div style={{ height: "4px", background: "linear-gradient(90deg, #16a34a, #0d9488)" }} />

            <div style={{ padding: "24px 28px 20px" }}>
              {/* Header */}
              <div style={{ textAlign: "center", marginBottom: "16px" }}>
                <div style={{ width: "44px", height: "44px", borderRadius: "50%", background: "#16a34a", margin: "0 auto 10px", display: "flex", alignItems: "center", justifyContent: "center" }}>
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M5 13l4 4L19 7" />
                  </svg>
                </div>
                <h1 style={{ margin: 0, fontSize: "19px", color: "#1a6b3c", fontWeight: 700 }}>{l.approvedTitle}</h1>
                {orgType !== "event" && (
                  <p style={{ margin: "3px 0 0", fontSize: "13px", color: "#6b7280", fontFamily: "'Noto Sans Myanmar', sans-serif" }}>{l.approvedTitleMm}</p>
                )}
              </div>

              {/* Reference — hero box */}
              <div style={{ background: "#f0fdf4", border: "1px solid #bbf7d0", borderRadius: "8px", padding: "12px", textAlign: "center", margin: "0 0 16px" }}>
                <p style={{ fontSize: "9px", textTransform: "uppercase", letterSpacing: "1px", color: "#1a6b3c", margin: "0 0 4px", fontWeight: 600 }}>{l.refLabel}</p>
                <p style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: "20px", fontWeight: 700, color: "#1a6b3c", letterSpacing: "1px", margin: 0 }}>{enrollment.enrollment_ref}</p>
              </div>

              {/* Ticket images */}
              {images.length > 0 && (
                <div style={{ margin: "0 0 16px" }}>
                  {images.length === 1 ? (
                    <div style={{ border: "1px solid #e5e7eb", borderRadius: "10px", overflow: "hidden", boxShadow: "0 2px 8px rgba(0,0,0,0.06)" }}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={images[0].url}
                        alt={images[0].label}
                        crossOrigin="anonymous"
                        style={{ width: "100%", display: "block" }}
                      />
                    </div>
                  ) : (
                    <div style={{ display: "grid", gridTemplateColumns: images.length === 2 ? "1fr 1fr" : "1fr 1fr 1fr", gap: "8px" }}>
                      {images.map((img, i) => (
                        <div key={i} style={{ border: "1px solid #e5e7eb", borderRadius: "8px", overflow: "hidden", boxShadow: "0 1px 4px rgba(0,0,0,0.06)" }}>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={img.url}
                            alt={img.label}
                            crossOrigin="anonymous"
                            style={{ width: "100%", display: "block" }}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Section header */}
              <p style={{ fontSize: "9px", fontWeight: 600, textTransform: "uppercase", letterSpacing: "1.5px", color: "#9ca3af", margin: "0 0 6px" }}>
                {orgType === "event" ? "Order Details" : "Details"}
              </p>

              {/* Detail rows */}
              <div style={{ margin: "0 0 14px" }}>
                {/* Name row */}
                <div style={{ display: "flex", justifyContent: "space-between", padding: "8px 0", borderBottom: "1px solid #f3f4f6", fontSize: "13px" }}>
                  <span style={{ color: "#6b7280" }}>Name</span>
                  <span style={{ fontWeight: 600, color: "#1f2937", textAlign: "right" }}>{enrollment.student_name_en}</span>
                </div>

                {/* Item rows */}
                {ticketItems.map((item, i) => (
                  <div key={i} style={{ display: "flex", justifyContent: "space-between", padding: "8px 0", borderBottom: "1px solid #f3f4f6", fontSize: "13px" }}>
                    <span style={{ color: "#6b7280" }}>{i === 0 ? l.itemLabel : ""}</span>
                    <span style={{ fontWeight: 600, color: "#1f2937", textAlign: "right" }}>
                      {item.label}{item.qty > 1 ? ` x${item.qty}` : ""}
                    </span>
                  </div>
                ))}

                {/* Date row */}
                <div style={{ display: "flex", justifyContent: "space-between", padding: "8px 0", fontSize: "13px" }}>
                  <span style={{ color: "#6b7280" }}>Date</span>
                  <span style={{ fontWeight: 600, color: "#1f2937", textAlign: "right" }}>
                    {enrollment.enrolled_at
                      ? new Date(enrollment.enrolled_at).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" })
                      : new Date().toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" })}
                  </span>
                </div>
              </div>

              {discount > 0 && (
                <div style={{ display: "flex", justifyContent: "space-between", padding: "8px 14px", fontSize: "12.5px", color: "#6b7280" }}>
                  <span>Promo discount{enrollment.promo_code ? ` (${enrollment.promo_code})` : ""}</span>
                  <span style={{ color: "#1a6b3c" }}>-{discount.toLocaleString()}</span>
                </div>
              )}

              {platformFee > 0 && (
                <div style={{ display: "flex", justifyContent: "space-between", padding: "8px 14px", fontSize: "12.5px", color: "#6b7280" }}>
                  <span>Online Platform Fee</span>
                  <span style={{ color: "#1f2937" }}>{platformFee.toLocaleString()}</span>
                </div>
              )}

              {/* Total / fee */}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 14px", background: "#f9fafb", borderRadius: "8px" }}>
                <span style={{ fontSize: "13px", fontWeight: 600, color: "#6b7280" }}>Total Paid</span>
                <span style={{ fontSize: "17px", fontWeight: 700, color: "#1a6b3c" }}>{feeFormatted}</span>
              </div>

            </div>
          </div>

          {/* Footer */}
          <div style={{ textAlign: "center", marginTop: "12px", fontSize: "11px", color: "#9ca3af" }}>
            <p style={{ margin: 0 }}>&copy; {new Date().getFullYear()} Powered by KuuNyi</p>
          </div>
        </div>
      </div>

      <OpenMyTickets count={accountTickets} className="mt-4" />

      {/* Download button. Not for an order whose tickets are all on the
          account: there is no e-ticket to download, only the receipt. */}
      {!onlyAccountTickets && (
        <div className="mt-4 text-center">
          <button
            onClick={handleDownload}
            disabled={generating || preparing || blocked}
            className="inline-flex items-center gap-2 rounded-xl border border-gray-200 bg-white px-5 py-2.5 text-sm font-semibold text-gray-700 shadow-sm transition-colors hover:bg-gray-50 disabled:opacity-50"
          >
            {generating || preparing ? (
              <>
                <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="12" cy="12" r="10" strokeOpacity="0.25" />
                  <path d="M12 2a10 10 0 0 1 10 10" strokeLinecap="round" />
                </svg>
                {preparing ? "Preparing ticket..." : "Generating..."}
              </>
            ) : (
              <>
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 10v6m0 0l-3-3m3 3l3-3M3 17v3a2 2 0 002 2h14a2 2 0 002-2v-3" />
                </svg>
                Download E-Ticket / <span className="font-myanmar">E-Ticket ကိုရယူပါ</span>
              </>
            )}
          </button>
          {ticketsMissing ? (
            <p className="mt-2 text-xs text-amber-700">
              No e-ticket was issued for this order. Contact support quoting{" "}
              {enrollment.enrollment_ref}.
            </p>
          ) : blocked ? (
            <p className="mt-2 text-xs text-amber-700">
              Your e-ticket could not be prepared. Reload the page, or contact support
              quoting {enrollment.enrollment_ref}.
            </p>
          ) : null}
        </div>
      )}
    </>
  );
}

// ─── Main page ───────────────────────────────────────────────────────────────

export default function PaymentInstructionsPage() {
  const params = useParams<{ ref: string }>();
  const [enrollment, setEnrollment] = useState<EnrollmentInfo | null>(null);
  const [bankAccounts, setBankAccounts] = useState<BankAccountInfo[]>([]);
  const [orgType, setOrgType] = useState<string>("language_school");
  const [availableClasses, setAvailableClasses] = useState<AvailableClass[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [primaryColor, setPrimaryColor] = useState("#1a6b3c");
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [schoolName, setSchoolName] = useState("");
  const [showQRModal, setShowQRModal] = useState(false);
  const [timerExpired, setTimerExpired] = useState(false);
  const [stripeLoading, setStripeLoading] = useState(false);
  const [stripeError, setStripeError] = useState<string | null>(null);
  const [stripeReturn, setStripeReturn] = useState<"success" | "cancelled" | null>(null);

  // ── HitPay state ─────────────────────────────────────────────────────────
  const [hitpayTab, setHitpayTab] = useState<"paynow" | "card">("paynow");
  const [hitpayQrImage, setHitpayQrImage] = useState<string | null>(null);
  const [hitpayLoading, setHitpayLoading] = useState(false);
  const [hitpayError, setHitpayError] = useState<string | null>(null);
  const [hitpayReturn, setHitpayReturn] = useState<"success" | null>(null);
  const [hitpayPolling, setHitpayPolling] = useState(false);

  useEffect(() => {
    // Handle Stripe return
    const params_ = new URLSearchParams(window.location.search);
    const stripeParam = params_.get("stripe");
    const sessionId = params_.get("session_id");

    if (stripeParam === "success" && sessionId) {
      setStripeReturn("success");
      window.history.replaceState({}, "", window.location.pathname);

      // Verify with bounded backoff (Plan v18 §3c / #205 review): the route
      // now returns 500 for RETRYABLE settlement states, fetch() does not
      // reject on HTTP errors, and "pending" can persist while the webhook
      // lands — none of those may leave the spinner up forever.
      verifyStripeReturn({ sessionId }).then((outcome) => {
        if (outcome.kind === "conflict") {
          // Terminal: recorded server-side; retrying cannot resolve it.
          setStripeReturn(null);
          setStripeError(`This payment needs attention. Contact support and quote reference ${params.ref}.`);
          return;
        }
        if (outcome.kind === "permanent_error") {
          // 4xx: will not self-heal — a paid Session with no payment row is
          // an anomaly, not a race. Straight to support.
          setStripeReturn(null);
          setStripeError(`We could not verify this payment. Contact support and quote reference ${params.ref}.`);
          return;
        }
        if (outcome.kind === "pending_confirmation") {
          // Transient retries exhausted or still pending. Neither is PROOF
          // the payment landed — a network failure proves nothing, and
          // "pending" can still fail. Neutral copy: no false reassurance,
          // and no invitation to pay again either.
          setStripeReturn(null);
          setStripeError("Payment confirmation is still processing. Do not submit another payment yet — check again shortly or contact support.");
          return;
        }
        setEnrollment((prev) => {
          if (!prev) return prev;
          // The order's own org type: this effect's orgType state is still the initial value.
          const label = enrollmentStatusLabels(prev.org_type)[outcome.status as EnrollmentStatus];
          return {
            ...prev,
            status: outcome.status,
            ...(label ? { status_label_en: label.en, status_label_mm: label.mm } : {}),
          };
        });
        setStripeReturn(null);
      });
    } else if (stripeParam === "cancelled") {
      setStripeReturn("cancelled");
      window.history.replaceState({}, "", window.location.pathname);
    }

    const paypayParam = params_.get("paypay");
    if (paypayParam === "success") {
      // PayPay redirected back — page-level polling will detect status change
    }

    const hitpayParam = params_.get("hitpay");
    if (hitpayParam === "success") {
      setHitpayReturn("success");
      window.history.replaceState({}, "", window.location.pathname);
    }

    async function fetchData() {
      try {
        const [statusRes, banksRes] = await Promise.all([
          fetch(`/api/public/status?ref=${encodeURIComponent(params.ref)}`),
          fetch("/api/public/bank-accounts"),
        ]);

        if (!statusRes.ok) {
          const body = await statusRes.json().catch(() => ({}));
          if (body.org_type) setOrgType(body.org_type);
          setError(body.message || "Enrollment not found.");
          return;
        }

        const statusData: EnrollmentInfo = await statusRes.json();
        setEnrollment(statusData);
        // Set here too, as an order with no intake never reaches the read below.
        if (statusData.org_type) setOrgType(statusData.org_type);

        if (banksRes.ok) {
          const banksData: BankAccountInfo[] = await banksRes.json();
          setBankAccounts(banksData);
        }

        // Fetch intake data (for orgType labels + available classes for promotion)
        if (statusData.intake_slug) {
          try {
            const intakeRes = await fetch(`/api/public/enroll/${encodeURIComponent(statusData.intake_slug)}`);
            const intakeData = await intakeRes.json();
            if (intakeData.labels?.orgType) setOrgType(intakeData.labels.orgType);
            if (intakeData.appearance?.primary_color) setPrimaryColor(intakeData.appearance.primary_color);
            if (intakeData.appearance?.logo_url) setLogoUrl(intakeData.appearance.logo_url);
            if (intakeData.school_name) setSchoolName(intakeData.school_name);

            // Build set of already-purchased class levels
            const purchasedLevels = new Set<string>();
            if (statusData.items) {
              statusData.items.forEach((item: CartItem) => purchasedLevels.add(item.class_level));
            } else if (statusData.class_level) {
              purchasedLevels.add(statusData.class_level);
            }

            // Filter to open classes not already purchased
            const classes: AvailableClass[] = (intakeData.classes ?? []).filter(
              (c: AvailableClass) => c.status === "open" && c.seat_remaining > 0 && !purchasedLevels.has(c.level) && !isLinkOnlyTier(c),
            );
            setAvailableClasses(classes);
          } catch { /* non-critical */ }
        }
      } catch {
        setError("Failed to load payment information. Please try again.");
      } finally {
        setLoading(false);
      }
    }
    fetchData();
  }, [params.ref]);

  async function handleStripeCheckout() {
    if (!enrollment) return;
    setStripeLoading(true);
    setStripeError(null);
    try {
      const res = await fetch("/api/public/payments/stripe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enrollmentRef: enrollment.enrollment_ref, expected_total: amountDue(enrollment) }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (changedAmounts(data)) refreshOrder();
        setStripeError(data.message || "Failed to create payment session.");
        return;
      }
      // Discriminated result (Plan v18 §3c).
      if (data.kind === "redirect" && data.url) {
        window.location.href = data.url;
        return;
      }
      if (data.kind === "succeeded") {
        // Already paid — show the confirmed state rather than re-charging.
        window.location.href = `/enroll/payment/${encodeURIComponent(enrollment.enrollment_ref)}?stripe=success`;
        return;
      }
      if (data.kind === "processing") {
        setStripeError("A payment is already being processed. Please wait a moment and refresh this page.");
        return;
      }
      if (data.kind === "settlement_conflict") {
        setStripeError(`This payment needs attention. Contact support and quote reference ${data.reference ?? enrollment.enrollment_ref}.`);
        return;
      }
      setStripeError("Failed to create payment session.");
    } catch {
      setStripeError("Something went wrong. Please try again.");
    } finally {
      setStripeLoading(false);
    }
  }

  async function handleHitPayPayNow() {
    if (hitpayLoading) return;
    setHitpayLoading(true);
    setHitpayError(null);
    setHitpayQrImage(null);

    try {
      const res = await fetch("/api/public/payments/hitpay", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enrollmentRef: params.ref, method: "paynow_online", expected_total: enrollment ? amountDue(enrollment) : undefined }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (changedAmounts(data)) refreshOrder();
        throw new Error(data.message ?? "Failed to generate QR.");
      }


      const dataUrl = await QRCode.toDataURL(data.qrCode as string, { width: 360, margin: 2 });
      setHitpayQrImage(dataUrl);
      refreshOrder(); // payment has started, so the promo code is now fixed
      setHitpayPolling(true);
    } catch (err) {
      setHitpayError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setHitpayLoading(false);
    }
  }

  async function handleHitPayCard() {
    if (hitpayLoading) return;
    setHitpayLoading(true);
    setHitpayError(null);

    try {
      // Send our own return URL: the server validates it against the tenant's
      // allowed origins and only falls back to the canonical tenant origin when
      // none is supplied — which would leave a preview deployment.
      const redirectUrl = `${window.location.origin}/enroll/payment/${encodeURIComponent(params.ref)}?hitpay=success`;
      const res = await fetch("/api/public/payments/hitpay", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enrollmentRef: params.ref, method: "card", redirectUrl, expected_total: enrollment ? amountDue(enrollment) : undefined }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (changedAmounts(data)) refreshOrder();
        throw new Error(data.message ?? "Failed to initiate card payment.");
      }
      window.location.href = data.url;
    } catch (err) {
      setHitpayError(err instanceof Error ? err.message : "Something went wrong.");
      setHitpayLoading(false);
    }
  }

  // ── E-ticket data ─────────────────────────────────────────
  //
  // Keyed on the STATUS, not on a transition to it. A buyer arriving from an
  // emailed, Telegram or status-page link on an already-settled order renders
  // `confirmed` on the very first pass — there is no transition to hook, and a
  // transition-keyed fetch would have covered only the live in-session case,
  // which is the one case that never needed this.
  //
  // /api/public/status carries no tickets and is polled every 5s; signing
  // ticket JWTs on every poll would be wasteful, so the tickets come from the
  // enrollment endpoint, fetched once per confirmation.
  //
  // Tri-state on purpose. Collapsing "not fetched yet" into "no tickets" is how
  // a confirmed event order hands out the QR-less receipt this whole change
  // exists to remove: the download would be enabled during the in-flight window
  // and permanently after a failed request, taking the empty-ticket fallback in
  // both cases. "Unknown" has to be its own answer, and it fails closed.
  const [ticketFetch, setTicketFetch] = useState<
    | { state: "loading" }
    | { state: "loaded"; tickets: TicketData[]; ctx: TicketRenderContext; accountTicketCount?: number }
    | { state: "error" }
    | null
  >(null);
  const [qrMap, setQrMap] = useState<QrMap | null>(null);
  const [qrError, setQrError] = useState(false);

  useEffect(() => {
    if (!params.ref || enrollment?.status !== "confirmed") return;
    let cancelled = false;
    setTicketFetch({ state: "loading" });

    (async () => {
      try {
        const res = await fetch(`/api/public/enrollment/${encodeURIComponent(params.ref)}`);
        if (!res.ok) throw new Error(`enrollment lookup failed: ${res.status}`);
        const d = (await res.json()) as {
          tickets?: TicketData[];
          account_ticket_count?: number;
          event_name?: string;
          sponsor_config?: SponsorPlacements | null;
          enrollment_ref?: string;
        };
        // Guarded: the 5s status poll makes overlapping responses reachable, and
        // a slow one must not install stale tickets over a newer answer.
        if (cancelled) return;
        setTicketFetch({
          state: "loaded",
          tickets: d.tickets ?? [],
          accountTicketCount: accountTicketCountOf(d),
          ctx: {
            enrollmentRef: d.enrollment_ref ?? params.ref,
            eventName: d.event_name ?? "",
            sponsorConfig: d.sponsor_config ?? null,
          },
        });
      } catch (err) {
        // Never fall through to the receipt: we do not know whether this order
        // has a ticket, and guessing "no" is the defect.
        console.error("[eticket] ticket lookup failed:", err);
        if (!cancelled) setTicketFetch({ state: "error" });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [params.ref, enrollment?.status]);

  // QR data URLs, one per ticket. Download stays disabled until this settles,
  // otherwise the artifact renders with blank QR panels.
  useEffect(() => {
    const tickets = ticketFetch?.state === "loaded" ? ticketFetch.tickets : [];
    if (tickets.length === 0) return;
    let cancelled = false;

    (async () => {
      try {
        const map = await buildQrMap(tickets);
        if (!cancelled) setQrMap(map);
      } catch {
        if (!cancelled) setQrError(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [ticketFetch]);

  const reloadOrder = useCallback(async () => {
    const res = await fetch(`/api/public/status?ref=${encodeURIComponent(params.ref)}`);
    // An error body is not an order. Keep showing the one we have.
    if (!res.ok) throw new Error("Order could not be read.");
    setEnrollment((await res.json()) as EnrollmentInfo);
  }, [params.ref]);
  const refreshOrder = useCallback(() => {
    reloadOrder().catch(() => {});
  }, [reloadOrder]);

  // ── Smart poll: 5s for 2min → 15s until 10min → stop ──────
  const pagePollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pagePollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pageSlowTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const isPending = enrollment?.status === "pending_payment" || enrollment?.status === "partial_payment";
    const isMMQR = enrollment?.payment_mode === "mmqr";
    const isPayPay = enrollment?.payment_mode === "paypay";

    if ((isMMQR || isPayPay) && isPending && !showQRModal) {
      const pollFn = () => {
        fetch(`/api/public/status?ref=${encodeURIComponent(params.ref)}`)
          .then((res) => res.ok ? res.json() : null)
          .then((data: EnrollmentInfo | null) => {
            if (data && data.status !== enrollment?.status) {
              setEnrollment(data);
            }
          })
          .catch(() => {});
      };

      // Phase 1: poll every 5s
      pagePollRef.current = setInterval(pollFn, 5000);

      // Phase 2: after 2 min, slow to 15s
      pageSlowTimerRef.current = setTimeout(() => {
        if (pagePollRef.current) clearInterval(pagePollRef.current);
        pagePollRef.current = setInterval(pollFn, 15000);
      }, 2 * 60 * 1000);

      // Phase 3: stop after 10 min
      pagePollTimerRef.current = setTimeout(() => {
        if (pagePollRef.current) clearInterval(pagePollRef.current);
        if (pageSlowTimerRef.current) clearTimeout(pageSlowTimerRef.current);
        pagePollRef.current = null;
      }, 10 * 60 * 1000);
    }

    return () => {
      if (pagePollRef.current) { clearInterval(pagePollRef.current); pagePollRef.current = null; }
      if (pagePollTimerRef.current) { clearTimeout(pagePollTimerRef.current); pagePollTimerRef.current = null; }
      if (pageSlowTimerRef.current) { clearTimeout(pageSlowTimerRef.current); pageSlowTimerRef.current = null; }
    };
  }, [enrollment?.status, enrollment?.payment_mode, showQRModal, params.ref]);

  // ── HitPay QR polling ─────────────────────────────────────────────────────
  useEffect(() => {
    if (!hitpayPolling || !params.ref) return;

    const interval = setInterval(async () => {
      try {
        const res = await fetch(
          `/api/public/payments/hitpay/status?ref=${encodeURIComponent(params.ref)}`,
        );
        const data = await res.json();

        if (data.enrollmentStatus === "confirmed") {
          clearInterval(interval);
          setHitpayPolling(false);
          // `intake_slug ?? ""` used to build /enroll//checkout/success/ — a
          // 404 served to someone who has just paid. When there is no slug to
          // build a URL from, stay here and refresh instead: this page renders
          // the e-ticket itself, so staying is a complete outcome.
          const dest = successRedirectUrl(enrollment?.intake_slug, params.ref);
          if (dest) {
            window.location.href = dest;
          } else {
            refreshOrder();
          }
        } else if (data.enrollmentStatus === "rejected" || data.enrollmentStatus === "cancelled") {
          clearInterval(interval);
          setHitpayPolling(false);
          setHitpayQrImage(null);
          setHitpayError("Payment failed. Please try again.");
        }
      } catch {
        // network error — keep polling
      }
    }, 3000);

    return () => clearInterval(interval);
  }, [hitpayPolling, params.ref, enrollment?.intake_slug, refreshOrder]);

  const brandHeader = schoolName ? (
    <BrandHeader schoolName={schoolName} primaryColor={primaryColor} logoUrl={logoUrl} />
  ) : null;

  if (loading) return (
    <div className="min-h-screen bg-white">
      {brandHeader}
      <main className="mx-auto max-w-lg px-4 py-8 sm:px-6"><LoadingSkeleton /></main>
    </div>
  );
  if (error || !enrollment) return (
    <div className="min-h-screen bg-white">
      {brandHeader}
      <main className="mx-auto max-w-lg px-4 py-8 sm:px-6"><ErrorPage message={error || "Unknown error"} orgType={orgType} /></main>
    </div>
  );

  const qty = enrollment.quantity ?? 1;
  const currency = enrollment.currency ?? "MMK";
  const isCart = enrollment.items != null && enrollment.items.length > 0;
  // All worked out by /api/public/status with the code the payment routes use,
  // so this screen and the amount charged cannot disagree. Tickets here are
  // before the discount.
  const totalFee = enrollment.fee_amount ?? 0;
  const { discount_amount: discount, platform_fee: platformFee, total_amount: grandTotal } = enrollment;
  // A "GA 3-Pack" line is quantity 1 but three tickets; the status endpoint
  // counts that. The fallback is the pre-package count.
  const ticketCount = enrollment.ticket_count ?? (isCart
    ? enrollment.items!.reduce((sum, i) => sum + i.quantity, 0)
    : qty);
  const feeEn = formatCurrencySimple(grandTotal, currency);
  const feeMm = currency === "MMK" ? formatAmount(grandTotal) : null;
  const showUpload = enrollment.status === "pending_payment" || enrollment.status === "partial_payment";
  const isPartialReUpload = enrollment.status === "partial_payment";
  const paymentMode = enrollment.payment_mode ?? "bank_transfer";
  const mmqrProvider = normaliseMmqrProvider(enrollment.mmqr_provider, "abank");

  const isConfirmed = enrollment.status === "confirmed";

  return (
    <div className="min-h-screen bg-white">
      {brandHeader}
      <main className="mx-auto max-w-lg px-4 py-8 sm:px-6">

      {/* ══════════════════════════════════════════════════════════════
          CONFIRMED STATE — celebratory receipt-style layout
         ══════════════════════════════════════════════════════════════ */}
      {isConfirmed ? (
        <>
          {/* ── Success hero ────────────────────────────────────────── */}
          <div className="relative mb-6 overflow-hidden rounded-2xl bg-gradient-to-br from-emerald-500 via-emerald-600 to-teal-700 px-5 py-5 text-center text-white shadow-lg">
            {/* Decorative circles */}
            <div className="pointer-events-none absolute -left-8 -top-8 h-24 w-24 rounded-full bg-white/10" />
            <div className="pointer-events-none absolute -bottom-6 -right-6 h-20 w-20 rounded-full bg-white/10" />

            <div className="relative">
              <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-white/20 ring-4 ring-white/30">
                <svg className="h-6 w-6 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                </svg>
              </div>
              <h1 className="text-xl font-bold tracking-tight">
                {orgType === "event" ? "Payment Confirmed!" : "Payment Confirmed!"}
              </h1>
              {orgType !== "event" && (
                <p className="font-myanmar mt-1 text-sm text-emerald-100">
                  ငွေပေးချေမှု အတည်ပြုပြီး
                </p>
              )}
              <p className="mt-2 text-sm text-emerald-100">
                {orgType === "event"
                  ? "Your tickets are confirmed. See you at the event!"
                  : "Your enrollment is confirmed. We look forward to seeing you!"}
              </p>
            </div>
          </div>

          {/* ── Receipt card ────────────────────────────────────────── */}
          <div className="mb-8 overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm">
            {/* Ticket image(s) */}
            {(() => {
              const images = isCart
                ? (enrollment.items ?? [])
                    .filter((i) => i.image_url)
                    .map((i) => ({ url: i.image_url!, label: i.class_level }))
                : enrollment.class_image_url
                  ? [{ url: enrollment.class_image_url, label: enrollment.class_level ?? "" }]
                  : [];

              if (images.length === 0) return null;
              if (images.length === 1) {
                return (
                  <div className="relative h-44 w-full bg-gray-950">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={images[0].url} alt={images[0].label} className="h-full w-full object-contain object-center" />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/40 to-transparent" />
                    <span className="absolute bottom-3 left-4 rounded-full bg-black/50 px-3 py-1 text-xs font-medium text-white backdrop-blur-sm">
                      {images[0].label}
                    </span>
                  </div>
                );
              }
              // Multiple images — grid layout
              return (
                <div className={`grid ${images.length === 2 ? "grid-cols-2" : "grid-cols-3"} gap-px bg-gray-200`}>
                  {images.map((img, i) => (
                    <div key={i} className="relative h-36 bg-gray-950">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={img.url} alt={img.label} className="h-full w-full object-contain object-center" />
                      <div className="absolute inset-0 bg-gradient-to-t from-black/50 to-transparent" />
                      <span className="absolute bottom-2 left-2 right-2 truncate rounded-full bg-black/50 px-2 py-0.5 text-center text-[10px] font-medium text-white backdrop-blur-sm">
                        {img.label}
                      </span>
                    </div>
                  ))}
                </div>
              );
            })()}

            {/* Reference header */}
            <div className="border-b border-dashed border-gray-200 bg-gray-50/80 px-6 py-5 text-center">
              <p className="mb-1 text-[11px] font-semibold uppercase tracking-widest text-gray-400">
                {orgType === "event" ? "Order Reference" : "Enrollment Reference"}
              </p>
              <div className="flex items-center justify-center gap-2">
                <span className="font-mono text-2xl font-bold tracking-wider text-[#1a6b3c]">
                  {enrollment.enrollment_ref}
                </span>
              </div>
              <div className="mt-2">
                <CopyButton text={enrollment.enrollment_ref} />
              </div>
              <ETicketEmailNotice
                orgType={enrollment.org_type}
                ticketCount={ticketFetch?.state === "loaded" ? ticketFetch.tickets.length : null}
              />
            </div>

            {/* Order items */}
            <div className="px-6 py-5">
              <h3 className="mb-3 text-[11px] font-semibold uppercase tracking-widest text-gray-400">
                {orgType === "event" ? "Order Details" : <>Order Details / <span className="font-myanmar normal-case tracking-normal">အော်ဒါ အသေးစိတ်</span></>}
              </h3>
              <div className="space-y-3">
                {isCart && enrollment.items ? (
                  enrollment.items.map((item, i) => (
                    <div key={i} className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        {item.image_url ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={item.image_url} alt="" className="h-10 w-10 rounded-lg object-cover ring-1 ring-gray-200" />
                        ) : (
                          <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-50 text-xs font-bold text-emerald-600">
                            {item.quantity}x
                          </span>
                        )}
                        <div>
                          <span className="text-sm font-medium text-gray-800">{item.class_level}</span>
                          {item.image_url && (
                            <span className="block text-xs text-gray-400">Qty: {item.quantity}</span>
                          )}
                        </div>
                      </div>
                      <OrderItemAmount
                        subtotal={item.subtotal}
                        unitPrice={item.fee_amount}
                        quantity={item.quantity}
                        currency={currency}
                      />
                    </div>
                  ))
                ) : (
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      {enrollment.class_image_url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={enrollment.class_image_url} alt="" className="h-10 w-10 rounded-lg object-cover ring-1 ring-gray-200" />
                      ) : (
                        <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-50 text-xs font-bold text-emerald-600">
                          {qty}x
                        </span>
                      )}
                      <div>
                        <span className="text-sm font-medium text-gray-800">{enrollment.class_level}</span>
                        {enrollment.class_image_url && (
                          <span className="block text-xs text-gray-400">Qty: {qty}</span>
                        )}
                      </div>
                    </div>
                    <OrderItemAmount
                      subtotal={totalFee}
                      unitPrice={enrollment.unit_fee_amount}
                      quantity={qty}
                      currency={currency}
                    />
                  </div>
                )}
              </div>
            </div>

            {/* Total */}
            <div className="border-t border-gray-100 bg-gray-50/50 px-6 py-4">
              <div className="mb-2 flex items-center justify-between text-xs text-gray-500">
                <span>Tickets ({ticketCount})</span>
                <span>{formatCurrencySimple(totalFee, currency)}</span>
              </div>
              <DiscountRow
                amount={discount}
                code={enrollment.promo_code}
                currency={currency}
                className="mb-2 flex items-center justify-between text-xs text-gray-500"
              />
              <div className="mb-3 flex items-center justify-between text-xs text-gray-500">
                <span>Online platform fee</span>
                <span>{platformFee > 0 ? formatCurrencySimple(platformFee, currency) : "No fee"}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-gray-600">Total Paid</span>
                <span className="text-lg font-bold text-[#1a6b3c]">{formatCurrencySimple(grandTotal, currency)}</span>
              </div>
            </div>

            {/* Confirmed badge */}
            <div className="border-t border-dashed border-gray-200 px-6 py-4">
              <div className="flex items-center justify-center gap-2">
                <div className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500">
                  <svg className="h-3 w-3 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                  </svg>
                </div>
                <span className="text-sm font-semibold text-emerald-700">{enrollment.status_label_en}</span>
                {orgType !== "event" && (
                  <span className="font-myanmar text-sm text-emerald-600">/ {enrollment.status_label_mm}</span>
                )}
              </div>
            </div>
          </div>

          {/* ── Download receipt button ─────────────────────────────── */}
          <DownloadReceiptButton
            enrollment={enrollment}
            orgType={orgType}
            totalFee={totalFee}
            discount={discount}
            platformFee={platformFee}
            feeFormatted={feeEn}
            isCart={isCart}
            ticketFetch={ticketFetch}
            qrMap={qrMap}
            qrError={qrError}
          />
        </>
      ) : (
        <>
          {/* ══════════════════════════════════════════════════════════
              NON-CONFIRMED STATES — pending / partial / under_review
             ══════════════════════════════════════════════════════════ */}

          {/* ── Header ──────────────────────────────────────────────── */}
          <div className="mb-8 text-center">
            <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-green-100">
              <svg className="h-8 w-8 text-green-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <h1 className="text-2xl font-bold text-gray-900">
              {orgType === "event" ? "Order Submitted!" : "Enrollment Submitted!"}
            </h1>
            {orgType !== "event" && (
              <p className="font-myanmar mt-1 text-lg text-gray-600">
                စာရင်းသွင်းမှု အောင်မြင်ပြီ
              </p>
            )}
          </div>

          {/* ── Partial payment banner ──────────────────────────────── */}
          {isPartialReUpload && <PartialPaymentBanner enrollment={enrollment} />}

          {/* ── Order summary (high priority for end user) ────────── */}
          <div className="mb-6 rounded-xl border border-gray-200 bg-white p-5">
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-gray-500">
              {orgType === "event" ? "Order Summary" : <>Order Summary / <span className="font-myanmar normal-case">အော်ဒါ အကျဉ်းချုပ်</span></>}
            </h3>
            <div className="space-y-2">
              {isCart && enrollment.items ? (
                enrollment.items.map((item, i) => (
                  <div key={i} className="flex justify-between text-sm">
                    <span className="text-gray-700">
                      {item.class_level} &times; {item.quantity}
                    </span>
                    <span className="font-medium text-gray-900">
                      {formatCurrencySimple(item.subtotal, currency)}
                    </span>
                  </div>
                ))
              ) : (
                <div className="flex justify-between text-sm">
                  <span className="text-gray-700">
                    {enrollment.class_level} &times; {qty}
                  </span>
                  <span className="font-medium text-gray-900">
                    {formatCurrencySimple(totalFee, currency)}
                  </span>
                </div>
              )}
              <DiscountRow
                amount={discount}
                code={enrollment.promo_code}
                currency={currency}
                className="flex justify-between text-sm text-gray-700"
              />
              {platformFee > 0 && (
                <div className="flex justify-between text-sm">
                  <span className="text-gray-700">Online Platform Fee / <span className="font-myanmar">အွန်လိုင်း ဝန်ဆောင်ခ</span></span>
                  <span className="font-medium text-gray-900">{formatCurrencySimple(platformFee, currency)}</span>
                </div>
              )}
              <div className="border-t pt-2 mt-2 flex justify-between font-semibold text-gray-900">
                <span>Total</span>
                <span>{formatCurrencySimple(grandTotal, currency)}</span>
              </div>
            </div>
            <PromoCodeBox
              orderRef={enrollment.enrollment_ref}
              available={enrollment.promo_available}
              code={enrollment.promo_code}
              locked={enrollment.price_locked || enrollment.status !== "pending_payment"}
              disabled={timerExpired || stripeLoading || hitpayLoading}
              onChanged={() => {
                // These may have asked for the code again.
                setStripeError(null);
                setHitpayError(null);
                return reloadOrder();
              }}
            />
          </div>

          {/* ── Pay via Stripe ─────────────────────────────────────── */}
            {enrollment.payment_mode === "stripe" && (enrollment.status === "pending_payment" || enrollment.status === "partial_payment") && (
              <div className="rounded-2xl border border-gray-100 bg-white p-5 shadow-sm">
                {stripeReturn === "success" ? (
                  <div className="text-center py-4">
                    <div className="mx-auto mb-3 h-10 w-10 animate-spin rounded-full border-4 border-gray-200 border-t-[#635bff]" />
                    <h3 className="text-base font-bold text-gray-900 mb-1">Verifying Payment...</h3>
                    <p className="text-sm text-gray-500">Your payment is being confirmed. This usually takes a few seconds.</p>
                  </div>
                ) : (
                  <>
                    <h3 className="text-base font-bold text-gray-900 mb-1">
                      Pay with Card
                    </h3>
                    <p className="text-sm text-gray-500 mb-4">
                      You will be redirected to a secure payment page.
                    </p>

                    {stripeReturn === "cancelled" && (
                      <div className="mb-3 rounded-lg bg-yellow-50 px-3 py-2 text-sm text-yellow-700">
                        Payment was cancelled. You can try again below.
                      </div>
                    )}

                    {stripeError && (
                      <div className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
                        {stripeError}
                      </div>
                    )}

                    <button
                      onClick={handleStripeCheckout}
                      disabled={stripeLoading}
                      className="w-full rounded-xl bg-[#635bff] px-4 py-3 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-[#5347d9] disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {stripeLoading ? "Redirecting..." : "Pay Now"}
                    </button>

                    <p className="mt-2 text-center text-xs text-gray-400">
                      Powered by Stripe — secure card payment
                    </p>
                  </>
                )}
              </div>
            )}

          {/* ── Pay via HitPay ──────────────────────────────────────── */}
          {enrollment.payment_mode === "hitpay" && (enrollment.status === "pending_payment" || enrollment.status === "partial_payment") && (
            <div className="rounded-2xl border border-gray-100 bg-white p-5 shadow-sm">

              {/* Return banner */}
              {hitpayReturn === "success" && (
                <div className="mb-4 rounded-lg bg-blue-50 px-3 py-2.5 text-sm text-blue-700 text-center">
                  Payment received — confirming your enrollment…
                </div>
              )}

              {/* Tab selector */}
              <div className="flex gap-2 mb-4">
                <button
                  onClick={() => { setHitpayTab("paynow"); setHitpayQrImage(null); setHitpayError(null); setHitpayPolling(false); }}
                  className={`flex-1 rounded-lg py-2 text-sm font-semibold transition-colors ${
                    hitpayTab === "paynow"
                      ? "bg-[#1a3f8a] text-white"
                      : "bg-gray-100 text-gray-600 hover:bg-gray-200"
                  }`}
                >
                  PayNow
                </button>
                <button
                  onClick={() => { setHitpayTab("card"); setHitpayQrImage(null); setHitpayError(null); setHitpayPolling(false); }}
                  className={`flex-1 rounded-lg py-2 text-sm font-semibold transition-colors ${
                    hitpayTab === "card"
                      ? "bg-[#1a3f8a] text-white"
                      : "bg-gray-100 text-gray-600 hover:bg-gray-200"
                  }`}
                >
                  Card
                </button>
              </div>

              {/* Error */}
              {hitpayError && (
                <div className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
                  {hitpayError}
                </div>
              )}

              {/* PayNow tab */}
              {hitpayTab === "paynow" && (
                <>
                  {hitpayQrImage ? (
                    <div className="text-center">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={hitpayQrImage} alt="PayNow QR Code" className="mx-auto rounded-lg" width={280} height={280} />
                      <p className="mt-2 text-xs text-gray-500">Scan with your banking app (PayNow)</p>
                      <PayNowQrSaveButton imageUrl={hitpayQrImage} enrollmentRef={params.ref as string} />
                      <button
                        onClick={() => { setHitpayQrImage(null); setHitpayPolling(false); }}
                        className="mt-3 text-xs text-gray-400 underline"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <>
                      <p className="text-sm text-gray-500 mb-4">
                        Generate a PayNow QR code and scan it with your banking app to pay instantly.
                      </p>
                      <button
                        onClick={handleHitPayPayNow}
                        disabled={hitpayLoading}
                        className="w-full rounded-xl bg-[#1a3f8a] px-4 py-3 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-blue-900 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {hitpayLoading ? "Generating QR…" : "Generate PayNow QR"}
                      </button>
                    </>
                  )}
                </>
              )}

              {/* Card tab */}
              {hitpayTab === "card" && (
                <>
                  <p className="text-sm text-gray-500 mb-4">
                    You will be redirected to a secure payment page to pay by Visa or Mastercard.
                  </p>
                  <button
                    onClick={handleHitPayCard}
                    disabled={hitpayLoading}
                    className="w-full rounded-xl bg-[#1a3f8a] px-4 py-3 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-blue-900 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {hitpayLoading ? "Redirecting…" : "Pay by Card"}
                  </button>
                  <p className="mt-2 text-center text-xs text-gray-400">
                    Powered by HitPay — secure card payment
                  </p>
                </>
              )}
            </div>
          )}

          {/* ── Pay via PayPay ──────────────────────────────────── */}
          {showUpload && paymentMode === "paypay" && (
            <div className={`mb-6 rounded-xl border-2 p-5 text-center shadow-sm ${
              timerExpired
                ? "border-gray-300 bg-gray-400"
                : "border-[#ff0033] bg-[#ff0033]"
            }`}>
              <p className="text-sm text-white/80">
                {timerExpired
                  ? "Payment time has expired"
                  : "Pay to complete your enrollment"}
              </p>
              <p className="mt-1 text-3xl font-bold font-mono text-white">
                {isPartialReUpload && enrollment.payment?.remaining_amount
                  ? formatCurrencySimple(enrollment.payment.remaining_amount, currency)
                  : formatCurrencySimple(grandTotal, currency)}
              </p>
              <button
                onClick={() => setShowQRModal(true)}
                disabled={timerExpired}
                className={`mt-4 flex w-full items-center justify-center gap-3 rounded-lg py-3.5 text-base font-semibold transition-colors ${
                  timerExpired
                    ? "bg-white/50 text-gray-400 cursor-not-allowed"
                    : "bg-white text-[#ff0033] hover:bg-white/90"
                }`}
              >
                <span className="text-xl font-bold">PayPay</span>
                <div>
                  <span className="block">{timerExpired ? "Payment Expired" : "Pay with PayPay"}</span>
                </div>
              </button>
              {timerExpired && enrollment.intake_slug && (
                <div className="mt-4 rounded-lg bg-white/20 px-4 py-3">
                  <p className="text-sm text-white">
                    Your spot has been released. Enroll again to secure a new one.
                  </p>
                  <a
                    href={`/enroll/${encodeURIComponent(enrollment.intake_slug)}`}
                    className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg bg-white py-3 text-sm font-semibold text-[#1a6b3c] hover:bg-white/90 transition-colors"
                  >
                    Enroll Again
                  </a>
                </div>
              )}
            </div>
          )}

          {/* ── Pay via MMQR (high priority for owner) ────────────── */}
          {showUpload && paymentMode === "mmqr" && (
            <div className={`mb-6 rounded-xl border-2 p-5 text-center shadow-sm ${
              timerExpired
                ? "border-gray-300 bg-gray-400"
                : "border-[#1a3f8a] bg-[#1a3f8a]"
            }`}>
              <p className="text-sm text-white/80">
                {timerExpired
                  ? (orgType === "event" ? "Payment time has expired" : <>Payment time has expired / <span className="font-myanmar">ငွေပေးချေချိန် ကုန်သွားပါပြီ</span></>)
                  : (orgType === "event" ? "Pay to complete your order" : <>Pay to complete your enrollment / <span className="font-myanmar">ငွေပေးချေပြီး အပြီးသတ်ပါ</span></>)}
              </p>
              <p className="mt-1 text-3xl font-bold font-mono text-white">
                {isPartialReUpload && enrollment.payment?.remaining_amount ? formatCurrencySimple(enrollment.payment.remaining_amount, currency) : formatCurrencySimple(grandTotal, currency)}
              </p>
              <button
                onClick={() => setShowQRModal(true)}
                disabled={timerExpired}
                className={`mt-4 flex w-full items-center justify-center gap-3 rounded-lg py-3.5 text-base font-semibold transition-colors ${
                  timerExpired
                    ? "bg-white/50 text-gray-400 cursor-not-allowed"
                    : "bg-white text-[#1a3f8a] hover:bg-white/90"
                }`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/mmqr-logo.png" alt="MyanmarPay MMQR" className={`h-8 w-auto ${timerExpired ? "opacity-40" : ""}`} />
                <div>
                  <span className="block">{timerExpired ? "Payment Expired" : "Pay Instantly via MMQR"}</span>
                  <span className={`font-myanmar block text-xs font-normal ${timerExpired ? "text-gray-400" : "text-[#1a3f8a]/70"}`}>
                    {timerExpired ? "ငွေပေးချေချိန် ကုန်သွားပါပြီ" : "MMQR ဖြင့် ချက်ချင်း ငွေပေးချေမည်"}
                  </span>
                </div>
              </button>
              {timerExpired && enrollment.intake_slug && (
                <div className="mt-4 rounded-lg bg-white/20 px-4 py-3">
                  <p className="text-sm text-white">
                    {orgType === "event"
                      ? "Your spot has been released. Place a new order to try again."
                      : <>Your spot has been released. Enroll again to secure a new one.</>}
                  </p>
                  {orgType !== "event" && (
                    <p className="font-myanmar mt-1 text-xs text-white/70">
                      သင့်နေရာ ပြန်လွတ်သွားပါပြီ။ နေရာအသစ် ရယူရန် ပြန်လည်စာရင်းသွင်းပါ။
                    </p>
                  )}
                  <a
                    href={`/enroll/${encodeURIComponent(enrollment.intake_slug)}`}
                    className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg bg-white py-3 text-sm font-semibold text-[#1a6b3c] hover:bg-white/90 transition-colors"
                  >
                    <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                    </svg>
                    {orgType === "event" ? "Place New Order" : "Enroll Again"}
                  </a>
                </div>
              )}
            </div>
          )}

          {/* ── Enrollment reference (compact, secondary) ─────────── */}
          <div className="mb-6 flex items-center justify-between rounded-lg bg-gray-50 border border-gray-200 px-4 py-3">
            <div className="min-w-0">
              <p className="text-xs text-gray-500">
                {orgType === "event" ? "Reference" : "Ref"}
              </p>
              <p className="font-mono text-lg font-bold text-gray-800 truncate">
                {enrollment.enrollment_ref}
              </p>
            </div>
            <CopyButton text={enrollment.enrollment_ref} size="small" />
          </div>

          {/* ── Payment deadline countdown (subtle, secondary) ────── */}
          {showUpload && enrollment.enrolled_at && enrollment.auto_cancel_minutes != null && enrollment.auto_cancel_minutes > 0 && (
            <PaymentCountdown
              enrolledAt={enrollment.enrolled_at}
              autoCancelMinutes={enrollment.auto_cancel_minutes}
              onExpire={() => setTimerExpired(true)}
            />
          )}
        </>
      )}

      {/* ── Payment instructions (bank transfer only) ────────────── */}
      {showUpload && paymentMode === "bank_transfer" && (
        <div className="mb-8">
          <h2 className="mb-5 text-lg font-semibold text-gray-900">
            {orgType === "event"
              ? "How to Pay"
              : <>How to Pay / <span className="font-myanmar">ငွေပေးချေနည်း</span></>}
          </h2>

          <ol className="space-y-4">
            <li className="flex gap-3">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-bold text-white" style={{ backgroundColor: primaryColor }}>
                1
              </span>
              <div className="text-sm text-gray-700">
                <p>
                  Transfer{" "}
                  <span className="font-semibold text-gray-900">
                    {isPartialReUpload && enrollment.payment?.remaining_amount
                      ? formatCurrencySimple(enrollment.payment.remaining_amount, currency)
                      : feeEn}
                  </span>{" "}
                  to one of the accounts below
                </p>
                {orgType !== "event" && currency === "MMK" && (
                  <p className="font-myanmar mt-1 text-gray-500">
                    အောက်ပါ အကောင့်များသို့{" "}
                    <span className="font-semibold text-gray-700">
                      {isPartialReUpload && enrollment.payment?.remaining_amount
                        ? formatAmount(enrollment.payment.remaining_amount) + " ကျပ်"
                        : feeMm ? feeMm + " ကျပ်" : feeEn}
                    </span>{" "}
                    လွှဲပါ
                  </p>
                )}
              </div>
            </li>

            <li className="flex gap-3">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-bold text-white" style={{ backgroundColor: primaryColor }}>
                2
              </span>
              <div className="text-sm text-gray-700">
                <p>
                  {paymentPageCopy(orgType).transferNotePrefix}{" "}
                  <span className="font-mono font-bold text-red-600">{enrollment.enrollment_ref}</span>{" "}
                  as the transfer note
                </p>
                {orgType !== "event" && (
                  <p className="font-myanmar mt-1 text-gray-500">
                    ငွေလွှဲမှတ်ချက်တွင်{" "}
                    <span className="font-mono font-bold text-red-600">{enrollment.enrollment_ref}</span>{" "}
                    ကို ထည့်ပါ
                  </p>
                )}
              </div>
            </li>

            <li className="flex gap-3">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-bold text-white" style={{ backgroundColor: primaryColor }}>
                3
              </span>
              <div className="text-sm text-gray-700">
                <p>Take a screenshot of the transfer confirmation</p>
                {orgType !== "event" && (
                  <p className="font-myanmar mt-1 text-gray-500">
                    ငွေလွှဲပြီးကြောင်း ဓာတ်ပုံ ရိုက်ပါ
                  </p>
                )}
              </div>
            </li>

            <li className="flex gap-3">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-bold text-white" style={{ backgroundColor: primaryColor }}>
                4
              </span>
              <div className="text-sm text-gray-700">
                <p>Upload the screenshot(s) below</p>
                {orgType !== "event" && (
                  <p className="font-myanmar mt-1 text-gray-500">
                    အောက်တွင် ဓာတ်ပုံ တင်သွင်းပါ
                  </p>
                )}
              </div>
            </li>
          </ol>
        </div>
      )}

      {/* ── MMQR Payment Modal ────────────────────────────────── */}
      {showQRModal && enrollment && (
        <QRPaymentModal
          enrollmentRef={enrollment.enrollment_ref}
          amount={amountDue(enrollment)}
          onAmountChanged={refreshOrder}
          studentName={enrollment.student_name_en}
          receiverName={schoolName}
          provider={paymentMode === "paypay" ? "paypay" : mmqrProvider}
          onSuccess={() => {
            setShowQRModal(false);
            refreshOrder();
          }}
          onClose={() => {
            setShowQRModal(false);
            refreshOrder(); // payment has started, so the promo code is now fixed
          }}
        />
      )}

      {/* ── Bank accounts (bank transfer only) ─────────────────── */}
      {showUpload && paymentMode === "bank_transfer" && bankAccounts.length > 0 && (
        <div className="mb-8">
          <h3 className="mb-4 text-sm font-semibold uppercase tracking-wide text-gray-500">
            Bank Accounts{orgType !== "event" && <> / <span className="font-myanmar normal-case">ဘဏ်အကောင့်များ</span></>}
          </h3>
          <div className="space-y-3">
            {bankAccounts.map((account, i) => (
              <div
                key={i}
                className="rounded-xl border border-gray-200 bg-white p-4"
              >
                <div className="flex items-center justify-between">
                  <div>
                    <span
                      className={`mb-1.5 inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                        BANK_COLORS[account.bank_name] ?? "bg-gray-100 text-gray-700"
                      }`}
                    >
                      {account.bank_name}
                    </span>
                    <p className="text-sm font-medium text-gray-900">{account.account_holder}</p>
                    {account.account_number && (
                      <p className="font-mono text-sm text-gray-600">{account.account_number}</p>
                    )}
                  </div>
                  {!account.qr_code_url && account.account_number && (
                    <CopyButton text={account.account_number} size="small" />
                  )}
                </div>
                {account.qr_code_url && (
                  <div className="mt-3 flex flex-col items-center gap-2">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={account.qr_code_url}
                      alt={`${account.bank_name} QR Code`}
                      className="w-full max-w-xs rounded-lg border border-gray-100 object-contain bg-white"
                    />
                    {account.account_number && (
                      <CopyButton text={account.account_number} size="small" />
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Upload payment screenshot section ──────────────────── */}
      {/* ── Upload payment screenshot (bank transfer only) ────── */}
      {showUpload && paymentMode === "bank_transfer" && (
        <>
          <a
            href="#upload-section"
            className="mb-8 flex w-full items-center justify-center gap-2 rounded-lg border-2 bg-white py-3 text-sm font-semibold transition-colors"
            style={{ borderColor: primaryColor, color: primaryColor }}
          >
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
            </svg>
            {isPartialReUpload
              ? "Upload Additional Receipt"
              : orgType === "event"
                ? "Upload Payment Screenshot"
                : <>Upload Payment Screenshot / <span className="font-myanmar">ငွေလွှဲပြေစာ တင်သွင်းမည်</span></>}
          </a>

          <div className="border-t border-gray-200 pt-8">
            <UploadSection
              orgType={orgType}
              enrollmentRef={enrollment.enrollment_ref}
              onUploadSuccess={refreshOrder}
              amountDue={amountDue(enrollment)}
              onAmountChanged={refreshOrder}
              isPartialReUpload={isPartialReUpload}
            />
          </div>
        </>
      )}

      {/* ── Status box (non-confirmed, non-upload states) ───────── */}
      {!showUpload && !isConfirmed && (
        <div className="rounded-xl border border-blue-200 bg-blue-50 p-5 text-center">
          <p className="font-semibold text-blue-800">{enrollment.status_label_en}</p>
          <p className="font-myanmar mt-1 text-sm text-blue-700">{enrollment.status_label_mm}</p>
          {enrollment.status === "under_review" && (
            <div className="mt-4 pt-3 border-t border-blue-200">
              <div className="flex items-center justify-center gap-2 text-sm text-blue-700">
                <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
                <span>Payment verification usually takes 1–2 hours during business hours.</span>
              </div>
              <p className="font-myanmar mt-1 text-xs text-blue-600">
                ငွေပေးချေမှု အတည်ပြုခြင်းသည် ရုံးချိန်အတွင်း ၁-၂ နာရီ ကြာမြင့်ပါသည်။
              </p>
              <p className="mt-2 text-xs text-blue-500">
                You will receive a confirmation once your payment is verified. Thank you for your patience!
              </p>
              <p className="font-myanmar mt-0.5 text-xs text-blue-500">
                ငွေပေးချေမှု အတည်ပြုပြီးပါက အကြောင်းကြားပေးပါမည်။ စိတ်ရှည်ပေးပါ!
              </p>
            </div>
          )}
        </div>
      )}

      {/* ── Other tickets promotion (only on submitted/status view) ── */}
      {!showUpload && availableClasses.length > 0 && enrollment.intake_slug && (
        <div className="mt-8 rounded-xl border border-gray-200 bg-white p-5">
          <h3 className="mb-1 text-sm font-semibold text-gray-900">
            {orgType === "event" ? "Other Tickets Available" : "Other Classes Available"}
          </h3>
          <p className="mb-4 text-xs text-gray-500">
            {orgType === "event"
              ? "Check out more ticket types for this event!"
              : "Explore other classes you can enroll in."}
          </p>
          <div className="space-y-2">
            {availableClasses.map((cls) => (
              <div key={cls.id} className="flex items-center justify-between rounded-lg border border-gray-100 bg-gray-50 px-4 py-3">
                <div>
                  <p className="text-sm font-medium text-gray-900">{cls.level}</p>
                  <p className="text-xs text-gray-500">{cls.fee_formatted} &middot; {cls.seat_remaining} left</p>
                </div>
                <a
                  href={`/enroll/${encodeURIComponent(enrollment.intake_slug!)}`}
                  className="rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors"
                  style={{ backgroundColor: primaryColor, color: readableTextColor(primaryColor) }}
                >
                  {orgType === "event" ? "Get Tickets" : "Enroll"}
                </a>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Connect Telegram for updates ────── */}
      {enrollment?.telegram_bot_username && enrollment.status !== "pending_payment" && (
        <TelegramConnectButton enrollmentRef={enrollment.enrollment_ref} classLevel={enrollment.class_level ?? paymentPageCopy(orgType).itemFallback} />
      )}

      </main>
    </div>
  );
}
