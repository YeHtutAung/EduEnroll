import { describe, expect, it } from "vitest";
import {
  changedFields, endDateToTimestamp, parsePromoCode, promoCodeStatus, rowToInput, startDateToTimestamp,
  timestampToEndDate, timestampToStartDate, toColumns, toView, type PromoCodeRow,
} from "@/lib/promo/promoCode";

const good = { code: "SKY10", discount_type: "percent", discount_value: 10 };
const EVENT = "11111111-1111-4111-8111-111111111111";
const error = (over: Record<string, unknown>) => {
  const r = parsePromoCode({ ...good, ...over });
  return "error" in r ? r.error : null;
};
const row = (over: Partial<PromoCodeRow> = {}): PromoCodeRow => ({
  id: "c1", code: "SKY10", discount_type: "percent", discount_value: 10, intake_id: null,
  starts_at: null, ends_at: null, max_uses: null, is_active: true, first_applied_at: null, ...over,
});

describe("parsePromoCode", () => {
  it("fills in the optional fields, and stores the code in capitals without spaces around it", () => {
    expect(parsePromoCode({ ...good, code: "  sky-10_a " })).toEqual({
      input: { code: "SKY-10_A", discount_type: "percent", discount_value: 10, intake_id: null, start_date: null, end_date: null, max_uses: null, is_active: true },
    });
  });

  it.each([["AB"], ["A".repeat(31)], ["SKY 10"], ["စကိုင်း"], [""], [10]])("refuses the code %s", (code) => {
    expect(error({ code })).toMatch(/3 to 30 characters/);
  });

  it("keeps percentages to whole numbers from 1 to 99", () => {
    for (const v of [1, 99]) expect(error({ discount_value: v })).toBeNull();
    for (const v of [0, 100, 9.5, "10", null, NaN]) expect(error({ discount_value: v })).toMatch(/1 to 99/);
  });

  it("keeps fixed amounts whole, above 0 and within the column", () => {
    const fixed = (v: unknown) => error({ discount_type: "fixed", discount_value: v });
    expect(fixed(5_000)).toBeNull();
    for (const v of [0, -1, 1.5, "5000", 2_147_483_648]) expect(fixed(v)).toMatch(/whole amount/);
    expect(error({ discount_type: "free" })).toMatch(/percentage or a fixed amount/);
  });

  it("checks the event, dates and limit", () => {
    expect(error({ intake_id: EVENT, start_date: "2027-01-01", end_date: "2027-01-01", max_uses: 1 })).toBeNull();
    expect(error({ intake_id: "x" })).toMatch(/event/);
    expect(error({ start_date: "2027-02-30" })).toMatch(/start date/);
    expect(error({ end_date: "01/02/2027" })).toMatch(/end date/);
    expect(error({ start_date: "2027-01-02", end_date: "2027-01-01" })).toMatch(/before the start/);
    for (const v of [0, 1.5, "5"]) expect(error({ max_uses: v })).toMatch(/use limit/);
    expect(error({ is_active: "yes" })).toMatch(/is_active/);
  });
});

describe("Myanmar days", () => {
  it("starts at midnight in Myanmar and ends after the whole last day", () => {
    expect(startDateToTimestamp("2027-01-01")).toBe("2026-12-31T17:30:00.000Z");
    expect(endDateToTimestamp("2027-01-01")).toBe("2027-01-01T17:30:00.000Z");
  });

  it("reads back the same days, in the format the database returns", () => {
    expect(timestampToStartDate("2026-12-31T17:30:00+00:00")).toBe("2027-01-01");
    expect(timestampToEndDate("2027-01-01T17:30:00+00:00")).toBe("2027-01-01");
  });
});

describe("edits", () => {
  it("keeps only what changed, and turns days into times", () => {
    const before = rowToInput(row({ ends_at: "2027-01-01T17:30:00+00:00" }));
    const changes = changedFields(before, { ...before, end_date: "2027-01-05", max_uses: 100 });
    expect(changes).toEqual({ end_date: "2027-01-05", max_uses: 100 });
    expect(toColumns(changes)).toEqual({ ends_at: "2027-01-05T17:30:00.000Z", max_uses: 100 });
    expect(toColumns({ end_date: null })).toEqual({ ends_at: null });
  });
});

describe("promoCodeStatus", () => {
  const now = Date.parse("2027-01-10T00:00:00Z");
  const past = "2027-01-09T17:30:00Z";
  const future = "2027-01-11T17:30:00Z";
  it.each([
    ["active", row(), 5],
    ["active", row({ max_uses: 6 }), 5],
    ["scheduled", row({ starts_at: future }), 0],
    ["used_up", row({ max_uses: 5 }), 5],
    ["paused", row({ is_active: false, max_uses: 5 }), 5],
    ["ended", row({ ends_at: past, is_active: false }), 0],
    ["ended", row({ ends_at: new Date(now).toISOString() }), 0],
  ] as const)("is %s", (status, r, uses) => {
    expect(promoCodeStatus(r, uses, now)).toBe(status);
  });

  it("shows zeros for a code no order holds, and locks a code that was ever applied", () => {
    const v = toView(row({ first_applied_at: past }), undefined, now);
    expect(v).toMatchObject({ locked: true, status: "active", results: { uses: 0, paid_orders: 0, net_sales: 0, discount_given: 0 } });
    expect(v).not.toHaveProperty("first_applied_at");
  });
});
