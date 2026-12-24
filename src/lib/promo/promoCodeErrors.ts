import { NextResponse } from "next/server";
import { DELETE_USED_MESSAGE, LOCKED_MESSAGE } from "@/lib/promo/promoCode";

type DbError = { code?: string; message?: string };

const answer = (status: number, error: string, message: string) =>
  NextResponse.json({ error, message }, { status });

/**
 * The database has the last word: two tabs, or a buyer applying the code
 * between our read and our write, are only caught there.
 */
export function promoCodeDbError(error: DbError, where: string): NextResponse {
  const text = error.message ?? "";
  if (error.code === "23505") return answer(409, "Conflict", "You already have a promo code with this text.");
  if (text.includes("promo_code_locked")) return answer(409, "Conflict", LOCKED_MESSAGE);
  if (text.includes("promo_code_used") || text.includes("promo_redemptions_code_fk")) {
    return answer(409, "Conflict", DELETE_USED_MESSAGE);
  }
  if (text.includes("promo_codes_intake_fk")) return answer(400, "Bad Request", "Choose an event from the list.");
  if (error.code === "23514") return answer(400, "Bad Request", "Please check the promo code details.");
  if (error.code === "42501") return answer(403, "Forbidden", "Owner access required.");
  console.error(`[promo-codes] ${where} failed:`, error.code ?? "");
  return answer(500, "Internal Server Error", "Something went wrong. Please try again.");
}
