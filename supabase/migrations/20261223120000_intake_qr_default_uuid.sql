-- ─── New events default to the bare-id ('uuid') e-ticket QR ─────────────────
--
-- Owner decision 2026-12-23: event-day gates may have no internet, so entry is
-- checked by a third-party scanner loaded with a ticket list
-- (scripts/export-scanner-tickets.ts). That scanner reads the bare ticket id.
-- The signed 'jwt' QR is now chosen per event, on the organiser's request, in
-- the event edit form; account-bound tickets require it
-- (intakes_ticket_protection_needs_jwt).
--
-- Changes the column DEFAULT only. Existing events keep their format, so no
-- ticket already issued or emailed changes.
--
-- DEPLOY ORDER: either order is safe. The code never relies on the default:
-- it reads each event's stored format. Apply this before the code so events
-- created after the deploy get 'uuid'.
-- Rollback: supabase/rollbacks/20261223120000_intake_qr_default_uuid.down.sql

ALTER TABLE public.intakes
  ALTER COLUMN ticket_qr_format SET DEFAULT 'uuid';

COMMENT ON COLUMN public.intakes.ticket_qr_format IS
  'What the e-ticket QR encodes: uuid (bare tickets.id, third-party list scanner; the default since 2026-12-23) or jwt (signed token, kuunyi-scanner; required for ticket_protection).';
