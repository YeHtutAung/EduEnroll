// What a buyer is told when a promo code can't be applied or removed.
// Shared by the API route and the code box. Pure: no database.
// Design: docs/superpowers/specs/2026-12-24-promo-codes-design.md, section 7.

export type PromoRefusal =
  | "invalid"
  | "ended"
  | "used_up"
  | "not_applicable"
  | "locked"
  | "not_payable"
  | "not_found"
  | "empty"
  | "too_many_tries"
  | "unavailable";

export type PromoMessage = { message: string; message_mm: string };

export const PROMO_REFUSALS: Record<PromoRefusal, PromoMessage & { status: number }> = {
  invalid: {
    status: 422,
    message: "This promo code isn't valid for this order.",
    message_mm: "ဤပရိုမိုကုဒ်ကို ဤအော်ဒါတွင် အသုံးပြု၍ မရပါ။",
  },
  ended: {
    status: 422,
    message: "This promo code has ended.",
    message_mm: "ဤပရိုမိုကုဒ် သက်တမ်းကုန်သွားပါပြီ။",
  },
  used_up: {
    status: 422,
    message: "This promo code has been fully used.",
    message_mm: "ဤပရိုမိုကုဒ်ကို အသုံးပြုနိုင်သည့် အကြိမ်အရေအတွက် ပြည့်သွားပါပြီ။",
  },
  not_applicable: {
    status: 422,
    message: "This promo code can't be used on this order amount.",
    message_mm: "ဤပရိုမိုကုဒ်ကို ဤအော်ဒါပမာဏတွင် အသုံးပြု၍ မရပါ။",
  },
  locked: {
    status: 409,
    message: "Payment has started, so the promo code can't be changed.",
    message_mm: "ငွေပေးချေမှု စတင်ပြီးဖြစ်၍ ပရိုမိုကုဒ်ကို ပြောင်းလဲ၍ မရပါ။",
  },
  not_payable: {
    status: 409,
    message: "This order is not waiting for payment, so the promo code can't be changed.",
    message_mm: "ဤအော်ဒါသည် ငွေပေးချေရန် စောင့်ဆိုင်းနေခြင်း မဟုတ်သဖြင့် ပရိုမိုကုဒ်ကို ပြောင်းလဲ၍ မရပါ။",
  },
  not_found: {
    status: 404,
    message: "Order not found.",
    message_mm: "အော်ဒါကို ရှာမတွေ့ပါ။",
  },
  empty: {
    status: 400,
    message: "Enter a promo code.",
    message_mm: "ပရိုမိုကုဒ် ထည့်ပါ။",
  },
  too_many_tries: {
    status: 429,
    message: "Too many tries. Please wait and try again.",
    message_mm: "ကြိုးစားမှု များလွန်းပါသည်။ ခဏစောင့်ပြီး ထပ်မံကြိုးစားပါ။",
  },
  unavailable: {
    status: 503,
    message: "We could not check the promo code just now. Please try again.",
    message_mm: "ပရိုမိုကုဒ်ကို ယခု စစ်ဆေး၍ မရသေးပါ။ ထပ်မံကြိုးစားပါ။",
  },
};

const FROM_DATABASE = new Set<string>([
  "invalid", "ended", "used_up", "not_applicable", "locked", "not_payable", "not_found",
]);

/**
 * apply_promo_code's or remove_promo_code's outcome as a refusal. "disabled"
 * reads the same as an unknown code. Anything unexpected is a fault, not a
 * verdict on the code.
 */
export function refusalFor(outcome: string | null | undefined): PromoRefusal {
  if (outcome === "disabled") return "invalid";
  return outcome && FROM_DATABASE.has(outcome) ? (outcome as PromoRefusal) : "unavailable";
}
