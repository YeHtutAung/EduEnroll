-- Rollback of 20261223130000_intake_qr_format_lock.sql. The API's own order
-- count still refuses most changes; only the race it can't see reopens.

BEGIN;
DROP TRIGGER intakes_lock_ticket_qr_format ON public.intakes;
DROP FUNCTION public.intakes_lock_ticket_qr_format();
COMMIT;
