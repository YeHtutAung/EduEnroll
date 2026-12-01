-- Rollback for 20261201120000_order_ticket_collected.sql.
--
-- DATA LOSS: every "collected" mark is gone. Deploy code that no longer reads
-- enrollments.collected_* FIRST, or every gate scan fails with 500.

BEGIN;

DROP TRIGGER IF EXISTS trg_enrollments_guard_collected ON public.enrollments;
DROP FUNCTION IF EXISTS public.guard_enrollment_collected();

ALTER TABLE public.enrollments
  DROP CONSTRAINT IF EXISTS enrollments_collected_consistent;

ALTER TABLE public.enrollments
  DROP COLUMN IF EXISTS collected_by_name,
  DROP COLUMN IF EXISTS collected_by,
  DROP COLUMN IF EXISTS collected_at;

NOTIFY pgrst, 'reload schema';

COMMIT;
