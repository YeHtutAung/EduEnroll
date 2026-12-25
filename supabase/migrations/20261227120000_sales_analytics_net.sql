-- Sales Analytics after promo discounts.
-- Design: docs/superpowers/specs/2026-12-24-promo-codes-design.md, section 8
--
-- Replaces sales_analytics and sales_not_converted from 20261119144828. Only
-- the money changes:
--   gross     a line before its discount. A single-type order uses its saved
--             price, then the price its code was applied to, then today's price.
--             Cart lines already carry their own price.
--   discount  the ticket type's share, from promo_redemption_lines. It is saved
--             once per type, so if an order holds two lines of one type, only the
--             first carries it. Lines are always added up by type or more.
--   fee       gross - discount. Every revenue figure adds this up.
-- 'price_tiers' groups by gross, so a discount never makes a new price tier.
-- 'discounts' is new. An order with no code and no saved price is unchanged,
-- except that sales_not_converted lists a ticket type once per order.
--
-- SECURITY INVOKER, as before: row-level security on the promo tables applies
-- too. Access is unchanged; CREATE OR REPLACE keeps the grants.
--
-- The read rules on the two promo tables let in exactly the same people, but are
-- now checked once per query instead of once per row. With 15,000 discounted
-- orders the report took 9.6 s, over the 8 s limit for a signed-in user. Now 1.5.
--
-- Needs 20261225120000_promo_codes. Safe before or after its code: the page
-- reads a missing 'discounts' as 0. Must be on a database before promo codes
-- are turned on there, or revenue is overstated.
-- Rollback: supabase/rollbacks/20261227120000_sales_analytics_net.down.sql

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER POLICY promo_redemptions_select ON public.promo_redemptions
  USING (tenant_id = (SELECT public.get_my_tenant_id())
         AND (SELECT public.get_my_role()) IN ('owner', 'admin', 'staff', 'superadmin'));
ALTER POLICY promo_redemption_lines_select ON public.promo_redemption_lines
  USING (redemption_id IN (SELECT r.id FROM public.promo_redemptions r));

CREATE OR REPLACE FUNCTION public.sales_analytics(
  p_intake_id uuid,
  p_from      date DEFAULT NULL,   -- MMT date, inclusive
  p_to        date DEFAULT NULL,   -- MMT date, inclusive
  p_class_id  uuid DEFAULT NULL    -- ticket type
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
WITH
-- Every confirmed/rejected line of the event, before date and type filters.
event_lines AS (
  SELECT
    e.id                                                     AS enrollment_id,
    e.enrollment_ref                                         AS ref,
    e.status::text                                           AS status,
    (e.enrolled_at AT TIME ZONE 'Asia/Yangon')::date         AS d,
    extract(hour FROM e.enrolled_at AT TIME ZONE 'Asia/Yangon')::int AS h,
    NULLIF(lower(trim(coalesce(e.email, ''))) || coalesce(e.phone, ''), '') AS buyer,
    c.id                                                     AS class_id,
    c.level                                                  AS ticket_type,
    CASE WHEN ei.id IS NOT NULL THEN ei.quantity
         ELSE coalesce(e.quantity, 1) END                    AS qty,
    CASE WHEN ei.id IS NOT NULL THEN ei.fee_amount::bigint * ei.quantity
         ELSE coalesce(e.locked_ticket_subtotal, pr.ticket_subtotal,
                       c.fee_amount::bigint * coalesce(e.quantity, 1)) END AS gross,
    CASE WHEN row_number() OVER (PARTITION BY e.id, c.id ORDER BY ei.id) = 1
         THEN coalesce(pl.discount_amount, 0) ELSE 0 END::bigint AS discount
  FROM public.enrollments e
  JOIN public.intakes i ON i.id = p_intake_id
  LEFT JOIN public.enrollment_items ei
         ON e.class_id IS NULL AND ei.enrollment_id = e.id
  JOIN public.classes c ON c.id = coalesce(e.class_id, ei.class_id)
  LEFT JOIN public.promo_redemptions pr ON pr.enrollment_id = e.id
  LEFT JOIN public.promo_redemption_lines pl ON pl.redemption_id = pr.id AND pl.class_id = c.id
  WHERE c.intake_id = p_intake_id
    AND e.tenant_id = i.tenant_id
    AND e.internal_test_at IS NULL
    AND e.status IN ('confirmed', 'rejected')
),
lines AS (
  SELECT *, gross - discount AS fee FROM event_lines
  WHERE (p_from IS NULL OR d >= p_from)
    AND (p_to   IS NULL OR d <= p_to)
    AND (p_class_id IS NULL OR class_id = p_class_id)
),
conf AS (SELECT * FROM lines WHERE status = 'confirmed'),
rej  AS (SELECT * FROM lines WHERE status = 'rejected'),
today AS (SELECT (now() AT TIME ZONE 'Asia/Yangon')::date AS t),
-- Launch = first MMT day with a confirmed sale for the event (filters ignored).
launch AS (SELECT min(d) AS l FROM event_lines WHERE status = 'confirmed'),
anchor AS (
  SELECT least(coalesce(p_to, (SELECT t FROM today)), (SELECT t FROM today)) AS a
),
-- The two 7-day windows, minus days before launch+2 (launch days and the
-- quiet days before sales opened are not "normal" days).
win AS (
  SELECT g::date AS d,
         CASE WHEN g::date > (SELECT a FROM anchor) - 7 THEN 'last' ELSE 'prev' END AS w
  FROM generate_series((SELECT a FROM anchor) - 13, (SELECT a FROM anchor), interval '1 day') g
  WHERE (SELECT l FROM launch) IS NOT NULL
    AND g::date >= (SELECT l FROM launch) + 2
),
win_stats AS (
  SELECT w,
         count(*)                                                    AS days,
         coalesce(sum((SELECT sum(qty) FROM conf c WHERE c.d = win.d)), 0) AS tickets
  FROM win GROUP BY w
),
days AS (
  SELECT g::date AS d
  FROM generate_series(
         coalesce(p_from, (SELECT min(d) FROM lines)),
         coalesce(p_to,   (SELECT max(d) FROM lines)),
         interval '1 day') g
  WHERE (SELECT count(*) FROM lines) > 0
),
order_sizes AS (
  SELECT ref, sum(qty) AS n FROM conf GROUP BY ref
),
rej_buyers  AS (SELECT DISTINCT buyer FROM rej  WHERE buyer IS NOT NULL),
conf_buyers AS (SELECT DISTINCT buyer FROM conf WHERE buyer IS NOT NULL)
SELECT jsonb_build_object(
  'kpis', jsonb_build_object(
    'revenue',          (SELECT coalesce(sum(fee), 0) FROM conf),
    'discounts',        (SELECT coalesce(sum(discount), 0) FROM conf),
    'tickets',          (SELECT coalesce(sum(qty), 0) FROM conf),
    'confirmed_orders', (SELECT count(DISTINCT ref) FROM conf),
    'unique_buyers',    (SELECT count(DISTINCT buyer) FROM conf),
    'rejected_orders',  (SELECT count(DISTINCT ref) FROM rej),
    'rejected_value',   (SELECT coalesce(sum(fee), 0) FROM rej),
    'last7', jsonb_build_object(
      'anchor',        (SELECT a FROM anchor),
      'launch',        (SELECT l FROM launch),
      'last_days',     (SELECT days    FROM win_stats WHERE w = 'last'),
      'last_tickets',  (SELECT tickets FROM win_stats WHERE w = 'last'),
      'prev_days',     (SELECT days    FROM win_stats WHERE w = 'prev'),
      'prev_tickets',  (SELECT tickets FROM win_stats WHERE w = 'prev')
    )
  ),
  'daily', coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'date', days.d,
             'types', coalesce((
               SELECT jsonb_agg(jsonb_build_object(
                        'type', ticket_type, 'tickets', t, 'revenue', r)
                        ORDER BY ticket_type)
               FROM (SELECT ticket_type, sum(qty) AS t, sum(fee) AS r
                     FROM conf WHERE conf.d = days.d GROUP BY ticket_type) x
             ), '[]'::jsonb),
             'confirmed_orders', (SELECT count(DISTINCT ref) FROM conf WHERE conf.d = days.d),
             'rejected_orders',  (SELECT count(DISTINCT ref) FROM rej  WHERE rej.d  = days.d)
           ) ORDER BY days.d)
    FROM days
  ), '[]'::jsonb),
  'mix', coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'type', ticket_type, 'tickets', t, 'revenue', r) ORDER BY r DESC, ticket_type)
    FROM (SELECT ticket_type, sum(qty) AS t, sum(fee) AS r FROM conf GROUP BY ticket_type) x
  ), '[]'::jsonb),
  'price_tiers', coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'type', ticket_type, 'unit_price', unit_price, 'tickets', t,
             'first_date', f, 'last_date', l) ORDER BY ticket_type, unit_price)
    FROM (SELECT ticket_type, gross / qty AS unit_price, sum(qty) AS t, min(d) AS f, max(d) AS l
          FROM conf GROUP BY ticket_type, gross / qty) x
  ), '[]'::jsonb),
  'by_hour', (
    SELECT jsonb_agg(jsonb_build_object(
             'hour', hr, 'tickets', coalesce((SELECT sum(qty) FROM conf WHERE conf.h = hr), 0))
             ORDER BY hr)
    FROM generate_series(0, 23) hr
  ),
  'order_sizes', (
    SELECT jsonb_agg(jsonb_build_object(
             'bucket', CASE WHEN b = 10 THEN '10+' ELSE b::text END,
             'orders', (SELECT count(*) FROM order_sizes
                        WHERE CASE WHEN b = 10 THEN n >= 10 ELSE n = b END))
             ORDER BY b)
    FROM generate_series(1, 10) b
  ),
  'recovery', jsonb_build_object(
    'rejected_buyers',  (SELECT count(*) FROM rej_buyers),
    'recovered_buyers', (SELECT count(*) FROM rej_buyers r JOIN conf_buyers c USING (buyer))
  )
);
$$;

CREATE OR REPLACE FUNCTION public.sales_not_converted(
  p_intake_id uuid,
  p_from      date DEFAULT NULL,
  p_to        date DEFAULT NULL,
  p_class_id  uuid DEFAULT NULL
)
RETURNS TABLE (
  ref         text,
  name        text,
  email       text,
  phone       text,
  ticket_type text,
  qty         int,
  fee         bigint,
  enrolled_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
WITH event_orders AS (
  SELECT DISTINCT
    e.id, e.status::text AS status,
    NULLIF(lower(trim(coalesce(e.email, ''))) || coalesce(e.phone, ''), '') AS buyer
  FROM public.enrollments e
  JOIN public.intakes i ON i.id = p_intake_id
  LEFT JOIN public.enrollment_items ei
         ON e.class_id IS NULL AND ei.enrollment_id = e.id
  JOIN public.classes c ON c.id = coalesce(e.class_id, ei.class_id)
  WHERE c.intake_id = p_intake_id
    AND e.tenant_id = i.tenant_id
    AND e.internal_test_at IS NULL
),
lost AS (
  SELECT buyer FROM event_orders WHERE buyer IS NOT NULL
  GROUP BY buyer
  HAVING bool_and(status = 'rejected')
)
SELECT
  e.enrollment_ref::text,
  e.student_name_en::text,
  e.email::text,
  e.phone::text,
  c.level,
  sum(CASE WHEN ei.id IS NOT NULL THEN ei.quantity ELSE coalesce(e.quantity, 1) END)::int,
  (sum(CASE WHEN ei.id IS NOT NULL THEN ei.fee_amount::bigint * ei.quantity
            ELSE coalesce(e.locked_ticket_subtotal, pr.ticket_subtotal,
                          c.fee_amount::bigint * coalesce(e.quantity, 1)) END)
    - coalesce(max(pl.discount_amount), 0))::bigint,
  e.enrolled_at
FROM public.enrollments e
JOIN public.intakes i ON i.id = p_intake_id
LEFT JOIN public.enrollment_items ei
       ON e.class_id IS NULL AND ei.enrollment_id = e.id
JOIN public.classes c ON c.id = coalesce(e.class_id, ei.class_id)
LEFT JOIN public.promo_redemptions pr ON pr.enrollment_id = e.id
LEFT JOIN public.promo_redemption_lines pl ON pl.redemption_id = pr.id AND pl.class_id = c.id
JOIN lost l
  ON l.buyer = NULLIF(lower(trim(coalesce(e.email, ''))) || coalesce(e.phone, ''), '')
WHERE c.intake_id = p_intake_id
  AND e.tenant_id = i.tenant_id
  AND e.internal_test_at IS NULL
  AND e.status = 'rejected'
  AND (p_from IS NULL OR (e.enrolled_at AT TIME ZONE 'Asia/Yangon')::date >= p_from)
  AND (p_to   IS NULL OR (e.enrolled_at AT TIME ZONE 'Asia/Yangon')::date <= p_to)
  AND (p_class_id IS NULL OR c.id = p_class_id)
GROUP BY e.id, c.id
ORDER BY e.enrolled_at DESC, e.enrollment_ref, c.level;
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
