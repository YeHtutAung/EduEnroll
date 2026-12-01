-- Physical ticket collected
--
-- A buyer can come before event day and take their physical ticket. Staff
-- press "Collected" on the order; the whole order (every ticket in it) counts
-- as collected. Once collected, the order's e-ticket QRs no longer admit at
-- the gate: the physical ticket replaces them (owner decision 2026-12-01).
--
-- This is NOT the order or payment status, and it changes neither. It never
-- touches tickets.status either, so undoing it can't bring back a ticket that
-- was voided for another reason (refund, removed runner).
--
-- enrollments.collected_at      -- when staff marked it collected. NULL = not collected.
-- enrollments.collected_by      -- the staff user who pressed it.
-- enrollments.collected_by_name -- their name or email at that moment, kept
--                                  for display if the account is later deleted.
--
-- Additive. Existing rows get NULL and behave as before.
--
-- DEPLOY ORDER: apply BEFORE the code. The gate scan route reads
-- enrollments.collected_at; without the column EVERY scan fails with 500.
-- Rollback: supabase/rollbacks/20261201120000_order_ticket_collected.down.sql
-- ============================================================================

BEGIN;

ALTER TABLE public.enrollments
  ADD COLUMN IF NOT EXISTS collected_at timestamptz,
  ADD COLUMN IF NOT EXISTS collected_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS collected_by_name text;

-- Who and when go with the mark: no name without a time.
ALTER TABLE public.enrollments
  DROP CONSTRAINT IF EXISTS enrollments_collected_consistent;
ALTER TABLE public.enrollments
  ADD CONSTRAINT enrollments_collected_consistent
  CHECK (collected_at IS NOT NULL OR (collected_by IS NULL AND collected_by_name IS NULL));

COMMENT ON COLUMN public.enrollments.collected_at IS
  'Physical ticket handed over (whole order). NULL = not collected. Not the order or payment status.';
COMMENT ON COLUMN public.enrollments.collected_by IS
  'Staff user who marked the order collected.';
COMMENT ON COLUMN public.enrollments.collected_by_name IS
  'That staff member''s name or email when they marked it.';

NOTIFY pgrst, 'reload schema';

COMMIT;
