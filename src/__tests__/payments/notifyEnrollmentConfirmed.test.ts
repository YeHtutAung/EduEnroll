import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFrom = vi.fn();
const mockSendEmail = vi.fn().mockResolvedValue(true);
const mockEnrollmentApprovedEmail = vi.fn().mockReturnValue({ subject: "Confirmed", html: "<p>ok</p>" });

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: mockFrom }) }));
vi.mock("@/lib/email", () => ({
  sendEmail: (...args: unknown[]) => mockSendEmail(...args),
  enrollmentApprovedEmail: (...args: unknown[]) => mockEnrollmentApprovedEmail(...args),
}));
// Task 15: the helper is now buildTicketEmailParts.
vi.mock("@/server/tickets/eticketEmailAttachment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/tickets/eticketEmailAttachment")>()),
  buildTicketEmailParts: vi.fn().mockResolvedValue({ attachment: null, accountTickets: false }),
}));
vi.mock("@/lib/sms", () => ({ sendSms: vi.fn().mockResolvedValue(true) }));
vi.mock("@/lib/telegram/notify", () => ({ sendTelegramStatusNotification: vi.fn().mockResolvedValue(true) }));
vi.mock("@/lib/telegram/channel-invite", () => ({ sendChannelInviteIfEligible: vi.fn().mockResolvedValue(true) }));

const { notifyEnrollmentConfirmed } = await import("@/server/payments/notifyEnrollmentConfirmed");

const enrollment = {
  tenant_id: "tenant-1",
  telegram_chat_id: null,
  email: "buyer@example.test",
  phone: null,
  enrollment_ref: "LM-0904-8VEN",
  student_name_en: "Buyer",
  class_id: "class-1",
  quantity: 2,
  form_data: null,
};

type Payment = {
  amount: number | null;
  platform_fee: number | null;
  paid_at: string | null;
  created_at: string;
};

type HistoryRow = { amount: number; platform_fee: number; received_amount: number | null };

function setup(payments: Payment[], history: HistoryRow[] = [], price: Record<string, unknown> = {}) {
  mockFrom.mockImplementation((table: string) => {
    if (table === "enrollments") {
      return { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), single: vi.fn().mockResolvedValue({ data: enrollment, error: null }), maybeSingle: vi.fn().mockResolvedValue({ data: price, error: null }) };
    }
    if (table === "classes") {
      return { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), single: vi.fn().mockResolvedValue({ data: { level: "General Access - GA", fee_amount: 1_000 }, error: null }) };
    }
    if (table === "tenants") {
      return { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), single: vi.fn().mockResolvedValue({ data: { name: "Louder Myanmar", org_type: "event", logo_url: null, currency: "MMK", sms_on_payment: false, subdomain: "brave" }, error: null }) };
    }
    const orderColumns: (keyof Payment)[] = [];
    const paymentQuery = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn((column: keyof Payment) => {
        orderColumns.push(column);
        return paymentQuery;
      }),
      limit: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockImplementation(() => {
        const selected = [...payments].sort((a, b) => {
          for (const column of orderColumns) {
            const aValue = a[column];
            const bValue = b[column];
            if (aValue == null && bValue == null) continue;
            if (aValue == null) return 1;
            if (bValue == null) return -1;
            const difference = bValue.toString().localeCompare(aValue.toString());
            if (difference !== 0) return difference;
          }
          return 0;
        })[0] ?? null;
        return Promise.resolve({ data: selected, error: null });
      }),
      // The whole-history read awaits the chain itself.
      then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: history, error: null }).then(resolve),
    };
    return paymentQuery;
  });
}

describe("notifyEnrollmentConfirmed email totals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSendEmail.mockResolvedValue(true);
    mockEnrollmentApprovedEmail.mockReturnValue({ subject: "Confirmed", html: "<p>ok</p>" });
  });

  it("passes the settled payment breakdown to the confirmation email", async () => {
    setup([{ amount: 4_000, platform_fee: 2_000, paid_at: "2026-09-04T10:00:00Z", created_at: "2026-09-04T09:00:00Z" }]);

    await notifyEnrollmentConfirmed("enrollment-1");

    expect(mockEnrollmentApprovedEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        feeFormatted: "2,000 MMK",
        ticketSubtotalFormatted: "2,000 MMK",
        platformFeeFormatted: "2,000 MMK",
        totalPaidFormatted: "4,000 MMK",
        ticketCount: 2,
      }),
    );
    expect(mockSendEmail).toHaveBeenCalledOnce();
  });

  it("shows the promo discount between the tickets and the fee", async () => {
    setup(
      [{ amount: 3_800, platform_fee: 2_000, paid_at: "2026-09-04T10:00:00Z", created_at: "2026-09-04T09:00:00Z" }],
      [],
      {
        price_locked_at: "2026-09-04T09:00:00Z", locked_ticket_subtotal: 2_000, locked_discount: 200, locked_platform_fee: 2_000,
        promo_redemptions: [{ code: "SKY10", discount_amount: 200 }],
      },
    );

    await notifyEnrollmentConfirmed("enrollment-1");

    expect(mockEnrollmentApprovedEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        feeFormatted: "1,800 MMK",
        ticketSubtotalFormatted: "2,000 MMK",
        discountFormatted: "-200 MMK",
        promoCode: "SKY10",
        platformFeeFormatted: "2,000 MMK",
        totalPaidFormatted: "3,800 MMK",
      }),
    );
  });

  it("still sends the existing subtotal-only email when no settled payment row exists", async () => {
    setup([]);

    await notifyEnrollmentConfirmed("enrollment-1");

    expect(mockEnrollmentApprovedEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        feeFormatted: "2,000 MMK",
        ticketSubtotalFormatted: undefined,
        platformFeeFormatted: undefined,
        totalPaidFormatted: undefined,
      }),
    );
    expect(mockSendEmail).toHaveBeenCalledOnce();
  });

  it("uses the most recently settled payment instead of the largest verified amount", async () => {
    setup([
      { amount: 6_000, platform_fee: 4_000, paid_at: "2026-09-04T09:00:00Z", created_at: "2026-09-04T08:00:00Z" },
      { amount: 4_000, platform_fee: 2_000, paid_at: "2026-09-04T10:00:00Z", created_at: "2026-09-04T09:00:00Z" },
    ]);

    await notifyEnrollmentConfirmed("enrollment-1");

    expect(mockEnrollmentApprovedEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        platformFeeFormatted: "2,000 MMK",
        totalPaidFormatted: "4,000 MMK",
      }),
    );
  });

  // A top-up row holds only the remainder and records no fee, so reading it
  // told the buyer their whole order cost what the last payment did.
  it("reports the saved order total and fee when the settled row is a top-up", async () => {
    setup(
      [{ amount: 1_300, platform_fee: 0, paid_at: "2026-09-05T10:00:00Z", created_at: "2026-09-05T09:00:00Z" }],
      [
        { amount: 3_300, platform_fee: 300, received_amount: 2_000 },
        { amount: 1_300, platform_fee: 0, received_amount: null },
      ],
    );

    await notifyEnrollmentConfirmed("enrollment-1");

    expect(mockEnrollmentApprovedEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        platformFeeFormatted: "300 MMK",
        totalPaidFormatted: "3,300 MMK",
      }),
    );
  });

  it("keeps the settled row when it covers the saved order total", async () => {
    setup(
      [{ amount: 4_000, platform_fee: 2_000, paid_at: "2026-09-05T10:00:00Z", created_at: "2026-09-05T09:00:00Z" }],
      [{ amount: 4_000, platform_fee: 2_000, received_amount: 4_000 }],
    );

    await notifyEnrollmentConfirmed("enrollment-1");

    expect(mockEnrollmentApprovedEmail).toHaveBeenCalledWith(
      expect.objectContaining({ platformFeeFormatted: "2,000 MMK", totalPaidFormatted: "4,000 MMK" }),
    );
  });
});
