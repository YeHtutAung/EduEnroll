-- Promo codes, discounts held by orders, and the saved order price.
-- Design: docs/superpowers/specs/2026-12-24-promo-codes-design.md
--
-- Additive. Everything starts switched off: promo_settings.enabled_at is null,
-- so no code can be applied and no ordinary order has its price saved.
--
-- DEPLOY ORDER: apply BEFORE the code. Every payment route calls
-- lock_order_price; without it no payment can start.
-- Rollback: supabase/rollbacks/20261225120000_promo_codes.down.sql. Only while
-- no order holds a discount or a saved price.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ── 1. Tenant-safe key on orders ────────────────────────────────────────────
ALTER TABLE public.enrollments
  ADD CONSTRAINT enrollments_id_tenant_uniq UNIQUE (id, tenant_id);

-- ── 2. The saved price ──────────────────────────────────────────────────────
ALTER TABLE public.enrollments
  ADD COLUMN price_locked_at        timestamptz,
  ADD COLUMN locked_ticket_subtotal integer,
  ADD COLUMN locked_discount        integer,
  ADD COLUMN locked_platform_fee    integer;

ALTER TABLE public.enrollments
  ADD CONSTRAINT enrollments_price_lock_complete CHECK (
    (price_locked_at IS NULL AND locked_ticket_subtotal IS NULL
       AND locked_discount IS NULL AND locked_platform_fee IS NULL)
    OR
    (price_locked_at IS NOT NULL AND locked_ticket_subtotal IS NOT NULL
       AND locked_discount IS NOT NULL AND locked_platform_fee IS NOT NULL
       AND locked_ticket_subtotal >= 0 AND locked_platform_fee >= 0
       AND locked_discount >= 0
       AND (locked_discount = 0 OR locked_discount < locked_ticket_subtotal))
  );

COMMENT ON COLUMN public.enrollments.price_locked_at IS
  'When payment first started. Null: the price is not saved. Set once, by lock_order_price.';

-- Staff can UPDATE their tenant's enrollments through RLS, so a policy cannot
-- protect these columns. Same pattern as guard_enrollment_collected.
CREATE FUNCTION public.guard_enrollment_price_lock()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.price_locked_at IS NULL AND NEW.locked_ticket_subtotal IS NULL
       AND NEW.locked_discount IS NULL AND NEW.locked_platform_fee IS NULL THEN
      RETURN NEW;
    END IF;
  ELSE
    IF NEW.price_locked_at IS NOT DISTINCT FROM OLD.price_locked_at
       AND NEW.locked_ticket_subtotal IS NOT DISTINCT FROM OLD.locked_ticket_subtotal
       AND NEW.locked_discount IS NOT DISTINCT FROM OLD.locked_discount
       AND NEW.locked_platform_fee IS NOT DISTINCT FROM OLD.locked_platform_fee THEN
      RETURN NEW;
    END IF;
    IF OLD.price_locked_at IS NOT NULL THEN
      RAISE EXCEPTION 'the saved order price cannot be changed' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF coalesce(auth.role(), '') = 'service_role'
     OR (coalesce(auth.role(), '') = '' AND current_user IN ('postgres', 'supabase_admin')) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'the order price can only be saved by the platform' USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_enrollments_guard_price_lock
  BEFORE INSERT OR UPDATE OF price_locked_at, locked_ticket_subtotal, locked_discount, locked_platform_fee
  ON public.enrollments
  FOR EACH ROW EXECUTE FUNCTION public.guard_enrollment_price_lock();

-- ── 3. The switch ───────────────────────────────────────────────────────────
CREATE TABLE public.promo_settings (
  id         boolean PRIMARY KEY DEFAULT true CHECK (id),
  enabled_at timestamptz
);
INSERT INTO public.promo_settings DEFAULT VALUES;
ALTER TABLE public.promo_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.promo_settings FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, UPDATE ON public.promo_settings TO service_role;
COMMENT ON COLUMN public.promo_settings.enabled_at IS
  'Null: promo codes and price saving are off. Set only to now(), 15 minutes after the new code is live (design section 10).';

-- ── 4. Codes ────────────────────────────────────────────────────────────────
CREATE TABLE public.promo_codes (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  code             text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{3,30}$'),
  discount_type    text NOT NULL CHECK (discount_type IN ('percent', 'fixed')),
  discount_value   integer NOT NULL CHECK (discount_value > 0),
  intake_id        uuid,   -- null = every event of the tenant
  starts_at        timestamptz,
  ends_at          timestamptz,
  max_uses         integer CHECK (max_uses >= 1),
  is_active        boolean NOT NULL DEFAULT true,
  first_applied_at timestamptz,
  created_by       uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT promo_codes_id_tenant_uniq UNIQUE (id, tenant_id),
  CONSTRAINT promo_codes_tenant_code_uniq UNIQUE (tenant_id, code),
  CONSTRAINT promo_codes_percent_range CHECK (discount_type <> 'percent' OR discount_value <= 99),
  CONSTRAINT promo_codes_dates CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at),
  -- CASCADE, never SET NULL: that would turn a one-event code into an
  -- every-event code.
  CONSTRAINT promo_codes_intake_fk FOREIGN KEY (intake_id, tenant_id)
    REFERENCES public.intakes (id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX promo_codes_intake_idx ON public.promo_codes (intake_id);

CREATE FUNCTION public.guard_promo_code()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_platform boolean := coalesce(auth.role(), '') = 'service_role'
    OR (coalesce(auth.role(), '') = '' AND session_user IN ('postgres', 'supabase_admin'));
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Allow the cascade when the whole tenant or event is being deleted: the
    -- parent row is already gone by then. Orders still holding the code are
    -- protected by promo_redemptions_code_fk.
    IF OLD.first_applied_at IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.tenants WHERE id = OLD.tenant_id)
       AND (OLD.intake_id IS NULL OR EXISTS (SELECT 1 FROM public.intakes WHERE id = OLD.intake_id)) THEN
      RAISE EXCEPTION 'promo_code_used' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.first_applied_at IS NOT NULL AND NOT v_platform THEN
      RAISE EXCEPTION 'first_applied_at is set by the platform' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'a promo code cannot change tenant' USING ERRCODE = '42501';
  END IF;
  IF NEW.first_applied_at IS DISTINCT FROM OLD.first_applied_at
     AND (OLD.first_applied_at IS NOT NULL OR NOT v_platform) THEN
    RAISE EXCEPTION 'first_applied_at is set once, by the platform' USING ERRCODE = '42501';
  END IF;
  IF OLD.first_applied_at IS NOT NULL
     AND (NEW.code, NEW.discount_type, NEW.discount_value, NEW.intake_id, NEW.starts_at)
         IS DISTINCT FROM
         (OLD.code, OLD.discount_type, OLD.discount_value, OLD.intake_id, OLD.starts_at) THEN
    RAISE EXCEPTION 'promo_code_locked' USING ERRCODE = 'P0001';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_promo_codes_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.promo_codes
  FOR EACH ROW EXECUTE FUNCTION public.guard_promo_code();

-- ── 5. Discounts held by orders ─────────────────────────────────────────────
CREATE TABLE public.promo_redemptions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL,
  enrollment_id   uuid NOT NULL,
  promo_code_id   uuid NOT NULL,
  code            text NOT NULL,
  discount_type   text NOT NULL CHECK (discount_type IN ('percent', 'fixed')),
  discount_value  integer NOT NULL,
  ticket_subtotal integer NOT NULL,
  discount_amount integer NOT NULL,
  applied_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT promo_redemptions_one_per_order UNIQUE (enrollment_id),
  CONSTRAINT promo_redemptions_amount CHECK (discount_amount > 0 AND discount_amount < ticket_subtotal),
  -- Both composite: one tenant's code can never be joined to another's order.
  CONSTRAINT promo_redemptions_order_fk FOREIGN KEY (enrollment_id, tenant_id)
    REFERENCES public.enrollments (id, tenant_id) ON DELETE CASCADE,
  CONSTRAINT promo_redemptions_code_fk FOREIGN KEY (promo_code_id, tenant_id)
    REFERENCES public.promo_codes (id, tenant_id)
);
CREATE INDEX promo_redemptions_code_idx ON public.promo_redemptions (promo_code_id);
CREATE INDEX promo_redemptions_tenant_idx ON public.promo_redemptions (tenant_id);

CREATE TABLE public.promo_redemption_lines (
  redemption_id   uuid NOT NULL REFERENCES public.promo_redemptions(id) ON DELETE CASCADE,
  class_id        uuid NOT NULL REFERENCES public.classes(id),
  discount_amount integer NOT NULL CHECK (discount_amount >= 0),
  PRIMARY KEY (redemption_id, class_id)
);
CREATE INDEX promo_redemption_lines_class_idx ON public.promo_redemption_lines (class_id);

-- ── 6. Access ───────────────────────────────────────────────────────────────
ALTER TABLE public.promo_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.promo_redemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.promo_redemption_lines ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.promo_codes, public.promo_redemptions, public.promo_redemption_lines
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.promo_codes TO authenticated, service_role;
GRANT SELECT ON public.promo_redemptions, public.promo_redemption_lines TO authenticated, service_role;

CREATE POLICY promo_codes_select ON public.promo_codes FOR SELECT TO authenticated
  USING (tenant_id = public.get_my_tenant_id()
         AND public.get_my_role() IN ('owner', 'admin', 'staff', 'superadmin'));
CREATE POLICY promo_codes_insert ON public.promo_codes FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_my_tenant_id() AND public.get_my_role() = 'owner');
CREATE POLICY promo_codes_update ON public.promo_codes FOR UPDATE TO authenticated
  USING (tenant_id = public.get_my_tenant_id() AND public.get_my_role() = 'owner')
  WITH CHECK (tenant_id = public.get_my_tenant_id() AND public.get_my_role() = 'owner');
CREATE POLICY promo_codes_delete ON public.promo_codes FOR DELETE TO authenticated
  USING (tenant_id = public.get_my_tenant_id() AND public.get_my_role() = 'owner');

CREATE POLICY promo_redemptions_select ON public.promo_redemptions FOR SELECT TO authenticated
  USING (tenant_id = public.get_my_tenant_id()
         AND public.get_my_role() IN ('owner', 'admin', 'staff', 'superadmin'));
CREATE POLICY promo_redemption_lines_select ON public.promo_redemption_lines FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.promo_redemptions r WHERE r.id = redemption_id));

-- ── 7. apply_promo_code ─────────────────────────────────────────────────────
-- Lock order everywhere: the order row, then the code row.
-- outcome: applied | not_found | not_payable | locked | disabled | invalid |
--          ended | used_up | not_applicable
CREATE FUNCTION public.apply_promo_code(p_enrollment_id uuid, p_tenant_id uuid, p_code text)
RETURNS TABLE (outcome text, code text, ticket_subtotal integer, discount_amount integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order      public.enrollments%ROWTYPE;
  v_code       public.promo_codes%ROWTYPE;
  v_enabled_at timestamptz;
  v_subtotal   bigint;
  v_eligible   bigint;
  v_lines      integer;
  v_discount   bigint;
  v_id         uuid;
BEGIN
  SELECT * INTO v_order FROM public.enrollments e
   WHERE e.id = p_enrollment_id AND e.tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::integer, NULL::integer; RETURN;
  END IF;
  IF v_order.price_locked_at IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.payments p WHERE p.enrollment_id = p_enrollment_id) THEN
    RETURN QUERY SELECT 'locked'::text, NULL::text, NULL::integer, NULL::integer; RETURN;
  END IF;
  IF v_order.status::text <> 'pending_payment' THEN
    RETURN QUERY SELECT 'not_payable'::text, NULL::text, NULL::integer, NULL::integer; RETURN;
  END IF;

  SELECT s.enabled_at INTO v_enabled_at FROM public.promo_settings s;
  IF v_enabled_at IS NULL OR v_order.enrolled_at < v_enabled_at THEN
    RETURN QUERY SELECT 'disabled'::text, NULL::text, NULL::integer, NULL::integer; RETURN;
  END IF;

  SELECT * INTO v_code FROM public.promo_codes c
   WHERE c.tenant_id = p_tenant_id AND c.code = upper(btrim(p_code)) FOR UPDATE;
  IF NOT FOUND OR NOT v_code.is_active
     OR (v_code.starts_at IS NOT NULL AND now() < v_code.starts_at) THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::text, NULL::integer, NULL::integer; RETURN;
  END IF;

  -- The order's lines, as the app prices them: cart lines carry their own
  -- price, a single-type order reads the ticket type.
  WITH lines AS (
    SELECT i.class_id, i.fee_amount::bigint * i.quantity AS amount
      FROM public.enrollment_items i WHERE i.enrollment_id = p_enrollment_id
    UNION ALL
    SELECT c.id, c.fee_amount::bigint * coalesce(v_order.quantity, 1)
      FROM public.classes c
     WHERE c.id = v_order.class_id
       AND NOT EXISTS (SELECT 1 FROM public.enrollment_items i WHERE i.enrollment_id = p_enrollment_id)
  )
  SELECT coalesce(sum(l.amount), 0),
         coalesce(sum(l.amount) FILTER (WHERE v_code.intake_id IS NULL OR c.intake_id = v_code.intake_id), 0),
         count(*) FILTER (WHERE v_code.intake_id IS NULL OR c.intake_id = v_code.intake_id)
    INTO v_subtotal, v_eligible, v_lines
    FROM lines l JOIN public.classes c ON c.id = l.class_id;

  IF v_lines = 0 THEN   -- a code for another event
    RETURN QUERY SELECT 'invalid'::text, NULL::text, NULL::integer, NULL::integer; RETURN;
  END IF;
  IF v_code.ends_at IS NOT NULL AND now() >= v_code.ends_at THEN
    RETURN QUERY SELECT 'ended'::text, NULL::text, NULL::integer, NULL::integer; RETURN;
  END IF;

  -- Counted after the code row is locked, so two buyers cannot both take the
  -- last use. Rejected (which includes expired) and archived orders do not count.
  IF v_code.max_uses IS NOT NULL AND (
       SELECT count(*) FROM public.promo_redemptions r
         JOIN public.enrollments e ON e.id = r.enrollment_id
        WHERE r.promo_code_id = v_code.id
          AND r.enrollment_id <> p_enrollment_id
          AND e.status::text <> 'rejected'
          AND e.internal_test_at IS NULL) >= v_code.max_uses THEN
    RETURN QUERY SELECT 'used_up'::text, NULL::text, NULL::integer, NULL::integer; RETURN;
  END IF;

  v_discount := CASE v_code.discount_type
    WHEN 'percent' THEN (v_eligible * v_code.discount_value) / 100   -- rounds down
    ELSE v_code.discount_value END;
  IF v_discount <= 0 OR v_discount >= v_eligible THEN
    RETURN QUERY SELECT 'not_applicable'::text, NULL::text, NULL::integer, NULL::integer; RETURN;
  END IF;

  DELETE FROM public.promo_redemptions r WHERE r.enrollment_id = p_enrollment_id;
  INSERT INTO public.promo_redemptions
    (tenant_id, enrollment_id, promo_code_id, code, discount_type, discount_value, ticket_subtotal, discount_amount)
  VALUES (p_tenant_id, p_enrollment_id, v_code.id, v_code.code, v_code.discount_type, v_code.discount_value,
          v_subtotal::integer, v_discount::integer)
  RETURNING id INTO v_id;

  -- Split in proportion to price; leftover units go to the largest remainders,
  -- then by class_id.
  INSERT INTO public.promo_redemption_lines (redemption_id, class_id, discount_amount)
  WITH lines AS (
    SELECT i.class_id, i.fee_amount::bigint * i.quantity AS amount
      FROM public.enrollment_items i WHERE i.enrollment_id = p_enrollment_id
    UNION ALL
    SELECT c.id, c.fee_amount::bigint * coalesce(v_order.quantity, 1)
      FROM public.classes c
     WHERE c.id = v_order.class_id
       AND NOT EXISTS (SELECT 1 FROM public.enrollment_items i WHERE i.enrollment_id = p_enrollment_id)
  ), eligible AS (
    SELECT l.class_id, sum(l.amount)::bigint AS amount
      FROM lines l JOIN public.classes c ON c.id = l.class_id
     WHERE v_code.intake_id IS NULL OR c.intake_id = v_code.intake_id
     GROUP BY l.class_id
  ), shares AS (
    SELECT e.class_id, (v_discount * e.amount) / v_eligible AS base,
           row_number() OVER (ORDER BY (v_discount * e.amount) % v_eligible DESC, e.class_id) AS rank
      FROM eligible e
  )
  SELECT v_id, s.class_id,
         (s.base + CASE WHEN s.rank <= v_discount - (SELECT sum(x.base) FROM shares x) THEN 1 ELSE 0 END)::integer
    FROM shares s;

  UPDATE public.promo_codes c SET first_applied_at = now()
   WHERE c.id = v_code.id AND c.first_applied_at IS NULL;

  RETURN QUERY SELECT 'applied'::text, v_code.code, v_subtotal::integer, v_discount::integer;
END;
$$;

-- ── 8. remove_promo_code ────────────────────────────────────────────────────
-- outcome: removed | not_found | not_payable | locked. Works with promo codes
-- off, and is 'removed' when there was nothing to remove.
CREATE FUNCTION public.remove_promo_code(p_enrollment_id uuid, p_tenant_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.enrollments%ROWTYPE;
BEGIN
  SELECT * INTO v_order FROM public.enrollments e
   WHERE e.id = p_enrollment_id AND e.tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF v_order.price_locked_at IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.payments p WHERE p.enrollment_id = p_enrollment_id) THEN
    RETURN 'locked';
  END IF;
  IF v_order.status::text <> 'pending_payment' THEN RETURN 'not_payable'; END IF;
  DELETE FROM public.promo_redemptions r WHERE r.enrollment_id = p_enrollment_id;
  RETURN 'removed';
END;
$$;

-- ── 9. lock_order_price ─────────────────────────────────────────────────────
-- Called by every payment route BEFORE a provider call or a payment row.
-- outcome: locked | already_locked | not_covered | missing_snapshot |
--          quote_unavailable | quote_changed | price_changed | not_payable | not_found
-- A null p_subtotal, p_discount or p_fee means the app could not read it.
CREATE FUNCTION public.lock_order_price(
  p_enrollment_id uuid, p_tenant_id uuid,
  p_subtotal integer, p_discount integer, p_fee integer, p_expected_total integer DEFAULT NULL)
RETURNS TABLE (outcome text, ticket_subtotal integer, discount integer, platform_fee integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order      public.enrollments%ROWTYPE;
  v_held       public.promo_redemptions%ROWTYPE;
  v_has_code   boolean;
  v_enabled_at timestamptz;
  v_discount   integer;
BEGIN
  SELECT * INTO v_order FROM public.enrollments e
   WHERE e.id = p_enrollment_id AND e.tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::integer, NULL::integer, NULL::integer; RETURN;
  END IF;
  IF v_order.status::text NOT IN ('pending_payment', 'partial_payment') THEN
    RETURN QUERY SELECT 'not_payable'::text, NULL::integer, NULL::integer, NULL::integer; RETURN;
  END IF;

  IF v_order.price_locked_at IS NOT NULL THEN
    RETURN QUERY SELECT 'already_locked'::text, v_order.locked_ticket_subtotal,
                        v_order.locked_discount, v_order.locked_platform_fee;
    RETURN;
  END IF;

  SELECT * INTO v_held FROM public.promo_redemptions r WHERE r.enrollment_id = p_enrollment_id;
  v_has_code := FOUND;
  SELECT s.enabled_at INTO v_enabled_at FROM public.promo_settings s;
  IF NOT v_has_code AND (v_enabled_at IS NULL OR v_order.enrolled_at < v_enabled_at) THEN
    RETURN QUERY SELECT 'not_covered'::text, NULL::integer, NULL::integer, NULL::integer; RETURN;
  END IF;

  -- Impossible while every route locks first: a new route forgot to.
  IF EXISTS (SELECT 1 FROM public.payments p WHERE p.enrollment_id = p_enrollment_id) THEN
    RETURN QUERY SELECT 'missing_snapshot'::text, NULL::integer, NULL::integer, NULL::integer; RETURN;
  END IF;
  IF p_subtotal IS NULL OR p_discount IS NULL OR p_fee IS NULL THEN
    RETURN QUERY SELECT 'quote_unavailable'::text, NULL::integer, NULL::integer, NULL::integer; RETURN;
  END IF;

  v_discount := CASE WHEN v_has_code THEN v_held.discount_amount ELSE 0 END;
  IF p_discount <> v_discount THEN
    RETURN QUERY SELECT 'quote_changed'::text, p_subtotal, v_discount, p_fee; RETURN;
  END IF;
  IF v_has_code AND p_subtotal <> v_held.ticket_subtotal THEN
    RETURN QUERY SELECT 'price_changed'::text, p_subtotal, v_discount, p_fee; RETURN;
  END IF;
  IF p_expected_total IS NOT NULL AND p_expected_total <> p_subtotal - v_discount + p_fee THEN
    RETURN QUERY SELECT 'quote_changed'::text, p_subtotal, v_discount, p_fee; RETURN;
  END IF;

  UPDATE public.enrollments e
     SET price_locked_at = now(), locked_ticket_subtotal = p_subtotal,
         locked_discount = v_discount, locked_platform_fee = p_fee
   WHERE e.id = p_enrollment_id;
  RETURN QUERY SELECT 'locked'::text, p_subtotal, v_discount, p_fee;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_promo_code(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.remove_promo_code(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.lock_order_price(uuid, uuid, integer, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_promo_code(uuid, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.remove_promo_code(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.lock_order_price(uuid, uuid, integer, integer, integer, integer) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
