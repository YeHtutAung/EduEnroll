import { describe, expect, it } from "vitest";
import { ga4Items } from "@/lib/conversions/ga4Items";

const vip = { id: "vip", name: "VIP", quantity: 2, total: 60_000 };
const ga = { id: "ga", name: "GA", quantity: 3, total: 60_000 };
const sum = (items: { price: number; quantity: number }[]) => items.reduce((n, i) => n + i.price * i.quantity, 0);

describe("ga4Items", () => {
  it("keeps the ticket price when there is no discount", () => {
    expect(ga4Items([vip, ga], new Map())).toEqual([
      { id: "vip", name: "VIP", price: 30_000, quantity: 2 },
      { id: "ga", name: "GA", price: 20_000, quantity: 3 },
    ]);
  });

  it("takes each line's own discount off its unit price", () => {
    expect(ga4Items([vip, ga], new Map([["vip", 6_000]]))).toEqual([
      { id: "vip", name: "VIP", price: 27_000, quantity: 2 },
      { id: "ga", name: "GA", price: 20_000, quantity: 3 },
    ]);
  });

  it("joins two lines of one ticket type, and takes the discount off once", () => {
    expect(ga4Items([ga, { ...ga, quantity: 1, total: 20_000 }], new Map([["ga", 8_000]]))).toEqual([
      { id: "ga", name: "GA", price: 18_000, quantity: 4 },
    ]);
  });

  it("sends a line that can't be divided evenly as one item, still exact", () => {
    const items = ga4Items([vip, ga], new Map([["ga", 5_000]]));
    expect(items[1]).toEqual({ id: "ga", name: "GA × 3", price: 55_000, quantity: 1 });
    expect(sum(items)).toBe(115_000);
  });
});
