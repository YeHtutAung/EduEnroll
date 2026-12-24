import { NextRequest, NextResponse } from "next/server";
import { runnerRows, type RunnerRow } from "@/lib/enrollment/attendees";
import { requireAuth, badRequest } from "@/lib/api";
import type { EnrollmentStatus, JlptLevel } from "@/types/database";
import { ORDER_PRICE_COLUMNS, orderAmounts, type OrderPriceRow } from "@/server/payments/orderAmounts";

const VALID_STATUSES: EnrollmentStatus[] = [
  "pending_payment",
  "payment_submitted",
  "partial_payment",
  "confirmed",
  "rejected",
];

const DEFAULT_PAGE      = 1;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE     = 100;

export interface StudentRow {
  enrollment_id:   string;
  enrollment_ref:  string;
  student_name_en: string;
  student_name_mm: string | null;
  phone:           string;
  form_data:       Record<string, string> | null;
  status:          EnrollmentStatus;
  enrolled_at:     string;
  class_level:     JlptLevel;
  intake_name:     string;
  /** Tickets after any promo discount. */
  fee_amount:         number;
  ticket_subtotal:    number;
  discount_amount:    number;
  promo_code:         string | null;
  quantity:        number;
  items?:          { class_level: string; quantity: number; fee_amount: number; subtotal: number }[] | null;
  telegram_linked: boolean;
  telegram_phone:  string | null;
  telegram_channel_name: string | null;
  collected_at:    string | null;
  collected_by_name: string | null;
  /** Per-ticket answers (runner name, jersey size…), one row per ticket; empty without. */
  runners:         RunnerRow[];
}

// ─── GET /api/admin/students ──────────────────────────────────────────────────
// Paginated student list with optional filters.
//
// Query params:
//   intake_id    — filter by intake UUID
//   class_level  — N5 | N4 | N3 | N2 | N1
//   status       — enrollment status
//   collected    — "yes" | "no": physical ticket handed over or not
//   search       — partial match on student_name_en OR phone (case-insensitive)
//   page         — 1-based page number (default 1)
//   page_size    — rows per page (default 20, max 100)

export async function GET(request: NextRequest) {
  const auth = await requireAuth();
  if (auth instanceof NextResponse) return auth;
  const { supabase, tenantId } = auth;

  const { searchParams } = new URL(request.url);

  const intake_id   = searchParams.get("intake_id")   ?? undefined;
  const class_level = searchParams.get("class_level")  ?? undefined;
  const status      = searchParams.get("status")       ?? undefined;
  const search      = searchParams.get("search")       ?? undefined;
  const telegram    = searchParams.get("telegram")     ?? undefined; // "linked" | "not_linked"
  const channel     = searchParams.get("channel")      ?? undefined; // channel_id or "none"
  const collected   = searchParams.get("collected")    ?? undefined; // "yes" | "no"

  const pageRaw     = parseInt(searchParams.get("page")      ?? String(DEFAULT_PAGE),      10);
  const pageSizeRaw = parseInt(searchParams.get("page_size") ?? String(DEFAULT_PAGE_SIZE), 10);

  const page      = Number.isFinite(pageRaw)     && pageRaw     >= 1 ? pageRaw     : DEFAULT_PAGE;
  const page_size = Number.isFinite(pageSizeRaw) && pageSizeRaw >= 1
    ? Math.min(pageSizeRaw, MAX_PAGE_SIZE)
    : DEFAULT_PAGE_SIZE;

  if (collected && collected !== "yes" && collected !== "no") {
    return badRequest("collected must be yes or no.");
  }
  if (status && !VALID_STATUSES.includes(status as EnrollmentStatus)) {
    return badRequest(`status must be one of: ${VALID_STATUSES.join(", ")}.`);
  }

  // Event / tier filter: resolve the matching ticket types first. A cart order
  // has class_id NULL and its ticket types in enrollment_items, so filtering
  // the table on class_id dropped every cart order of the event. The
  // enrollments_for_classes() function returns single and cart orders alike
  // (20261116120000); its ids travel in the POST body, not the URL.
  //
  // Resolved by id, not with eq("classes.level", …): the select has two
  // "classes" embeds (top-level and inside enrollment_items) and a filter on
  // one may resolve to the wrong one.
  let classFilterIds: string[] | null = null;
  if (class_level || intake_id) {
    let clsQ = supabase.from("classes").select("id").eq("tenant_id", tenantId);
    if (class_level) clsQ = clsQ.eq("level", class_level);
    if (intake_id)   clsQ = clsQ.eq("intake_id", intake_id);
    const { data: cls, error: clsError } = (await clsQ) as { data: { id: string }[] | null; error: unknown };
    if (clsError) {
      return NextResponse.json({ error: "Could not load ticket types." }, { status: 500 });
    }
    classFilterIds = (cls ?? []).map((c) => c.id);
  }

  // Build query — join to classes (for level + fee) and intakes (for name)
  // Use left join so cart enrollments (class_id=NULL) are included
  const columns = `
      id,
      enrollment_ref,
      student_name_en,
      student_name_mm,
      phone,
      form_data,
      attendees,
      status,
      enrolled_at,
      quantity,
      class_id,
      telegram_chat_id,
      telegram_phone,
      collected_at,
      collected_by_name,
      classes (
        level,
        fee_amount,
        intake_id,
        intakes ( name )
      ),
      enrollment_items ( class_id, quantity, fee_amount, classes ( level, intake_id, intakes ( name ) ) ),
      ${ORDER_PRICE_COLUMNS}
    `;
  // The function returns enrollments rows, so the same embeds, filters,
  // ordering, range and count apply to either source.
  // Called as a method on the client (a detached `rpc` loses `this`); the
  // cast only names a function the generated types don't list.
  type RpcClient = {
    rpc: (
      fn: "enrollments_for_classes",
      args: { p_class_ids: string[] },
      opts: { count: "exact" },
    ) => { select: (cols: string) => ReturnType<typeof enrollmentsTable> };
  };
  let query = (
    classFilterIds
      ? (supabase as unknown as RpcClient)
          .rpc("enrollments_for_classes", { p_class_ids: classFilterIds }, { count: "exact" })
          .select(columns)
      : enrollmentsTable()
  )
    .eq("tenant_id", tenantId)
    .is("internal_test_at", null);

  function enrollmentsTable() {
    return supabase.from("enrollments").select(columns, { count: "exact" });
  }

  // ── Filters ────────────────────────────────────────────────────────────────
  if (status) query = query.eq("status", status);

  if (telegram === "linked")     query = query.not("telegram_chat_id", "is", null);
  if (telegram === "not_linked") query = query.is("telegram_chat_id", null);

  if (collected === "yes") query = query.not("collected_at", "is", null);
  if (collected === "no")  query = query.is("collected_at", null);

  // Channel filter: filter by class_ids that have a specific channel
  if (channel) {
    if (channel === "none") {
      // Students whose class has NO channel — need to find class_ids WITH channels, then exclude
      const { data: chRows } = (await supabase
        .from("class_channels")
        .select("class_id")
        .eq("tenant_id", tenantId)) as { data: { class_id: string }[] | null; error: unknown };
      const classIdsWithChannel = (chRows ?? []).map((r) => r.class_id);
      if (classIdsWithChannel.length > 0) {
        // Include null class_id (cart) + class_ids not in the channel list
        query = query.or(`class_id.is.null,class_id.not.in.(${classIdsWithChannel.join(",")})`);
      }
    } else {
      // Specific channel — find class_id for this channel
      const { data: ch } = (await supabase
        .from("class_channels")
        .select("class_id")
        .eq("id", channel)
        .eq("tenant_id", tenantId)
        .single()) as { data: { class_id: string } | null; error: unknown };
      if (ch) {
        query = query.eq("class_id", ch.class_id);
      }
    }
  }

  // Free-text search: name (EN) OR phone OR telegram_phone OR form_data values
  if (search && search.trim() !== "") {
    const term = search.trim();
    query = query.or(`student_name_en.ilike.%${term}%,phone.ilike.%${term}%,telegram_phone.ilike.%${term}%,enrollment_ref.ilike.%${term}%`);
  }

  // ── Pagination ─────────────────────────────────────────────────────────────
  const from = (page - 1) * page_size;
  const to   = from + page_size - 1;

  query = query.order("enrolled_at", { ascending: false }).range(from, to);

  const { data, error, count } = await (query as unknown as Promise<{
    data: ({
      id:              string;
      enrollment_ref:  string;
      student_name_en: string;
      student_name_mm: string | null;
      phone:           string;
      form_data:       Record<string, string> | null;
      attendees:       unknown;
      status:          EnrollmentStatus;
      enrolled_at:     string;
      quantity:        number | null;
      class_id:        string | null;
      telegram_chat_id: string | null;
      telegram_phone:  string | null;
      collected_at:    string | null;
      collected_by_name: string | null;
      classes: {
        level:     JlptLevel;
        fee_amount:   number;
        intake_id: string;
        intakes:   { name: string } | null;
      } | null;
      enrollment_items: {
        class_id: string;
        quantity: number;
        fee_amount: number;
        classes: { level: string; intake_id: string; intakes: { name: string } | null } | null;
      }[];
    } & OrderPriceRow)[]
    | null;
    error:   unknown;
    count:   number | null;
  }>);

  if (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 500 });
  }

  // Build class_id → channel_name map for Telegram column
  const classIds = Array.from(new Set((data ?? []).map((r) => r.class_id).filter(Boolean))) as string[];
  let channelMap: Record<string, string> = {};
  if (classIds.length > 0) {
    const { data: channels } = (await supabase
      .from("class_channels")
      .select("class_id, telegram_channel_name")
      .eq("tenant_id", tenantId)
      .in("class_id", classIds)) as {
      data: { class_id: string; telegram_channel_name: string | null }[] | null;
      error: unknown;
    };
    if (channels) {
      channelMap = Object.fromEntries(
        channels.map((ch) => [ch.class_id, ch.telegram_channel_name ?? ""]),
      );
    }
  }

  const students: StudentRow[] = (data ?? []).map((row) => {
    const isCart = row.class_id === null && row.enrollment_items?.length > 0;

    // For cart enrollments, derive level/fee/intake from enrollment_items
    const cartLevels = isCart
      ? row.enrollment_items.map((ei) => ei.classes?.level ?? "").join(", ")
      : null;
    const cartFee = isCart
      ? row.enrollment_items.reduce((sum, ei) => sum + ei.fee_amount * ei.quantity, 0)
      : null;
    const cartIntake = isCart
      ? row.enrollment_items[0]?.classes?.intakes?.name ?? ""
      : null;
    const cartItems = isCart
      ? row.enrollment_items.map((ei) => ({
          class_level: ei.classes?.level ?? "",
          quantity: ei.quantity,
          fee_amount: ei.fee_amount,
          subtotal: ei.fee_amount * ei.quantity,
        }))
      : null;

    const amounts = orderAmounts(row, {
      ticketSubtotal: cartFee ?? (row.classes?.fee_amount ?? 0) * (row.quantity ?? 1),
      feeIfUnpaid: 0,
    });

    return {
      enrollment_id:   row.id,
      enrollment_ref:  row.enrollment_ref,
      student_name_en: row.student_name_en,
      student_name_mm: row.student_name_mm,
      phone:           row.phone,
      form_data:       row.form_data,
      status:          row.status,
      enrolled_at:     row.enrolled_at,
      class_level:     (cartLevels ?? row.classes?.level ?? "") as JlptLevel,
      intake_name:     cartIntake ?? row.classes?.intakes?.name ?? "",
      fee_amount:         amounts.netTickets,
      ticket_subtotal:    amounts.ticketSubtotal,
      discount_amount:    amounts.discount,
      promo_code:         amounts.promoCode,
      quantity:        isCart
        ? cartItems!.reduce((sum, ci) => sum + ci.quantity, 0)
        : (row.quantity ?? 1),
      items:           cartItems,
      telegram_linked: !!row.telegram_chat_id,
      telegram_phone:  row.telegram_phone ?? null,
      telegram_channel_name: row.class_id ? (channelMap[row.class_id] ?? null) : null,
      collected_at:    row.collected_at ?? null,
      collected_by_name: row.collected_by_name ?? null,
      runners:         runnerRows(row.attendees, (classId) =>
        classId === row.class_id
          ? (row.classes?.level ?? "")
          : (row.enrollment_items?.find((ei) => ei.class_id === classId)?.classes?.level ?? ""),
      ),
    };
  });

  const total      = count ?? 0;
  const total_pages = Math.ceil(total / page_size);

  return NextResponse.json({
    data: students,
    pagination: { page, page_size, total, total_pages },
  });
}
