// ─── Enums (mirror SQL enum types) ───────────────────────────────────────────

export type PlanType = "starter" | "pro";

export type UserRole = "superadmin" | "owner" | "staff";

export type IntakeStatus = "draft" | "open" | "closed";

/** Standard JLPT levels. Custom levels (e.g. "VIP", "GA") are also valid strings. */
export type JlptLevel = "N5" | "N4" | "N3" | "N2" | "N1" | (string & {});

export type ClassStatus = "draft" | "open" | "full" | "closed";

export type EnrollmentStatus =
  | "pending_payment"
  | "payment_submitted"
  | "partial_payment"
  | "confirmed"
  | "rejected";

export type PaymentStatus = "awaiting_payment" | "pending" | "verified" | "rejected";

/** @deprecated Use plain string instead. Kept for backward compatibility. */
export type MyanmarBank = string;

// ─── RPC return shapes ────────────────────────────────────────────────────────

export type SubmitCartEnrollmentResult =
  | {
      success: true;
      enrollment_ref: string;
      enrollment_id: string;
      tenant_id: string;
      total_fee: number;
      quantity: number;
      items: Array<{
        class_id: string;
        class_level: string;
        quantity: number;
        fee_amount: number;
        subtotal: number;
      }>;
    }
  | {
      success: false;
      error: string;
      class_id?: string;
      class_level?: string;
      seat_remaining?: number;
      max?: number;
      opens_at?: string;
      detail?: string;
    };

export type SubmitEnrollmentResult =
  | {
      success: true;
      enrollment_ref: string;
      enrollment_id: string;
      class_level: JlptLevel;
      fee_amount: number;
      tenant_id: string;
      seat_remaining: number;
      quantity: number;
    }
  | {
      success: false;
      error:
        | "CLASS_NOT_FOUND"
        | "CLASS_NOT_OPEN"
        | "CLASS_FULL"
        | "NOT_ENOUGH_SEATS"
        | "EXCEEDS_MAX_TICKETS"
        | "ENROLLMENT_NOT_OPEN"
        | "ENROLLMENT_CLOSED"
        | "PRIORITY_LINK_IN_PROGRESS"
        | "PRIORITY_LINK_USED"
        | "BUYER_REQUIRED"
        | "IDEMPOTENCY_CONFLICT"
        | "INTERNAL_ERROR";
      class_status?: ClassStatus;
      opens_at?: string;
      closed_at?: string;
      detail?: string;
      max?: number;
      seat_remaining?: number;
    };

// ─── Default class fees (MMK) ─────────────────────────────────────────────────

export const DEFAULT_CLASS_FEES: Record<string, number> = {
  N5: 300_000,
  N4: 350_000,
  N3: 400_000,
  N2: 450_000,
  N1: 500_000,
};

// ─── Menu button shape (stored in tenants.menu_buttons JSONB) ────────────────

export interface MenuButton {
  key: string;
  title: string;
  visible: boolean;
}

// ─── Row types ────────────────────────────────────────────────────────────────

export interface Tenant {
  id: string;
  name: string;
  subdomain: string;
  logo_url: string | null;
  currency: string; // default 'MMK'
  language: string; // default 'my+en'
  plan: PlanType;
  org_type: string; // default 'language_school'
  label_intake: string; // default 'Intake'
  label_class: string; // default 'Class Type'
  label_student: string; // default 'Student'
  label_seat: string; // default 'Seat'
  label_fee: string; // default 'Fee'
  messenger_enabled: boolean;
  messenger_page_id: string | null;
  messenger_page_token: string | null;
  messenger_verify_token: string | null;
  messenger_greeting: string | null;
  handoff_timeout_min: number;
  menu_buttons: MenuButton[] | null;
  auto_cancel_hours: number; // default 72, 0 = disabled
  email_on_enroll: boolean; // default false — send confirmation email on enrollment
  payment_mode: "bank_transfer" | "mmqr" | "stripe";
  mmqr_provider: "abank" | "mmpay" | "kbzpay" | "cbmmqr";
  telegram_auto_send_invite: boolean;
  gtm_container_id: string | null; // platform-set only (trigger-guarded)
  created_at: string;
}

export type AdminTheme = "minimal" | "bold" | "warm" | "professional";

export type TemplateId =
  | "ls-classic"
  | "ls-modern"
  | "ls-warm"
  | "ev-luxury"
  | "ev-festival"
  | "ev-corporate"
  | "ev-trusted-official";

export type SponsorMark = "square" | "circle" | "diamond" | "ring";

export interface Sponsor {
  name: string;
  logo_url?: string | null;
  url?: string | null;
  mark?: SponsorMark;
  mark_color?: string;
}

export interface SponsorPlacements {
  presenting: Sponsor | null;
  partners: Sponsor[];
  supported_by: Sponsor[];
}

// There was a DEFAULT_SPONSOR_PLACEMENTS constant here — sample wordmarks
// (Northwind, Vertex, Lumen, Nexa, Orbit) that resolveSponsorPlacements()
// returned whenever a tenant's config was absent or failed to load. They were
// printed on real customers' e-tickets, and the admin editor seeded from the
// same call, so opening Appearance and saving persisted them as if they were
// genuine sponsors.
//
// Deliberately not kept "for previews": a fallback that names invented
// sponsors has no safe caller, and leaving it exported invites exactly the
// reuse that caused the incident. Absent config now resolves to nothing.

export interface TenantAppearance {
  id: string;
  tenant_id: string;
  admin_theme: AdminTheme;
  template_id: TemplateId;
  primary_color: string;
  tagline: string | null;
  cta_button_text: string;
  logo_url: string | null;
  hero_url: string | null;
  sponsor_config: SponsorPlacements | null;
  updated_at: string;
}

export const DEFAULT_APPEARANCE: Omit<TenantAppearance, "id" | "tenant_id" | "updated_at"> = {
  admin_theme: "professional",
  template_id: "ls-classic",
  primary_color: "#2563eb",
  tagline: null,
  cta_button_text: "Enroll Now",
  logo_url: null,
  hero_url: null,
  sponsor_config: null,
};

export interface TelegramAdminRequest {
  id: string;
  tenant_id: string;
  chat_id: number; // bigint in DB
  name: string;
  username: string | null;
  status: "pending" | "approved" | "rejected";
  created_at: string;
}

export type BotType = "enrollment" | "support";

export interface TenantBot {
  id: string;
  tenant_id: string;
  bot_type: BotType;
  bot_token: string | null; // AES-256-GCM encrypted
  bot_username: string | null;
  webhook_secret: string | null;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface TenantTelegramConfig {
  tenant_id: string;
  allowed_chat_ids: number[] | null; // bigint[] — whitelisted support bot admin chat IDs
  enabled: boolean;
  enable_join_requests: boolean;
  enable_phone_flow: boolean;
  created_at: string;
  updated_at: string;
}

export interface User {
  id: string; // matches auth.users.id
  tenant_id: string;
  email: string;
  role: UserRole;
  full_name: string | null;
  phone: string | null;
  created_at: string;
}

export interface Intake {
  id: string;
  tenant_id: string;
  name: string; // e.g. "April 2026 Intake" / "ဧပြီ ၂၀၂၆ စာရင်းသွင်းမှု"
  year: number;
  slug: string; // stable URL slug, set once on creation (e.g. "april-2026")
  hero_image_url: string | null; // hero banner for public enrollment page
  status: IntakeStatus;
  priority_open_at: string | null; // start of the interest head-start window, before public sale
  ticket_qr_format: "jwt" | "uuid"; // what the e-ticket QR encodes; see src/lib/tickets/qrPayload.ts
  organiser_terms: string | null; // organiser's event rules shown to buyers before ordering; null = none
  email_terms: string | null; // organiser's terms printed in the confirmation email; not shown at checkout; null = none
  font_css_url: string | null; // Adobe Fonts stylesheet for the landing page; see src/lib/eventFont.ts
  font_family: string | null; // CSS font-family from that stylesheet; set with font_css_url
  /** Account-bound tickets: bought signed in, shown only on the buyer's phone (20261122130000). */
  ticket_protection: boolean;
  created_at: string;
}

export type ClassMode = "online" | "offline";

export interface Class {
  id: string;
  intake_id: string;
  tenant_id: string;
  level: string;
  fee_amount: number;
  seat_total: number;
  seat_remaining: number;
  enrollment_open_at: string | null;
  enrollment_close_at: string | null;
  status: ClassStatus;
  mode: ClassMode;
  event_date: string | null;
  start_time: string | null;
  end_time: string | null;
  venue: string | null;
  image_url: string | null;
  /** Printed in the confirmation email for this tier. Empty for most tiers. */
  email_image_url: string | null;
  /** Shown on the enrollment page in place of "SOLD OUT" once the tier is full. */
  sold_out_label: string | null;
  sold_out_badge_label: string | null;
  max_tickets_per_person: number;
  /** Admissions issued per unit sold; 1 for an ordinary tier, 3 for a "3-Pack". */
  pack_size: number;
  /** Display only: regular price of the package as single tickets. */
  compare_at_amount: number | null;
  created_at: string;
}

export interface Enrollment {
  id: string;
  enrollment_ref: string; // e.g. "NM-2026-00042" (auto-generated)
  class_id: string | null; // null for cart enrollments (uses enrollment_items)
  tenant_id: string;
  student_name_en: string; // name in English
  student_name_mm: string | null; // name in Myanmar script
  nrc_number: string | null; // Myanmar National Registration Card
  phone: string;
  email: string | null;
  form_data: Record<string, string> | null;
  quantity: number;
  status: EnrollmentStatus;
  enrolled_at: string;
  internal_test_at: string | null;
  internal_test_reason: string | null;
  // Physical ticket handed over for the whole order. Not the order or payment status.
  collected_at: string | null;
  collected_by: string | null;
  collected_by_name: string | null;
  // Terms of Sale consent — null on orders placed before consent existed.
  terms_accepted_at: string | null;
  terms_version: string | null;
  organiser_terms_sha256: string | null;
  messenger_psid: string | null;
  telegram_chat_id: string | null;
  telegram_link_pending_chat_id: string | null;
  telegram_phone: string | null;
  telegram_link_token: string | null;
  telegram_link_token_expires_at: string | null;
  /** The signed-in buyer (auth.users.id) who placed the order; null for guest orders. */
  buyer_id: string | null;
  // The price saved when payment first started. All null until then, and
  // always null on orders placed before promo codes were turned on.
  price_locked_at?: string | null;
  locked_ticket_subtotal?: number | null;
  locked_discount?: number | null;
  locked_platform_fee?: number | null;
}

export interface Payment {
  id: string;
  enrollment_id: string;
  tenant_id: string;
  amount: number;
  /**
   * The online platform fee included in `amount` (20260903090000). Tickets are
   * `amount - platform_fee`; 0 for bank transfers, free orders, partial-payment
   * top-ups, and every row predating the column.
   */
  platform_fee: number;
  /**
   * KBZPay merchant id (KBZPAY_<ID>_*) that created this order. Set once at
   * insert and immutable; null for every other payment method.
   */
  kbzpay_merchant: string | null;
  /**
   * CB Bank merchant id (CBMMQR_<ID>_*) that created this QR. Set once at
   * insert and immutable; null for every other payment method.
   */
  cbmmqr_merchant: string | null;
  /** The provider's own order reference (CB: the QR's reference); null otherwise. */
  provider_order_ref: string | null;
  proof_image_url: string | null;
  proof_image_urls: string[];
  bank_reference: string | null;
  admin_note: string | null;
  received_amount: number | null;
  payment_method: string | null; // 'manual_upload' | 'abank_mmqr' | 'mmqr' | 'stripe'
  payment_ref: string | null;
  mmqr_status: string | null;
  paid_at: string | null;
  stripe_session_id: string | null;
  stripe_payment_intent_id: string | null;
  payer_institution: string | null;
  status: PaymentStatus;
  verified_by: string | null; // references users.id
  verified_by_agent: number | null; // telegram chat_id of agent verifier
  hitpay_payment_id: string | null; // HitPay payment request ID
  // Stripe settlement contract (Plan v18): snapshot validated at settlement,
  // never recomputed; attempt identity + flow travel together (CHECK-enforced).
  provider_amount_minor: number | null;
  provider_currency: string | null;
  integration_flow: "direct_payment_intent" | "hosted_checkout" | null;
  attempt_seq: number | null;
  card_brand: string | null;
  card_last4: string | null;
  verified_at: string | null;
  created_at: string;
}

// One row per (provider object, conflict type). Money-adjacent anomalies are
// recorded here rather than silently logged; cleanup_status='pending' means a
// payable object still exists — reopening sales requires zero such rows.
export interface PaymentSettlementConflict {
  id: string;
  provider: "stripe";
  provider_object_id: string;
  first_source_type: "webhook_event" | "creation_request";
  first_source_id: string;
  last_source_type: "webhook_event" | "creation_request";
  last_source_id: string;
  payment_id: string | null;
  enrollment_id: string | null;
  conflict_type: string;
  expected_amount_minor: number | null;
  actual_amount_minor: number | null;
  expected_currency: string | null;
  actual_currency: string | null;
  status: "open" | "resolved";
  cleanup_status: "none" | "pending" | "done";
  occurrence_count: number;
  created_at: string;
  resolved_at: string | null;
  resolution_note: string | null;
}

export interface EnrollmentItem {
  id: string;
  enrollment_id: string;
  class_id: string;
  tenant_id: string;
  quantity: number;
  fee_amount: number;
  created_at: string;
}

export interface Ticket {
  id: string;
  tenant_id: string;
  intake_id: string;
  enrollment_id: string;
  class_id: string;
  tier: string;
  admits: number;
  seat_no: number;
  exp: string;
  kid: string;
  status: "valid" | "void";
  first_scan_at: string | null;
  first_scan_gate: string | null;
  // Multi-day tickets only: the latest entry, one per day.
  last_scan_date: string | null;
  last_scan_at: string | null;
  last_scan_gate: string | null;
  /** A friend who claimed this seat. NULL: the seat is with the order's buyer. */
  holder_buyer_id: string | null;
  created_at: string;
}

export interface ScannerApiKey {
  id: string;
  tenant_id: string;
  name: string;
  key_hash: string;
  key_prefix: string;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface ClassChannel {
  id: string;
  tenant_id: string;
  intake_id: string;
  class_id: string;
  telegram_channel_id: string;
  telegram_channel_name: string | null;
  telegram_invite_link: string | null;
  created_at: string;
  updated_at: string;
}

export interface BankAccount {
  id: string;
  tenant_id: string;
  bank_name: string;
  account_number: string;
  account_holder: string;
  is_active: boolean;
  qr_code_url: string | null;
  created_at: string;
}

export interface MarketingPageVersion {
  id: string;
  status: "draft" | "published" | "archived";
  content: unknown;
  revision: number;
  created_by: string | null;
  published_by: string | null;
  created_at: string;
  updated_at: string;
  published_at: string | null;
}

// ─── Buyer accounts (service-role only) ───────────────────────────────────────

export interface BuyerProfile {
  id: string;
  email: string;
  // Unverified contact number; never used to sign in or find orders.
  phone_e164: string | null;
  name: string | null;
  locale: "my" | "en";
  is_reviewer: boolean;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface BuyerProfileClaim {
  user_id: string;
  token: string;
  claimed_at: string;
}

export interface MobileRateLimit {
  key: string;
  window_start: string;
  count: number;
}

// ─── Account-bound tickets (service-role only, 20261122130000) ────────────────

export type TicketDeviceRevokedBy = "rebind" | "holder_changed" | "account_deleted" | "order_moved";

export interface TicketDevice {
  id: string;
  ticket_id: string;
  buyer_id: string | null;
  /** Raw uncompressed P-256 point, base64url without padding (87 chars). */
  public_key: string;
  created_at: string;
  revoked_at: string | null;
  revoked_by: TicketDeviceRevokedBy | null;
}

export interface TicketShareLink {
  id: string;
  ticket_id: string;
  /** SHA-256 hex of the link's token. The token itself is never stored. */
  token_hash: string;
  created_by: string | null;
  created_at: string;
  /** Display only; every function recomputes the cutoff. */
  expires_at: string | null;
  claimed_by: string | null;
  claimed_at: string | null;
  cancelled_at: string | null;
}

export type TicketHolderEventType =
  | "link_created"
  | "link_cancelled"
  | "claimed"
  | "given_back"
  | "holder_deleted"
  | "voided"
  | "order_moved";

export interface TicketHolderEvent {
  id: string;
  ticket_id: string;
  event: TicketHolderEventType;
  actor_buyer_id: string | null;
  /** A public.users row (order_moved); at most one actor column is set. */
  actor_staff_id: string | null;
  from_buyer_id: string | null;
  to_buyer_id: string | null;
  created_at: string;
}

export interface OrderMove {
  id: string;
  enrollment_id: string;
  tenant_id: string;
  from_buyer_id: string | null;
  to_buyer_id: string | null;
  moved_by: string | null;
  reason: string;
  created_at: string;
}

// ─── Supabase Database shape ──────────────────────────────────────────────────

export interface Database {
  public: {
    Tables: {
      tenants: {
        Row: Tenant;
        Insert: Omit<Tenant, "id" | "created_at">;
        Update: Partial<Omit<Tenant, "id" | "created_at">>;
      };
      users: {
        Row: User;
        Insert: Omit<User, "created_at">;
        Update: Partial<Omit<User, "id" | "created_at">>;
      };
      intakes: {
        Row: Intake;
        Insert: Omit<Intake, "id" | "created_at">;
        Update: Partial<Omit<Intake, "id" | "created_at">>;
      };
      classes: {
        Row: Class;
        Insert: Omit<Class, "id" | "created_at">;
        Update: Partial<Omit<Class, "id" | "created_at">>;
      };
      enrollments: {
        Row: Enrollment;
        Insert: Omit<
          Enrollment,
          "id" | "enrollment_ref" | "enrolled_at" | "internal_test_at" | "internal_test_reason"
          | "collected_at" | "collected_by" | "collected_by_name"
        >;
        Update: Partial<Omit<Enrollment, "id" | "enrollment_ref" | "enrolled_at">>;
      };
      payments: {
        Row: Payment;
        Insert: Omit<Payment, "id" | "created_at">;
        Update: Partial<Omit<Payment, "id" | "created_at">>;
      };
      bank_accounts: {
        Row: BankAccount;
        Insert: Omit<BankAccount, "id" | "created_at">;
        Update: Partial<Omit<BankAccount, "id" | "created_at">>;
      };
      enrollment_items: {
        Row: EnrollmentItem;
        Insert: Omit<EnrollmentItem, "id" | "created_at">;
        Update: Partial<Omit<EnrollmentItem, "id" | "created_at">>;
      };
      marketing_page_versions: {
        Row: MarketingPageVersion;
        Insert: Partial<MarketingPageVersion> & { status: MarketingPageVersion["status"]; content: unknown };
        Update: Partial<MarketingPageVersion>;
      };
      buyer_profiles: {
        Row: BuyerProfile;
        Insert: Pick<BuyerProfile, "id" | "email"> &
          Partial<Omit<BuyerProfile, "id" | "email">>;
        Update: Partial<Omit<BuyerProfile, "id" | "created_at">>;
      };
      buyer_profile_claims: {
        Row: BuyerProfileClaim;
        Insert: BuyerProfileClaim;
        Update: Partial<BuyerProfileClaim>;
      };
      mobile_rate_limits: {
        Row: MobileRateLimit;
        Insert: Omit<MobileRateLimit, "count"> & { count?: number };
        Update: Partial<MobileRateLimit>;
      };
      // Audit trail: service_role may SELECT, INSERT, UPDATE; never DELETE.
      ticket_devices: {
        Row: TicketDevice;
        Insert: Pick<TicketDevice, "ticket_id" | "public_key"> &
          Partial<Omit<TicketDevice, "ticket_id" | "public_key">>;
        Update: Partial<Omit<TicketDevice, "id" | "created_at">>;
      };
      // Append-only: service_role may SELECT, INSERT.
      order_moves: {
        Row: OrderMove;
        Insert: Pick<OrderMove, "enrollment_id" | "tenant_id" | "reason"> &
          Partial<Omit<OrderMove, "enrollment_id" | "tenant_id" | "reason">>;
        Update: Record<string, never>;
      };
      // service_role: ticket_share_links SELECT, INSERT, UPDATE; ticket_holder_events
      // SELECT, INSERT only (append-only).
      ticket_share_links: {
        Row: TicketShareLink;
        Insert: Pick<TicketShareLink, "ticket_id" | "token_hash"> &
          Partial<Omit<TicketShareLink, "ticket_id" | "token_hash">>;
        Update: Partial<Omit<TicketShareLink, "id" | "created_at">>;
      };
      ticket_holder_events: {
        Row: TicketHolderEvent;
        Insert: Pick<TicketHolderEvent, "ticket_id" | "event"> &
          Partial<Omit<TicketHolderEvent, "ticket_id" | "event">>;
        Update: Record<string, never>;
      };
    };
    Views: Record<string, never>;
    Functions: {
      create_marketing_draft: {
        Args: { p_base_published_id: string | null; p_content: unknown; p_user_id: string };
        Returns: string;
      };
      publish_marketing_draft: {
        Args: { p_expected_revision: number; p_user_id: string };
        Returns: string;
      };
      get_my_tenant_id: {
        Args: Record<string, never>;
        Returns: string;
      };
      seed_default_classes: {
        Args: { p_intake_id: string; p_tenant_id: string; p_seat_total?: number };
        Returns: void;
      };
      submit_cart_enrollment: {
        Args: {
          p_items: string;
          p_tenant_id?: string | null;
          p_priority_token_hash?: string | null;
          p_idempotency_key?: string | null;
          p_buyer_id?: string | null;
        };
        Returns: SubmitCartEnrollmentResult;
      };
      submit_enrollment: {
        Args: {
          p_class_id: string;
          p_idempotency_key?: string | null;
          p_quantity?: number;
          p_priority_token_hash?: string | null;
          p_buyer_id?: string | null;
        };
        Returns: SubmitEnrollmentResult;
      };
      // Buyer accounts: service_role only.
      claim_buyer_profile: {
        Args: { p_user_id: string };
        // A claim token (uuid), 'exists', or null while another caller holds a fresh claim.
        Returns: string | null;
      };
      buyer_profile_claim_held: {
        Args: { p_user_id: string; p_token: string };
        Returns: boolean;
      };
      create_buyer_profile: {
        Args: { p_user_id: string; p_token: string; p_email: string };
        Returns: "created" | "existing" | "lost";
      };
      release_buyer_profile_claim: {
        Args: { p_user_id: string; p_token: string };
        Returns: void;
      };
      consume_rate_limit: {
        Args: { p_key: string; p_window_seconds: number; p_limit: number };
        Returns: boolean;
      };
      // Account-bound tickets: service_role only. One generic refusal each.
      bind_ticket_device: {
        Args: { p_ticket_id: string; p_tenant_id: string; p_buyer_id: string; p_public_key: string };
        Returns: "bound_first" | "bound_again" | "unchanged" | "refused";
      };
      move_order_buyer: {
        Args: {
          p_enrollment_id: string;
          p_tenant_id: string;
          p_staff_user_id: string;
          p_to_buyer_id: string;
          p_reason: string;
        };
        Returns: { result: "moved" | "refused"; from_buyer_id: string | null }[];
      };
      revoke_buyer_ticket_devices: {
        Args: { p_buyer_id: string };
        Returns: number;
      };
      // Seat sharing (plan 4): service_role only. One generic refusal each.
      share_cutoff: {
        Args: { p_event_date: string | null };
        Returns: string | null;
      };
      seat_open_for_sharing: {
        Args: { p_ticket_id: string; p_tenant_id: string };
        Returns: boolean;
      };
      create_share_link: {
        Args: { p_ticket_id: string; p_tenant_id: string; p_leader_id: string; p_token_hash: string };
        Returns: { result: "created" | "refused"; expires_at: string | null }[];
      };
      cancel_share_link: {
        Args: { p_ticket_id: string; p_tenant_id: string; p_leader_id: string };
        Returns: "cancelled" | "none" | "refused";
      };
      preview_share_link: {
        Args: { p_token_hash: string; p_tenant_id: string; p_claimer_id: string };
        Returns: { event_name: string; tier: string; seat_no: number; event_date: string }[];
      };
      claim_share_link: {
        Args: { p_token_hash: string; p_tenant_id: string; p_claimer_id: string };
        Returns: { result: "claimed" | "refused"; ticket_id: string | null; leader_id: string | null }[];
      };
      give_back_seat: {
        Args: { p_ticket_id: string; p_tenant_id: string; p_holder_id: string };
        Returns: { result: "given_back" | "refused"; leader_id: string | null }[];
      };
      void_enrollment_tickets: {
        Args: { p_enrollment_id: string };
        Returns: number;
      };
    };
    Enums: {
      plan_type: PlanType;
      user_role: UserRole;
      intake_status: IntakeStatus;
      jlpt_level: JlptLevel;
      class_status: ClassStatus;
      enrollment_status: EnrollmentStatus;
      payment_status: PaymentStatus;
      myanmar_bank: MyanmarBank;
    };
  };
}
