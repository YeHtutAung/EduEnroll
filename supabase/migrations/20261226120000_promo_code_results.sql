-- Results per promo code, for the admin Promo codes page.
-- Design: docs/superpowers/specs/2026-12-24-promo-codes-design.md, section 7
--
-- Added up here because reading the orders through the API stops at 1,000 rows.
--
-- uses           orders holding the code. Counted exactly as apply_promo_code
--                counts them, so "12 / 100" agrees with the limit buyers meet.
-- paid_orders,   confirmed orders only. net_sales is the whole order's tickets
-- net_sales,     after the discount, without the platform fee.
-- discount_given
--
-- SECURITY INVOKER: row-level security on both tables still applies.
--
-- Additive and read-only. Needs 20261225120000_promo_codes.
-- DEPLOY ORDER: apply BEFORE the code, or the Promo codes page returns 500.
-- Nothing else calls this function.
-- Rollback: supabase/rollbacks/20261226120000_promo_code_results.down.sql

BEGIN;

CREATE FUNCTION public.promo_code_results(p_tenant_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT coalesce(jsonb_object_agg(t.promo_code_id, jsonb_build_object(
           'uses', t.uses,
           'paid_orders', t.paid_orders,
           'net_sales', t.net_sales,
           'discount_given', t.discount_given)), '{}'::jsonb)
    FROM (
      SELECT r.promo_code_id,
             count(*) AS uses,
             count(*) FILTER (WHERE e.status::text = 'confirmed') AS paid_orders,
             coalesce(sum(r.ticket_subtotal::bigint - r.discount_amount)
                        FILTER (WHERE e.status::text = 'confirmed'), 0) AS net_sales,
             coalesce(sum(r.discount_amount::bigint)
                        FILTER (WHERE e.status::text = 'confirmed'), 0) AS discount_given
        FROM public.promo_redemptions r
        JOIN public.enrollments e ON e.id = r.enrollment_id AND e.tenant_id = r.tenant_id
       WHERE r.tenant_id = p_tenant_id
         AND e.status::text <> 'rejected'
         AND e.internal_test_at IS NULL
       GROUP BY r.promo_code_id
    ) t;
$$;

REVOKE ALL ON FUNCTION public.promo_code_results(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.promo_code_results(uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
