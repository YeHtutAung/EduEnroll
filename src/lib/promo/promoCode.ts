// Promo code rules shared by the admin API and page. Pure: no database.
// Design: docs/superpowers/specs/2026-12-24-promo-codes-design.md, sections 2 and 7.
//
// The database enforces the same rules (CHECKs, unique key, trg_promo_codes_guard).
// These checks exist to answer with a clear message.

export type DiscountType = "percent" | "fixed";
export type PromoCodeStatus = "active" | "scheduled" | "ended" | "used_up" | "paused";

/** What the form edits. Dates are Myanmar calendar days, both inclusive. */
export interface PromoCodeInput {
  code: string;
  discount_type: DiscountType;
  discount_value: number;
  /** null = every event of the tenant */
  intake_id: string | null;
  start_date: string | null;
  end_date: string | null;
  /** null = no limit */
  max_uses: number | null;
  is_active: boolean;
}

/** The columns of public.promo_codes the app reads. */
export interface PromoCodeRow {
  id: string;
  code: string;
  discount_type: DiscountType;
  discount_value: number;
  intake_id: string | null;
  starts_at: string | null;
  ends_at: string | null;
  max_uses: number | null;
  is_active: boolean;
  first_applied_at: string | null;
}
export const PROMO_CODE_COLUMNS =
  "id, code, discount_type, discount_value, intake_id, starts_at, ends_at, max_uses, is_active, first_applied_at";

export interface PromoCodeResults {
  uses: number;
  paid_orders: number;
  net_sales: number;
  discount_given: number;
}
export const NO_RESULTS: PromoCodeResults = { uses: 0, paid_orders: 0, net_sales: 0, discount_given: 0 };

export interface PromoCodeView extends PromoCodeInput {
  id: string;
  /** Applied at least once, so LOCKED_FIELDS can't change and it can't be deleted. */
  locked: boolean;
  status: PromoCodeStatus;
  results: PromoCodeResults;
}

export const LOCKED_FIELDS = ["code", "discount_type", "discount_value", "intake_id", "start_date"] as const;
export const LOCKED_MESSAGE =
  "A buyer has used this code, so its text, discount, event and start date can't change.";
export const DELETE_USED_MESSAGE = "A buyer has used this code, so it can't be deleted. Pause it instead.";

const MAX_INT = 2_147_483_647; // the columns are Postgres integers
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isPromoId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

// ─── Dates ──────────────────────────────────────────────────────────────────
// Myanmar is UTC+06:30 all year, so a fixed offset is exact.

const OFFSET_MS = 390 * 60_000;
const DAY_MS = 86_400_000;

function isDay(v: unknown): v is string {
  if (typeof v !== "string" || !/^20\d{2}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v; // rejects 2027-02-30
}
const dayStart = (day: string) => Date.parse(`${day}T00:00:00Z`) - OFFSET_MS;
const dayOf = (ms: number) => new Date(ms + OFFSET_MS).toISOString().slice(0, 10);

export const startDateToTimestamp = (day: string) => new Date(dayStart(day)).toISOString();
/** The first moment AFTER the last day: apply_promo_code refuses from ends_at on. */
export const endDateToTimestamp = (day: string) => new Date(dayStart(day) + DAY_MS).toISOString();
export const timestampToStartDate = (iso: string) => dayOf(Date.parse(iso));
export const timestampToEndDate = (iso: string) => dayOf(Date.parse(iso) - 1);

// ─── Input ──────────────────────────────────────────────────────────────────

const wholeNumber = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= MAX_INT;

/** Checks a complete set of fields. For an edit, merge the change into the saved values first. */
export function parsePromoCode(body: Record<string, unknown>): { input: PromoCodeInput } | { error: string } {
  const code = typeof body.code === "string" ? body.code.trim().toUpperCase() : "";
  if (!/^[A-Z0-9_-]{3,30}$/.test(code)) {
    return { error: "Use 3 to 30 characters for the code: letters A–Z, numbers, - and _." };
  }

  const type = body.discount_type;
  if (type !== "percent" && type !== "fixed") return { error: "Choose a percentage or a fixed amount." };
  const value = body.discount_value;
  if (type === "percent" && !(wholeNumber(value) && value <= 99)) {
    return { error: "The percentage must be a whole number from 1 to 99." };
  }
  if (!wholeNumber(value)) return { error: "The discount must be a whole amount of at least 1." };

  const intakeId = body.intake_id ?? null;
  if (intakeId !== null && !isPromoId(intakeId)) return { error: "Choose an event from the list." };

  const start = body.start_date ?? null;
  const end = body.end_date ?? null;
  if (start !== null && !isDay(start)) return { error: "The start date isn't a valid date." };
  if (end !== null && !isDay(end)) return { error: "The end date isn't a valid date." };
  if (start !== null && end !== null && end < start) return { error: "The end date can't be before the start date." };

  const maxUses = body.max_uses ?? null;
  if (maxUses !== null && !wholeNumber(maxUses)) {
    return { error: "The use limit must be a whole number of at least 1. Leave it empty for no limit." };
  }

  const active = body.is_active ?? true;
  if (typeof active !== "boolean") return { error: "is_active must be true or false." };

  return {
    input: {
      code, discount_type: type, discount_value: value, intake_id: intakeId,
      start_date: start, end_date: end, max_uses: maxUses, is_active: active,
    },
  };
}

export function rowToInput(row: PromoCodeRow): PromoCodeInput {
  return {
    code: row.code,
    discount_type: row.discount_type,
    discount_value: row.discount_value,
    intake_id: row.intake_id,
    start_date: row.starts_at === null ? null : timestampToStartDate(row.starts_at),
    end_date: row.ends_at === null ? null : timestampToEndDate(row.ends_at),
    max_uses: row.max_uses,
    is_active: row.is_active,
  };
}

/** The fields whose value differs. */
export function changedFields(before: PromoCodeInput, after: PromoCodeInput): Partial<PromoCodeInput> {
  return Object.fromEntries(
    (Object.keys(after) as (keyof PromoCodeInput)[])
      .filter((k) => before[k] !== after[k])
      .map((k) => [k, after[k]]),
  );
}

/** Form fields → table columns. Only the fields given. */
export function toColumns(fields: Partial<PromoCodeInput>): Record<string, unknown> {
  const { start_date, end_date, ...columns } = fields;
  return {
    ...columns,
    ...(start_date === undefined ? {} : { starts_at: start_date && startDateToTimestamp(start_date) }),
    ...(end_date === undefined ? {} : { ends_at: end_date && endDateToTimestamp(end_date) }),
  };
}

// ─── Display ────────────────────────────────────────────────────────────────

/** The first that applies, so each status names what the owner would have to change first. */
export function promoCodeStatus(row: PromoCodeRow, uses: number, now: number): PromoCodeStatus {
  if (row.ends_at !== null && now >= Date.parse(row.ends_at)) return "ended";
  if (!row.is_active) return "paused";
  if (row.max_uses !== null && uses >= row.max_uses) return "used_up";
  if (row.starts_at !== null && now < Date.parse(row.starts_at)) return "scheduled";
  return "active";
}

export function toView(row: PromoCodeRow, results: PromoCodeResults | undefined, now: number): PromoCodeView {
  const r = results ?? NO_RESULTS;
  return {
    id: row.id,
    ...rowToInput(row),
    locked: row.first_applied_at !== null,
    status: promoCodeStatus(row, r.uses, now),
    results: r,
  };
}
