"use client";

import { useEffect, useState, useRef, useCallback } from "react";
import QRCode from "qrcode";
import { formatCurrencySimple } from "@/lib/utils";
import MmqrCard from "@/components/payments/MmqrCard";
import CbMmqrCard from "@/components/payments/CbMmqrCard";
import { renderCardPng } from "@/components/payments/mmqrCardImage";
import { changedAmounts } from "@/lib/payments/amountChanged";

// ─── Types ────────────────────────────────────────────────────────────────────

type QRProvider = "mmpay" | "abank" | "paypay" | "kbzpay" | "cbmmqr";

/** The create/status route for a provider. Exported for the dispatch test. */
export function paymentApiBase(provider: QRProvider): string {
  switch (provider) {
    case "abank": return "/api/public/payments/abank";
    case "paypay": return "/api/public/payments/paypay";
    case "kbzpay": return "/api/public/payments/kbzpay";
    case "cbmmqr": return "/api/public/payments/cbmmqr";
    default: return "/api/public/payments/mmpay";
  }
}

// ─── Creation-response interpretation ───────────────────────────────────────
// Exported and pure so the decision can be tested without a DOM (this project
// has no jsdom; component tests use renderToStaticMarkup and cannot run
// effects).
//
// KBZPay's creation route has TWO success shapes, discriminated by `status`
// (spec §5.1a). The already_paid one carries no qr and no orderId, and it MUST
// be recognised before anything reads data.qr: treating it as a QR response
// sets qrData/orderId to undefined, renders an empty QR panel, and then polls
// /status?ref=undefined every 5s for 10 minutes before declaring the code
// expired — showing a blank code, then an expiry error, to a student who has
// already paid.
//
// ABank, MMPay and PayPay never send `status`, so they fall through unchanged.
export type CreateResponse =
  | { kind: "already_paid" }
  | { kind: "qr"; qrSource: string; orderId: string; expiresAt?: string; serverNow?: string };

export function interpretCreateResponse(data: {
  status?: string;
  qr?: string;
  url?: string;
  orderId?: string;
  expiresAt?: string;
  serverNow?: string;
}): CreateResponse | null {
  if (data?.status === "already_paid") return { kind: "already_paid" };

  const qrSource = data?.qr ?? data?.url;
  if (!qrSource || !data?.orderId) return null;

  // Only CB sends expiresAt / serverNow; every other provider keeps the old shape.
  const out: CreateResponse = { kind: "qr", qrSource, orderId: data.orderId };
  if (typeof data.expiresAt === "string") out.expiresAt = data.expiresAt;
  if (typeof data.serverNow === "string") out.serverNow = data.serverNow;
  return out;
}

/**
 * When the QR stops being payable, on THIS device's clock. CB's expiry is
 * server time; a phone clock minutes off would otherwise show a live QR as
 * expired (or the reverse). With serverNow the remaining time is
 * expiresAt - serverNow, counted from the device's now. No serverNow: the
 * raw expiry. No parsable expiry: no countdown.
 */
export function localExpiryMs(
  expiresAt: string | null | undefined,
  serverNow: string | null | undefined,
  nowMs: number,
): number | null {
  const exp = Date.parse(expiresAt ?? "");
  if (!Number.isFinite(exp)) return null;
  const srv = Date.parse(serverNow ?? "");
  return Number.isFinite(srv) ? nowMs + (exp - srv) : exp;
}

/** Countdown under a CB card. Pure, for tests; the component ticks `now`. */
export function qrCountdown(expiresAtMs: number | null, nowMs: number): { expired: boolean; label: string | null } {
  if (expiresAtMs === null) return { expired: false, label: null };
  const left = Math.ceil((expiresAtMs - nowMs) / 1000);
  if (left <= 0) return { expired: true, label: null };
  return { expired: false, label: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` };
}

/**
 * The error view's heading. For CB, no order on screen means the QR was never
 * created: the buyer has not tried to pay, and "Payment Failed" reads as if
 * money moved. Every other provider keeps its old heading.
 */
export function errorHeading(provider: QRProvider, orderId: string | null): { en: string; my: string } {
  if (provider === "cbmmqr" && orderId === null) {
    return { en: "QR code not available", my: "QR ကုဒ် မရရှိနိုင်သေးပါ။" };
  }
  return { en: "Payment Failed", my: "ငွေပေးချေမှု မအောင်မြင်ပါ" };
}

interface QRPaymentModalProps {
  enrollmentRef: string;
  amount: number;
  currency?: string;
  studentName: string;
  /**
   * Who receives the money — the merchant, never the payer. Required because
   * MyanmarPay's brand guideline puts the receiver on the card, and defaulting
   * it would risk quietly printing the student's name in that slot.
   */
  receiverName: string;
  onSuccess: () => void;
  onClose: () => void;
  /** The order's amount is no longer `amount`; the parent shows the new one. */
  onAmountChanged?: (amountDue: number) => void;
  provider?: QRProvider;
}

type ModalState = "loading" | "qr" | "success" | "error";

// ─── Component ────────────────────────────────────────────────────────────────

export default function QRPaymentModal({
  enrollmentRef,
  amount,
  currency = "MMK",
  studentName,
  receiverName,
  onSuccess,
  onClose,
  onAmountChanged,
  provider = "mmpay",
}: QRPaymentModalProps) {
  const apiBase = paymentApiBase(provider);
  // The wallet mark that belongs at the centre of the QR, if any. Provider
  // specific on purpose: an ABank or MMPay tenant must not display KBZPay's.
  const providerLogoUrl =
    provider === "kbzpay" ? "/kbzpay-logo.png" : provider === "cbmmqr" ? "/cbmmqr/cb-bank-icon.png" : null;

  const [state, setState] = useState<ModalState>("loading");
  const [qrData, setQrData] = useState<string | null>(null);
  const [orderId, setOrderId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [qrImageUrl, setQrImageUrl] = useState<string | null>(null);
  // CB only: when the QR on screen stops being payable, and a clock that ticks
  // once a second while it is shown so the countdown and expiry view update.
  const [qrExpiresAtMs, setQrExpiresAtMs] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [saveFailed, setSaveFailed] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const slowTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Which poller is current. Each startPolling bumps it; a status answer from
  // an older poller is dropped, so the old QR's request can never touch a new QR.
  const pollGenRef = useRef(0);
  // Set once the payment is known to be paid. A CB retry keeps polling the old
  // QR while the new one is being created; if the old one turns out paid, the
  // in-flight retry must not replace the success screen.
  const paidRef = useRef(false);
  // The parent passes an inline arrow at both call sites, so `onSuccess` is a
  // new function on every parent render — and the payment page re-renders on
  // every status poll. Holding it in a ref keeps the effects below from
  // depending on an identity that churns, which was minting a fresh KBZPay
  // order each time and superseding the one on screen.
  const onSuccessRef = useRef(onSuccess);
  useEffect(() => {
    onSuccessRef.current = onSuccess;
  }, [onSuccess]);

  // Refs for the same reason: a new amount must not create an order by itself.
  // The buyer presses Try again, and that request carries the new amount.
  const expectedRef = useRef(amount);
  const onAmountChangedRef = useRef(onAmountChanged);
  useEffect(() => {
    expectedRef.current = amount;
    onAmountChangedRef.current = onAmountChanged;
  }, [amount, onAmountChanged]);

  const showCreateError = useCallback(
    (body: { message?: string }) => {
      const changed = changedAmounts(body);
      if (changed) {
        expectedRef.current = changed.amount_due;
        onAmountChangedRef.current?.(changed.amount_due);
      }
      const message = body.message || "Failed to generate QR code.";
      setErrorMsg(changed ? `${message} (${formatCurrencySimple(changed.amount_due, currency)})` : message);
      setState("error");
    },
    [currency],
  );

  // Creation must happen once per enrollment, not once per effect run. React
  // StrictMode double-invokes effects in development, which produced two
  // orders seconds apart with the first left SUPERSEDED or FAILED — and the
  // modal then polled the dead one and showed "Payment Failed / Retry" over a
  // perfectly good QR.
  const createdForRef = useRef<string | null>(null);

  const [paypayUrl, setPaypayUrl] = useState<string | null>(null);
  const [paypayDeeplink, setPaypayDeeplink] = useState<string | null>(null);

  // ── Close on Escape ────────────────────────────────────────
  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [onClose]);

  // ── CB countdown clock ─────────────────────────────────────
  // Ticks only while a CB QR is live; once expired there is nothing to count.
  const cbQrExpired = qrCountdown(qrExpiresAtMs, nowMs).expired;
  useEffect(() => {
    if (provider !== "cbmmqr" || state !== "qr" || qrExpiresAtMs === null || cbQrExpired) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [provider, state, qrExpiresAtMs, cbQrExpired]);

  // ── Stop every poll timer ──────────────────────────────────
  // One place, used everywhere a poller ends and before any new one starts.
  // Clearing only pollRef (as retry used to) left the previous QR's 2-minute
  // timer to replace the new QR's poller and its 10-minute timer to force the
  // new QR into "expired".
  const stopPolling = useCallback(() => {
    if (pollRef.current) clearInterval(pollRef.current);
    if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    if (slowTimerRef.current) clearTimeout(slowTimerRef.current);
    pollRef.current = null;
    pollTimerRef.current = null;
    slowTimerRef.current = null;
  }, []);

  // ── Cleanup polling + timers on unmount ────────────────────
  useEffect(() => {
    return () => {
      stopPolling();
    };
  }, [stopPolling]);

  // ── Smart polling: 5s for 2min → 15s until 10min → stop ────

  const startPolling = useCallback(
    (paymentRef: string) => {
      stopPolling();
      const gen = ++pollGenRef.current;
      const pollFn = async () => {
        try {
          const res = await fetch(
            `${apiBase}/status?ref=${encodeURIComponent(paymentRef)}`,
          );
          if (gen !== pollGenRef.current) return;
          if (!res.ok) return;
          const data = await res.json();
          if (gen !== pollGenRef.current) return;

          // PayPay returns paypay_status, MMQR returns mmqr_status
          const status = data.paypay_status ?? data.mmqr_status;

          if (status === "SUCCESS" || status === "COMPLETED") {
            stopPolling();
            paidRef.current = true;
            setState("success");
            onSuccessRef.current();
          } else if (status === "FAILED" || status === "CANCELED" || status === "EXPIRED") {
            stopPolling();
            setState("error");
            setErrorMsg(
              status === "EXPIRED"
                ? "Payment has expired. Please try again."
                : "Payment was declined. Please try again.",
            );
          }
        } catch {
          // Ignore polling errors — will retry next interval
        }
      };

      // Phase 1: poll every 5s
      pollRef.current = setInterval(pollFn, 5000);

      // Phase 2: after 2 min, slow down to 15s
      slowTimerRef.current = setTimeout(() => {
        if (pollRef.current) clearInterval(pollRef.current);
        pollRef.current = setInterval(pollFn, 15000);
      }, 2 * 60 * 1000);

      // Phase 3: after 10 min, stop and show expiry
      pollTimerRef.current = setTimeout(() => {
        stopPolling();
        setState("error");
        setErrorMsg("QR code has expired. Please try again.");
      }, 10 * 60 * 1000);
    },
    [apiBase, stopPolling],
  );

  // ── Create payment on mount ────────────────────────────────
  useEffect(() => {
    if (createdForRef.current === enrollmentRef) return;
    createdForRef.current = enrollmentRef;

    async function createPayment() {
      setState("loading");
      try {
        const res = await fetch(apiBase, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enrollmentRef, expected_total: expectedRef.current }),
        });

        if (!res.ok) {
          showCreateError(await res.json().catch(() => ({})));
          return;
        }

        const data = await res.json();
        console.log("[QRPaymentModal] API response:", data);

        const interpreted = interpretCreateResponse(data);

        // The previous order turned out to be paid (spec §5.1a). Show success
        // and start NO poller — there is no order to poll for.
        if (interpreted?.kind === "already_paid") {
          paidRef.current = true;
          setState("success");
          onSuccessRef.current();
          return;
        }

        if (!interpreted) {
          setErrorMsg("Failed to generate QR code.");
          setState("error");
          return;
        }

        // PayPay returns a URL, MMQR returns a QR string
        const qrSource = interpreted.qrSource;
        setQrData(qrSource);
        setOrderId(interpreted.orderId);
        {
          const now = Date.now();
          setQrExpiresAtMs(localExpiryMs(interpreted.expiresAt, interpreted.serverNow, now));
          setNowMs(now);
        }

        // Generate QR image from either EMVCo string or PayPay URL
        if (qrSource) {
          try {
            const dataUrl = await QRCode.toDataURL(qrSource, {
              // CB's QR at level H has about 85 modules a side: 280 would blur it.
              width: provider === "cbmmqr" ? 840 : 280,
              margin: 2,
              // A centre mark destroys modules; H recovers ~30% of them.
              errorCorrectionLevel: providerLogoUrl ? "H" : "M",
            });
            setQrImageUrl(dataUrl);
          } catch {
            console.error("[QRPaymentModal] QR render failed");
          }
        }

        // Store PayPay-specific URLs for direct-open button
        if (data.url) setPaypayUrl(data.url);
        if (data.deeplink) setPaypayDeeplink(data.deeplink);

        setState("qr");
        startPolling(interpreted.orderId);
      } catch {
        setErrorMsg("Network error. Please check your connection.");
        setState("error");
      }
    }

    createPayment();
    // onSuccess is listed because the already_paid branch calls it directly.
    // This does not change when the effect re-runs: startPolling is already a
    // dependency and is itself a useCallback over [onSuccess, apiBase], so an
    // unstable onSuccess already re-triggered this effect through it.
  }, [enrollmentRef, startPolling, apiBase, providerLogoUrl, provider, showCreateError]);

  function handleRetry() {
    // The old poller is NOT stopped here: startPolling stops it when the new QR
    // is shown. Until then a CB payment made on the old QR still turns into
    // SUCCESS (spec §7.2). If the retry fails, CB keeps polling the old QR;
    // every other provider stops, as it did before.
    const failRetry = () => {
      if (provider !== "cbmmqr") stopPolling();
    };
    setQrData(null);
    setOrderId(null);
    setErrorMsg("");
    setState("loading");

    // Re-trigger by re-mounting effect — force with key change
    // Instead, just call createPayment inline
    (async () => {
      try {
        const res = await fetch(apiBase, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enrollmentRef, expected_total: expectedRef.current }),
        });
        if (paidRef.current) return;

        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          if (paidRef.current) return;
          failRetry();
          showCreateError(body);
          return;
        }

        const data = await res.json();
        if (paidRef.current) return;
        const interpreted = interpretCreateResponse(data);

        // Same already-paid branch as the mount effect. Retry is a second
        // entry point into the identical decision, and omitting it here would
        // leave the blank-QR-then-expiry path alive for anyone who pressed
        // "Try again" (spec §5.1a).
        if (interpreted?.kind === "already_paid") {
          paidRef.current = true;
          setState("success");
          onSuccess();
          return;
        }

        if (!interpreted) {
          failRetry();
          setErrorMsg("Failed to generate QR code.");
          setState("error");
          return;
        }

        const qrSource = interpreted.qrSource;
        setQrData(qrSource);
        setOrderId(interpreted.orderId);
        {
          const now = Date.now();
          setQrExpiresAtMs(localExpiryMs(interpreted.expiresAt, interpreted.serverNow, now));
          setNowMs(now);
        }
        // Only now, with the new order known: if rendering the new QR fails, the old
        // (possibly expired) image must not stay on screen under the new order id.
        setQrImageUrl(null);
        if (qrSource) {
          try {
            const dataUrl = await QRCode.toDataURL(qrSource, {
              // CB's QR at level H has about 85 modules a side: 280 would blur it.
              width: provider === "cbmmqr" ? 840 : 280,
              margin: 2,
              // A centre mark destroys modules; H recovers ~30% of them.
              errorCorrectionLevel: providerLogoUrl ? "H" : "M",
            });
            setQrImageUrl(dataUrl);
          } catch {
            console.error("[QRPaymentModal] QR render failed");
          }
        }
        if (paidRef.current) return;
        if (data.url) setPaypayUrl(data.url);
        if (data.deeplink) setPaypayDeeplink(data.deeplink);
        setState("qr");
        startPolling(interpreted.orderId);
      } catch {
        if (paidRef.current) return;
        failRetry();
        setErrorMsg("Network error. Please check your connection.");
        setState("error");
      }
    })();
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
    >
      {/* Overlay */}
      <div
        className="absolute inset-0 bg-black/50 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Panel */}
      {/* max-h + scroll: the panel is vertically centred in a fixed shell, so
          without them a panel taller than the viewport is clipped at BOTH ends
          and the close button, Save QR and the reference all become
          unreachable. The MMQR card is roughly twice the height of the bare QR
          it replaced, which turns that latent bug into a routine one on short
          phones. */}
      <div ref={panelRef} className="relative max-h-[90vh] w-full max-w-sm overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
        {/* Close button */}
        <button
          onClick={onClose}
          className="absolute right-4 top-4 rounded-full p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600 transition-colors"
          aria-label="Close"
        >
          <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>

        {/* ── Loading state ─────────────────────────────────── */}
        {state === "loading" && (
          <div className="flex flex-col items-center py-8">
            <svg className="mb-4 h-10 w-10 animate-spin text-[#1a6b3c]" viewBox="0 0 24 24" fill="none">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
            </svg>
            <p className="text-sm font-medium text-gray-700">Generating QR code...</p>
            <p className="font-myanmar mt-1 text-xs text-gray-500">QR ကုဒ် ထုတ်ယူနေသည်...</p>
          </div>
        )}

        {/* ── QR state ──────────────────────────────────────── */}
        {state === "qr" && (
          <div className="flex flex-col items-center">
            {/* PayPay is not an MMQR scheme, so it keeps its own presentation.
                Everything else is an MMQR code and must be shown in the card
                layout MyanmarPay's Digital & POS brand guideline specifies —
                see MmqrCard, which carries the figures. */}
            {provider === "paypay" ? (
              <>
                <div className="mb-2 flex h-14 items-center justify-center">
                  <span className="text-3xl font-bold text-[#ff0033]">PayPay</span>
                </div>
                <h3 className="text-lg font-semibold text-gray-900">Pay with PayPay</h3>

                {/* Amount */}
                <div className="mt-3 rounded-lg bg-gray-50 px-4 py-2 text-center">
                  <p className="text-xs text-gray-500">Amount / <span className="font-myanmar">ပမာဏ</span></p>
                  <p className="text-xl font-bold text-gray-900">{formatCurrencySimple(amount, currency)}</p>
                </div>

                {/* Student name */}
                <p className="mt-2 text-xs text-gray-500">{studentName}</p>

                {/* QR Image */}
                {qrImageUrl ? (
                  <div className="mt-4 rounded-xl border border-gray-200 bg-white p-3">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={qrImageUrl}
                      alt="PayPay Payment Code"
                      className="h-56 w-56 object-contain"
                    />
                  </div>
                ) : qrData ? (
                  <div className="mt-4 rounded-xl border border-gray-200 bg-white p-3">
                    <p className="text-xs text-gray-500 text-center">Rendering QR...</p>
                  </div>
                ) : (
                  <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-6 text-center">
                    <p className="text-sm text-amber-800">QR code not available from payment gateway.</p>
                    <p className="font-myanmar mt-1 text-xs text-amber-700">QR ကုဒ် မရရှိနိုင်သေးပါ။</p>
                  </div>
                )}
              </>
            ) : provider === "cbmmqr" && (qrImageUrl || qrData) ? (
              (() => {
                const countdown = qrCountdown(qrExpiresAtMs, nowMs);
                if (countdown.expired) {
                  // Spec §5.4 / §7.2: the QR is hidden, but polling continues — a payment
                  // made just before expiry still turns into SUCCESS. A new QR goes
                  // through the create route, which may answer "previous QR still active".
                  return (
                    <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-6 text-center">
                      <p className="text-sm text-amber-800">This QR has expired. If you already paid, we are still confirming it.</p>
                      <button type="button" onClick={handleRetry}
                        className="mt-3 rounded-lg bg-[#264EA1] px-4 py-2 text-sm font-medium text-white">
                        Get a new QR
                      </button>
                    </div>
                  );
                }
                return (
                  <>
                    <CbMmqrCard qrImageUrl={qrImageUrl} centreLogoUrl={providerLogoUrl} receiverName={receiverName} amount={amount} currency={currency} />
                    {countdown.label && (
                      <p className="mt-2 text-xs text-gray-600">QR will expire in {countdown.label}</p>
                    )}
                    <p className="mt-1 text-xs text-gray-500">{studentName}</p>
                  </>
                );
              })()
            ) : qrImageUrl || qrData ? (
              <>
                <MmqrCard
                  qrImageUrl={qrImageUrl}
                  receiverName={receiverName}
                  amount={amount}
                  currency={currency}
                  providerLogoUrl={providerLogoUrl}
                />

                {/* The payer, kept outside the card: the guideline's card shows
                    the RECEIVER, and adding a second name inside it would
                    misrepresent who is being paid. */}
                <p className="mt-2 text-xs text-gray-500">{studentName}</p>
              </>
            ) : (
              <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-6 text-center">
                <p className="text-sm text-amber-800">QR code not available from payment gateway.</p>
                <p className="font-myanmar mt-1 text-xs text-amber-700">QR ကုဒ် မရရှိနိုင်သေးပါ။</p>
              </div>
            )}

            {/* Save QR button */}
            {qrImageUrl && !(provider === "cbmmqr" && cbQrExpired) && (
              <button
                onClick={async () => {
                  const fileName = `MMQR-${orderId ?? "payment"}.png`;
                  setSaveFailed(false);

                  let blob: Blob;
                  if (provider === "paypay") {
                    const byteString = atob(qrImageUrl.split(",")[1]);
                    const ab = new ArrayBuffer(byteString.length);
                    const ia = new Uint8Array(ab);
                    for (let i = 0; i < byteString.length; i++) ia[i] = byteString.charCodeAt(i);
                    blob = new Blob([ab], { type: "image/png" });
                  } else {
                    // An MMQR code must stay inside its frame, so there is no
                    // fallback to the bare code if the card cannot be exported.
                    const card = panelRef.current?.querySelector<SVGSVGElement>('svg[data-testid$="mmqr-card"]');
                    try {
                      if (!card) throw new Error("Card is not on screen");
                      blob = await renderCardPng(card);
                    } catch (err) {
                      console.error("[QRPaymentModal] Card export failed", err);
                      setSaveFailed(true);
                      return;
                    }
                  }

                  const file = new File([blob], fileName, { type: "image/png" });

                  // Mobile: use Web Share API (triggers native share sheet → Save to Photos)
                  if (navigator.share) {
                    try {
                      if (navigator.canShare?.({ files: [file] })) {
                        await navigator.share({ files: [file], title: "MMQR Payment Code" });
                        return;
                      }
                    } catch {
                      // User cancelled or share failed — fall through to download
                    }
                  }

                  // Desktop fallback: blob download
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = fileName;
                  document.body.appendChild(a);
                  a.click();
                  document.body.removeChild(a);
                  URL.revokeObjectURL(url);
                }}
                className="mt-3 flex items-center justify-center gap-1.5 rounded-lg border border-gray-200 bg-gray-50 px-4 py-2 text-xs font-medium text-gray-600 hover:bg-gray-100 transition-colors"
              >
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3" />
                </svg>
                Save QR / <span className="font-myanmar">QR သိမ်းမည်</span>
              </button>
            )}
            {saveFailed && (
              <p role="alert" className="mt-2 text-center text-xs text-amber-700">
                Could not save the QR. Please take a screenshot instead.{" "}
                <span className="font-myanmar">QR သိမ်း၍ မရပါ။ Screenshot ရိုက်ယူပါ။</span>
              </p>
            )}

            {/* Open in PayPay app (mobile) */}
            {provider === "paypay" && paypayUrl && (
              <a
                href={paypayDeeplink || paypayUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg bg-[#ff0033] px-4 py-3 text-sm font-semibold text-white hover:bg-[#e6002e] transition-colors"
              >
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                </svg>
                Open in PayPay App
              </a>
            )}

            {/* Instructions — provider-specific */}
            {provider === "paypay" ? (
              <div className="mt-4 w-full rounded-lg bg-red-50 border border-red-200 px-4 py-3">
                <div className="flex items-start gap-2">
                  <svg className="mt-0.5 h-4 w-4 shrink-0 text-red-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v1m6 11h2m-6 0h-2v4m0-11v3m0 0h.01M12 12h4.01M16 20h4M4 12h4m12 0h.01M5 8h2a1 1 0 001-1V5a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1zm12 0h2a1 1 0 001-1V5a1 1 0 00-1-1h-2a1 1 0 00-1 1v2a1 1 0 001 1zM5 20h2a1 1 0 001-1v-2a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1z" />
                  </svg>
                  <div>
                    <p className="text-xs font-medium text-red-800">
                      Scan with the <span className="font-semibold">PayPay</span> app, or tap &quot;Open in PayPay App&quot; below
                    </p>
                  </div>
                </div>
              </div>
            ) : (
              <div className="mt-4 w-full rounded-lg bg-blue-50 border border-blue-200 px-4 py-3">
                <div className="flex items-start gap-2">
                  <svg className="mt-0.5 h-4 w-4 shrink-0 text-blue-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v1m6 11h2m-6 0h-2v4m0-11v3m0 0h.01M12 12h4.01M16 20h4M4 12h4m12 0h.01M5 8h2a1 1 0 001-1V5a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1zm12 0h2a1 1 0 001-1V5a1 1 0 00-1-1h-2a1 1 0 00-1 1v2a1 1 0 001 1zM5 20h2a1 1 0 001-1v-2a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1z" />
                  </svg>
                  <div>
                    <p className="text-xs font-medium text-blue-800">
                      Scan with <span className="font-semibold">KBZPay</span>, <span className="font-semibold">Wave</span>, <span className="font-semibold">CB Pay</span>, <span className="font-semibold">A+ wallet</span> or any MMQR-supported app
                    </p>
                    <p className="font-myanmar mt-1 text-xs text-blue-600">
                      KBZPay, Wave, CB Pay, A+ wallet သို့မဟုတ် MMQR ပံ့ပိုးသော app ဖြင့် စကင်ဖတ်ပါ
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* Order reference */}
            {orderId && (
              <div className="mt-3 w-full rounded-lg bg-gray-50 px-3 py-2 text-center">
                <p className="text-[10px] uppercase tracking-wider text-gray-400">Reference</p>
                <p className="font-mono text-xs font-medium text-gray-600">{orderId}</p>
              </div>
            )}

            {/* Polling indicator */}
            <div className="mt-4 flex items-center gap-2 text-xs text-gray-400">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#1a6b3c] opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-[#1a6b3c]" />
              </span>
              Waiting for payment...
            </div>
          </div>
        )}

        {/* ── Success state ─────────────────────────────────── */}
        {state === "success" && (
          <div className="flex flex-col items-center py-4">
            <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-green-100">
              <svg className="h-8 w-8 text-green-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <h3 className="text-xl font-bold text-green-800">Payment Successful!</h3>
            <p className="font-myanmar mt-1 text-sm text-green-700">ငွေပေးချေမှု အောင်မြင်ပါပြီ</p>
            <p className="mt-2 text-sm text-gray-600">{formatCurrencySimple(amount, currency)}</p>
            <button
              onClick={onClose}
              className="mt-6 w-full rounded-lg bg-[#1a6b3c] py-3 text-sm font-semibold text-white hover:bg-[#155d33] transition-colors"
            >
              Done / <span className="font-myanmar">ပြီးပါပြီ</span>
            </button>
          </div>
        )}

        {/* ── Error state ───────────────────────────────────── */}
        {state === "error" && (
          <div className="flex flex-col items-center py-4">
            <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-red-50">
              <svg className="h-8 w-8 text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
            <h3 className="text-lg font-semibold text-gray-900">{errorHeading(provider, orderId).en}</h3>
            <p className="font-myanmar mt-1 text-sm text-gray-500">{errorHeading(provider, orderId).my}</p>
            <p className="mt-2 text-center text-sm text-gray-600">{errorMsg}</p>
            <div className="mt-6 flex w-full gap-3">
              <button
                onClick={onClose}
                className="flex-1 rounded-lg border border-gray-300 bg-white py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleRetry}
                className="flex-1 rounded-lg bg-[#1a6b3c] py-2.5 text-sm font-semibold text-white hover:bg-[#155d33] transition-colors"
              >
                Retry / <span className="font-myanmar">ပြန်ကြိုးစားပါ</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
