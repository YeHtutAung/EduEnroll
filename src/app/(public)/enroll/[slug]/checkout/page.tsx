"use client";

import { useEffect, useRef, useState, Suspense } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import TrustedOfficialShell from "@/components/enrollment/TrustedOfficialShell";
import EmailTypoHint from "@/components/enrollment/EmailTypoHint";
import SizePicker from "@/components/enrollment/SizePicker";
import type { SizeNote } from "@/lib/enrollment/sizeChart";
import { emailBlockedFor, emailBlockedMessage, emailTypoToConfirm } from "@/lib/enrollment/emailAddress";
import { isAccountEmailKey, lockedOrderEmail } from "@/lib/enrollment/accountEmail";
import AttendeeSection, { AttendeeTotals, type AttendeeCardSlot } from "@/components/enrollment/AttendeeSection";
import { attendeeFieldErrors, attendeeSlots, attendeesPayload, slotKey } from "@/lib/enrollment/attendees";
import ProtectedGate, { AccountEmailField } from "@/components/enroll/ProtectedGate";
import { useAccountDialog } from "@/components/tenant/AccountDialog";
import {
  currentSignInHref,
  eventIsProtected,
  resolveProtectedGate,
  type GateState,
} from "@/lib/enrollment/protectedGate";
import { changedAmounts } from "@/lib/payments/amountChanged";
import DiscountRow from "@/components/payments/DiscountRow";
import PromoCodeBox from "@/components/payments/PromoCodeBox";

// ─── Types ────────────────────────────────────────────────────────────────────

interface EnrollmentSummary {
  enrollment_ref: string;
  status: string;
  discount_amount: number;
  promo_code: string | null;
  promo_available?: boolean;
  price_locked?: boolean;
  platform_fee: number;
  total_amount: number;
  items: { class_id: string | null; level: string; quantity: number; fee_amount: number; pack_size?: number }[];
  event_name: string;
  intake_id: string | null;
  logo_url: string | null;
  brand_color: string | null;
  /** The order's stored email ("" when none yet). A protected order keeps it. */
  email?: string | null;
}

interface FormField {
  id: string;
  field_key: string;
  field_label: string;
  field_type: string;
  is_required: boolean;
  options: string[] | null;
  sort_order: number;
  is_default: boolean;
  /** Set by the API for an organiser's size field — see @/lib/enrollment/sizeChart. */
  size_chart_url?: string;
  size_note?: SizeNote;
  /** Asked once per ticket (runner) rather than once per order. */
  per_attendee?: boolean;
}

// ─── Dynamic field renderer ───────────────────────────────────────────────────

function DynamicField({
  field,
  value,
  onChange,
  lockedEmail = null,
}: {
  field: FormField;
  value: string;
  onChange: (v: string) => void;
  /** A protected event's account email: the email field shows it, read-only. */
  lockedEmail?: string | null;
}) {
  const isEmail = field.field_key === "email";
  const baseInput = "w-full h-[33px] px-3 rounded-[7px] text-[12px] outline-none";
  // Held back while typing, or "name@gmail.c" would be queried on its way to ".com".
  const [leftField, setLeftField] = useState(false);
  const typoHint = leftField ? <EmailTypoHint value={value} onUse={onChange} /> : null;

  // Colour and background are stated, never inherited. Tailwind's preflight puts
  // `color: inherit` on form controls, so an input that sets only a border takes
  // whatever the body happens to carry. When a dark-mode override flipped the
  // body colour to near-white, that rendered invisible text on these hardcoded
  // white fields — buyers could not read what they typed at the payment step.
  // globals.css no longer flips it, and stating both here means a future theme
  // change cannot blank the checkout form again.
  const borderStyle = (v: string) => ({
    border: `1.5px solid ${v ? "#0f1f42" : "#d8d5c9"}`,
    color: "#0f1f42",
    background: "#ffffff",
  });

  const label = (
    <label className="block text-[11px] font-semibold mb-1" style={{ color: "#43485a" }}>
      {field.field_label}
      {!field.is_required && <span className="font-normal ml-1" style={{ color: "#9a9484" }}>(optional)</span>}
    </label>
  );

  // Protected event: the order email is the account email (the server keeps
  // it whatever is sent), so the field shows it and can't change. Locked are
  // exactly the fields the server overwrites (isAccountEmailKey).
  if (lockedEmail !== null && isAccountEmailKey(field.field_key)) {
    return (
      <div>
        {label}
        <AccountEmailField
          email={lockedEmail}
          className={baseInput}
          style={{ ...borderStyle(lockedEmail), background: "#f7f5ef" }}
          noteClassName="text-[9.5px] mt-1"
          noteStyle={{ color: "#9a9484" }}
        />
      </div>
    );
  }

  if (field.size_chart_url && field.options && field.options.length > 0) {
    return (
      <SizePicker
        name={field.field_key}
        label={field.field_label}
        options={field.options}
        value={value}
        onChange={onChange}
        required={field.is_required}
        chartUrl={field.size_chart_url}
        note={field.size_note}
        labelClassName="text-[11px] font-semibold"
        labelStyle={{ color: "#43485a" }}
        requiredMark={!field.is_required && <span className="font-normal ml-1" style={{ color: "#9a9484" }}>(optional)</span>}
      />
    );
  }

  switch (field.field_type) {
    case "select":
      return (
        <div>
          {label}
          <select
            className="w-full h-[33px] px-3 rounded-[7px] text-[12px] outline-none bg-white"
            style={borderStyle(value)}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            required={field.is_required}
          >
            <option value="">Select...</option>
            {(field.options ?? []).map((o) => (
              <option key={o} value={o}>{o}</option>
            ))}
          </select>
        </div>
      );

    case "radio":
      return (
        <div>
          {label}
          <div className="flex flex-col gap-1.5 mt-1">
            {(field.options ?? []).map((o) => (
              <label key={o} className="flex items-center gap-2 text-[12px]" style={{ color: "#43485a" }}>
                <input
                  type="radio"
                  name={field.field_key}
                  value={o}
                  checked={value === o}
                  onChange={() => onChange(o)}
                  required={field.is_required && !value}
                  className="accent-[#0f1f42]"
                />
                {o}
              </label>
            ))}
          </div>
        </div>
      );

    case "checkbox":
      return (
        <label className="flex items-center gap-2 text-[12px]" style={{ color: "#43485a" }}>
          <input
            type="checkbox"
            checked={value === "true"}
            onChange={(e) => onChange(e.target.checked ? "true" : "")}
            className="accent-[#0f1f42] w-4 h-4"
          />
          {field.field_label}
          {field.is_required && <span className="text-red-500 ml-0.5">*</span>}
        </label>
      );

    case "date":
      return (
        <div>
          {label}
          <input
            type="date"
            className={baseInput}
            style={borderStyle(value)}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            required={field.is_required}
          />
        </div>
      );

    case "address":
      return (
        <div>
          {label}
          <textarea
            className="w-full px-3 py-2 rounded-[7px] text-[12px] outline-none resize-none"
            style={{ ...borderStyle(value), minHeight: "64px" }}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={field.field_label}
            required={field.is_required}
            rows={2}
          />
        </div>
      );

    case "phone":
      return (
        <div>
          {label}
          <input
            type="tel"
            className={baseInput}
            style={borderStyle(value)}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder="09xxxxxxxxx"
            required={field.is_required}
          />
        </div>
      );

    case "email":
      return (
        <div>
          {label}
          <input
            type="email"
            className={baseInput}
            style={borderStyle(value)}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onFocus={() => setLeftField(false)}
            onBlur={() => setLeftField(true)}
            placeholder="yourname@gmail.com"
            required={field.is_required}
          />
          {typoHint}
          {isEmail && (
            <p className="text-[9.5px] mt-1" style={{ color: "#9a9484" }}>E-ticket will be sent to this address.</p>
          )}
        </div>
      );

    default: // text and anything else
      return (
        <div>
          {label}
          <input
            type="text"
            className={baseInput}
            style={borderStyle(value)}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onFocus={() => setLeftField(false)}
            onBlur={() => setLeftField(true)}
            placeholder={field.field_label}
            required={field.is_required}
          />
          {isEmail && typoHint}
        </div>
      );
  }
}

// ─── Checkout form ────────────────────────────────────────────────────────────

function CheckoutForm() {
  const params = useParams<{ slug: string }>();
  const searchParams = useSearchParams();
  const router = useRouter();
  // The header's log-in pop-up; null outside the provider (the link still works).
  const accountDialog = useAccountDialog();
  const ref = searchParams.get("ref") ?? "";

  const [summary, setSummary] = useState<EnrollmentSummary | null>(null);
  // The order as last read, once its price has changed. Kept apart from
  // `summary`: replacing that would reload the form and clear it.
  const [latest, setLatest] = useState<EnrollmentSummary | null>(null);
  const [fields, setFields] = useState<FormField[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  // field_key → value map
  const [values, setValues] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const emailTyposQueried = useRef(new Set<string>());

  // Runner details: questions the organiser asks once per ticket. Keyed by
  // slotKey (class_id:seat_no), numbered like the tickets they end up on.
  const [runnerValues, setRunnerValues] = useState<Record<string, Record<string, string>>>({});
  const [runnerErrors, setRunnerErrors] = useState<Record<string, Record<string, string>>>({});
  const [openRunner, setOpenRunner] = useState<string | null>(null);
  // Protected event (account-bound tickets): "open" for every other event.
  const [gate, setGate] = useState<GateState>("open");
  const [accountEmail, setAccountEmail] = useState<string | null>(null);

  useEffect(() => {
    if (!ref) { setLoadError("Missing order reference."); return; }
    fetch(`/api/public/enrollment/${ref}`)
      .then((r) => {
        if (r.status === 404) throw new Error("Order not found.");
        if (r.status === 410) throw new Error("This order has expired.");
        return r.json();
      })
      .then((d: EnrollmentSummary) => setSummary(d))
      .catch((e: Error) => setLoadError(e.message));
  }, [ref]);

  async function reloadPrice() {
    const res = await fetch(`/api/public/enrollment/${ref}`);
    if (!res.ok) throw new Error("Order could not be read.");
    setLatest((await res.json()) as EnrollmentSummary);
  }

  useEffect(() => {
    if (!summary) return;

    const DEFAULT_FIELDS: FormField[] = [
      { id: "name_en", field_key: "name_en", field_label: "Full Name", field_type: "text",  is_required: true, options: null, sort_order: 1, is_default: true },
      { id: "email",   field_key: "email",   field_label: "Email",     field_type: "email", is_required: true, options: null, sort_order: 2, is_default: true },
    ];

    let cancelled = false;
    void (async () => {
      // A protected event asks who is signed in before showing any field; an
      // unprotected one makes no profile call. The order's email is already
      // the account's (the server wrote it and keeps it); this only shows it,
      // so it is the order's stored email, not whoever is signed in now.
      const checked = summary.intake_id
        ? await resolveProtectedGate(await eventIsProtected(params.slug, summary.intake_id))
        : { state: "open" as const, email: null };
      if (cancelled) return;
      const locked = lockedOrderEmail(summary.email, checked.email);
      setGate(checked.state);
      setAccountEmail(locked);
      if (checked.state !== "open" && checked.state !== "signedIn") return;

      const applyFields = (f: FormField[]) => {
        setFields(f);
        const init: Record<string, string> = {};
        f.forEach((field) => {
          init[field.field_key] = locked && isAccountEmailKey(field.field_key) ? locked : "";
        });
        setValues(init);
      };

      if (!summary.intake_id) {
        applyFields(DEFAULT_FIELDS);
        return;
      }

      await fetch(`/api/public/form-fields?intake_id=${summary.intake_id}`)
        .then((r) => r.json())
        .then((f: FormField[]) => { if (!cancelled) applyFields(f.length > 0 ? f : DEFAULT_FIELDS); })
        .catch(() => { if (!cancelled) applyFields(DEFAULT_FIELDS); });
    })();
    return () => { cancelled = true; };
  }, [summary, params.slug]);

  function setValue(key: string, val: string) {
    setValues((prev) => ({ ...prev, [key]: val }));
    setFormError(null);
  }

  // Order fields are asked once (the buyer); runner fields once per ticket.
  const orderFields = fields.filter((f) => !f.per_attendee);
  const runnerFields = fields.filter((f) => f.per_attendee);
  let runnerSlots: AttendeeCardSlot[] = [];
  if (summary && runnerFields.length > 0) {
    const lines = summary.items.filter((i): i is typeof i & { class_id: string } => !!i.class_id);
    const levelOf = new Map(lines.map((l) => [l.class_id, l.level]));
    try {
      runnerSlots = attendeeSlots(
        lines.map((l) => ({ class_id: l.class_id, admissions: l.quantity * (l.pack_size ?? 1) })),
      ).map((slot) => ({ ...slot, tierLabel: levelOf.get(slot.class_id) ?? "Ticket" }));
    } catch {
      runnerSlots = [];
    }
  }

  function updateRunner(key: string, fieldKey: string, value: string) {
    setRunnerValues((prev) => ({ ...prev, [key]: { ...prev[key], [fieldKey]: value } }));
    setFormError(null);
    if (runnerErrors[key]?.[fieldKey]) {
      setRunnerErrors((prev) => {
        const card = { ...prev[key] };
        delete card[fieldKey];
        const next = { ...prev };
        if (Object.keys(card).length > 0) next[key] = card;
        else delete next[key];
        return next;
      });
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setFormError(null);

    // Derive the two DB columns + extra form_data
    const nameField =
      fields.find((f) => f.field_key === "name_en") ??
      fields.find((f) => f.field_type === "text" && f.is_default) ??
      fields.find((f) => f.field_type === "text");
    const emailField = fields.find((f) => f.field_key === "email" || f.field_type === "email");

    const student_name_en = nameField ? (values[nameField.field_key] ?? "").trim() : "";
    // A protected order's email is the locked one, even if the organiser also
    // asks an email-type question the server doesn't overwrite.
    const email = accountEmail ?? (emailField ? (values[emailField.field_key] ?? "").trim() : "");

    if (!student_name_en || !email) {
      setFormError("Name and email are required.");
      setSubmitting(false);
      return;
    }

    const blockedFor = emailBlockedFor(email);
    if (blockedFor) {
      const blocked = emailBlockedMessage(blockedFor);
      setFormError(`${blocked.en} ${blocked.mm}`);
      setSubmitting(false);
      return;
    }

    const runnerProblems = attendeeFieldErrors(runnerValues, runnerSlots, runnerFields);
    setRunnerErrors(runnerProblems);
    const firstBad = runnerSlots.find((s) => runnerProblems[slotKey(s)]);
    if (firstBad) {
      setOpenRunner(slotKey(firstBad));
      setFormError("Some runner details are missing.");
      setSubmitting(false);
      return;
    }

    // Not asked of the account email: the buyer can't change it.
    const emailSuggestion = accountEmail ? null : emailTypoToConfirm(email, emailTyposQueried.current);
    if (emailSuggestion) {
      setFormError(
        `Please check your email, because your e-ticket goes there. Did you mean ${emailSuggestion}? If ${email} is correct, press the button again.`,
      );
      setSubmitting(false);
      return;
    }

    // Save all field values to form_data (including name/email) so admin listing can display them
    const form_data: Record<string, string> = {};
    orderFields.forEach((f) => {
      const v = (values[f.field_key] ?? "").trim();
      if (v) form_data[f.field_key] = v;
    });

    try {
      // 1. Save attendee details
      const patchRes = await fetch(`/api/public/enrollment/${ref}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          student_name_en,
          email,
          form_data,
          ...(runnerFields.length > 0
            ? { attendees: attendeesPayload(runnerValues, runnerSlots, runnerFields) }
            : {}),
        }),
      });
      if (!patchRes.ok) {
        const d = await patchRes.json();
        if (patchRes.status === 409) throw new Error("This order has expired. Please start again.");
        throw new Error(d.message ?? "Failed to save details.");
      }

      // 2. Create PaymentIntent
      const intentRes = await fetch("/api/public/payments/stripe/intent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enrollmentRef: ref,
          expected_total: (latest ?? summary)?.total_amount,
        }),
      });
      if (!intentRes.ok) {
        const d = await intentRes.json();
        const changed = changedAmounts(d);
        if (changed) {
          // The new total at once, then the rest of the order.
          const { discount_amount, platform_fee, amount_due: total_amount } = changed;
          setLatest((prev) => {
            const before = prev ?? summary;
            return before && { ...before, discount_amount, platform_fee, total_amount };
          });
          await reloadPrice().catch(() => {});
        }
        throw new Error(d.message ?? "Payment setup failed. Please try again.");
      }
      const intentData = await intentRes.json();

      // Discriminated result (Plan v18 §3c) — never mistake one shape for
      // another, and never mount the payment UI without a client secret.
      if (intentData.kind === "settlement_conflict") {
        throw new Error(
          `This payment needs attention. Contact support and quote reference ${intentData.reference ?? ref}.`,
        );
      }
      if (intentData.kind === "succeeded") {
        router.push(`/enroll/${params.slug}/checkout/success/?ref=${ref}`);
        return;
      }
      if (intentData.kind === "processing") {
        // A payment is already in flight — the payment screen polls status.
        router.push(`/enroll/${params.slug}/checkout/payment/?ref=${ref}&pi=${intentData.paymentIntentId}&processing=1`);
        return;
      }
      if (intentData.kind !== "requires_payment" || !intentData.clientSecret) {
        throw new Error("Payment setup failed. Please try again.");
      }

      // 3. Store clientSecret in sessionStorage for Screen 3
      sessionStorage.setItem(`cs_${ref}`, intentData.clientSecret);

      router.push(`/enroll/${params.slug}/checkout/payment/?ref=${ref}&pi=${intentData.paymentIntentId}`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Something went wrong.");
      setSubmitting(false);
    }
  }

  const buyerEmailField = fields.find((f) => f.field_key === "email" || f.field_type === "email");
  const buyerEmail =
    accountEmail ?? (buyerEmailField ? (values[buyerEmailField.field_key] ?? "").trim() : "");

  if (loadError) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4 px-5" style={{ background: "#f7f5ef" }}>
        <p className="text-[13px] text-center" style={{ color: "#0f1f42" }}>{loadError}</p>
        <a href={`/enroll/${params.slug}/tickets/`} className="text-[12px] underline" style={{ color: "#b7912b" }}>
          Return to event page
        </a>
      </div>
    );
  }

  if (gate !== "open" && gate !== "signedIn") {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4 px-5" style={{ background: "#f7f5ef" }}>
        <div className="w-full">
          <ProtectedGate state={gate} next={currentSignInHref()} onSignIn={accountDialog?.open} />
        </div>
      </div>
    );
  }

  if (!summary) {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{ background: "#f7f5ef" }}>
        <div className="w-5 h-5 border-2 rounded-full animate-spin" style={{ borderColor: "#0f1f42", borderTopColor: "transparent" }} />
      </div>
    );
  }

  const order = latest ?? summary;

  return (
    <TrustedOfficialShell orgName={summary.event_name} logoUrl={summary.logo_url} brandColor={summary.brand_color} step={1}>
      {/* Order summary card */}
      <div className="rounded-[10px] p-4 mb-5" style={{ background: "#fbf8ee", border: "1px solid rgba(212,175,90,.33)" }}>
        {order.items.map((item, i) => (
          <div key={i} className="flex justify-between text-[12.5px] font-bold" style={{ color: "#0f1f42" }}>
            <span>{item.quantity} × {item.level}</span>
            <span>{(item.fee_amount * item.quantity).toLocaleString()}</span>
          </div>
        ))}
        <DiscountRow
          amount={order.discount_amount}
          code={order.promo_code}
          className="mt-1 flex justify-between text-[11.5px] text-gray-500"
        />
        {order.platform_fee > 0 && (
          <div className="mt-1 flex justify-between text-[11.5px] text-gray-500">
            <span>Online Platform Fee / <span className="font-myanmar">အွန်လိုင်း ဝန်ဆောင်ခ</span></span>
            <span>{order.platform_fee.toLocaleString()}</span>
          </div>
        )}
        {(latest || order.discount_amount > 0 || order.platform_fee > 0) && (
          <div className="mt-1 flex justify-between text-[12.5px] font-bold" style={{ color: "#0f1f42" }}>
            <span>Total</span>
            <span>{order.total_amount.toLocaleString()}</span>
          </div>
        )}
        <p className="text-[10px] mt-1" style={{ color: "#9a9484" }}>{summary.event_name}</p>
        <PromoCodeBox
          orderRef={ref}
          available={order.promo_available}
          code={order.promo_code}
          locked={order.price_locked || order.status !== "pending_payment"}
          disabled={submitting}
          onChanged={() => {
            setFormError(null); // it may have asked for the code again
            return reloadPrice();
          }}
        />
      </div>

      {/* Attendee details form */}
      <p className="text-[11px] font-bold tracking-[1.2px] uppercase pb-1.5 mb-4" style={{ color: "#0f1f42", borderBottom: "1.5px solid #eee9dc" }}>
        Your Details
      </p>

      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        {fields.length > 0 ? (
          <>
            {orderFields.map((field) => (
              <DynamicField
                key={field.id}
                field={field}
                value={values[field.field_key] ?? ""}
                onChange={(v) => setValue(field.field_key, v)}
                lockedEmail={accountEmail}
              />
            ))}
            <AttendeeSection
              slots={runnerSlots}
              fields={runnerFields}
              values={runnerValues}
              errors={runnerErrors}
              openKey={openRunner ?? (runnerSlots[0] ? slotKey(runnerSlots[0]) : null)}
              onOpen={setOpenRunner}
              onChange={updateRunner}
              renderField={(field, value, onChange, error) => (
                <div className="mb-4">
                  <DynamicField field={field} value={value} onChange={onChange} />
                  {error && <p className="mt-1 text-[11px]" style={{ color: "#b91c1c" }}>{error}</p>}
                </div>
              )}
            />
            <AttendeeTotals fields={runnerFields} values={runnerValues} slots={runnerSlots} />
          </>
        ) : (
          /* Fallback while fields load or if intake has no fields */
          <div className="flex items-center justify-center py-4">
            <div className="w-4 h-4 border-2 rounded-full animate-spin" style={{ borderColor: "#0f1f42", borderTopColor: "transparent" }} />
          </div>
        )}

        {formError && (
          <div className="p-3 rounded-lg border text-[12px]" style={{ background: "#fff5f5", borderColor: "#fca5a5", color: "#991b1b" }}>
            {formError}{" "}
            {formError.includes("expired") && (
              <a href={`/enroll/${params.slug}/tickets/`} className="underline">Start again</a>
            )}
          </div>
        )}

        {buyerEmail && (
          <p className="text-[12px]" style={{ color: "#43485a" }}>
            Your e-ticket will be sent to:{" "}
            <strong className="break-all" style={{ color: "#0f1f42" }}>{buyerEmail}</strong>
          </p>
        )}

        <button
          type="submit"
          className="w-full py-3 rounded-[8px] text-[12.5px] font-bold text-white transition-opacity hover:opacity-90 disabled:opacity-60"
          style={{ background: "#0f1f42" }}
          disabled={submitting || fields.length === 0}
        >
          {submitting ? "Please wait..." : "CONTINUE TO PAYMENT →"}
        </button>
      </form>
    </TrustedOfficialShell>
  );
}

export default function CheckoutPage() {
  return (
    <Suspense>
      <CheckoutForm />
    </Suspense>
  );
}
