-- Rollback of 20261225120000_promo_codes.sql.
--
-- ONLY before promo codes are first turned on, and only after the code that
-- calls lock_order_price is gone: without the function no payment can start.
-- The normal way back is the switch: promo_settings.enabled_at = null.

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.promo_redemptions)
     OR EXISTS (SELECT 1 FROM public.enrollments WHERE price_locked_at IS NOT NULL) THEN
    RAISE EXCEPTION 'orders hold discounts or saved prices; this rollback would lose them';
  END IF;
END;
$$;

DROP FUNCTION public.lock_order_price(uuid, uuid, integer, integer, integer, integer);
DROP FUNCTION public.remove_promo_code(uuid, uuid);
DROP FUNCTION public.apply_promo_code(uuid, uuid, text);
DROP TABLE public.promo_redemption_lines;
DROP TABLE public.promo_redemptions;
DROP TABLE public.promo_codes;
DROP FUNCTION public.guard_promo_code();
DROP TABLE public.promo_settings;
DROP TRIGGER trg_enrollments_guard_price_lock ON public.enrollments;
DROP FUNCTION public.guard_enrollment_price_lock();
ALTER TABLE public.enrollments
  DROP CONSTRAINT enrollments_price_lock_complete,
  DROP COLUMN price_locked_at,
  DROP COLUMN locked_ticket_subtotal,
  DROP COLUMN locked_discount,
  DROP COLUMN locked_platform_fee,
  DROP CONSTRAINT enrollments_id_tenant_uniq;

NOTIFY pgrst, 'reload schema';

COMMIT;
