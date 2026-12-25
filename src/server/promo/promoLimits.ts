import { createHash } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { clientIpFrom } from "@/lib/rateLimit";
import { consumeRateLimit, type RateLimitResult } from "@/server/buyers/rateLimit";

const WINDOW_SECONDS = 900;
const PER_ORDER = 10;
// Higher than the order's: many buyers can share one mobile network address.
const PER_ADDRESS = 60;

const hashed = (value: string) => createHash("sha256").update(value).digest("base64url").slice(0, 22);

/** Counts one try at a code. The order's budget goes first, then the address's. */
export async function limitPromoTry(
  admin: SupabaseClient<Database>,
  enrollmentId: string,
  headers: Headers,
): Promise<RateLimitResult> {
  const byOrder = await consumeRateLimit(admin, `promoorder:${hashed(enrollmentId)}`, WINDOW_SECONDS, PER_ORDER);
  if (byOrder !== "ok") return byOrder;
  return consumeRateLimit(admin, `promoip:${hashed(clientIpFrom(headers))}`, WINDOW_SECONDS, PER_ADDRESS);
}
