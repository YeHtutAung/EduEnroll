-- ─── Lock an event's QR format once it has orders ───────────────────────────
--
-- Buyers hold e-ticket QRs in the event's format, and the gate's scanner reads
-- only one format. PATCH /api/intakes/[id] counts orders before switching the
-- format, but that count and the UPDATE are separate statements: an order
-- committed between them would leave a buyer with a QR the scanner can't read
-- (Codex review of PR #533). This trigger makes the check part of the UPDATE.
--
-- Same shape as intakes_lock_ticket_protection (20261122130000_leaders_phone):
-- both checkout functions take FOR SHARE on the intake before creating an
-- order, so this UPDATE's row lock waits for an in-flight checkout, and the
-- trigger's EXISTS then sees the committed order.
--
-- SECURITY DEFINER: the PATCH updates through the owner's RLS client; the lock
-- must see every order whatever that client can read.
--
-- A deliberate change after sales, with re-sent e-tickets
-- (scripts/resend-etickets.ts), now needs an operator to disable this trigger
-- inside the same transaction on purpose.
--
-- DEPLOY ORDER: either order is safe. Apply after
-- 20261223120000_intake_qr_default_uuid.sql.
-- Rollback: supabase/rollbacks/20261223130000_intake_qr_format_lock.down.sql

BEGIN;

CREATE FUNCTION public.intakes_lock_ticket_qr_format()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.ticket_qr_format IS DISTINCT FROM OLD.ticket_qr_format AND (
       EXISTS (SELECT 1 FROM public.enrollments e
                 JOIN public.classes c ON c.id = e.class_id
                WHERE c.intake_id = NEW.id)
    OR EXISTS (SELECT 1 FROM public.enrollment_items ei
                 JOIN public.classes c ON c.id = ei.class_id
                WHERE c.intake_id = NEW.id)
  ) THEN
    RAISE EXCEPTION 'ticket_qr_format_locked' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

-- A trigger function; nobody calls it directly.
REVOKE ALL ON FUNCTION public.intakes_lock_ticket_qr_format() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER intakes_lock_ticket_qr_format
  BEFORE UPDATE OF ticket_qr_format ON public.intakes
  FOR EACH ROW EXECUTE FUNCTION public.intakes_lock_ticket_qr_format();

COMMIT;
