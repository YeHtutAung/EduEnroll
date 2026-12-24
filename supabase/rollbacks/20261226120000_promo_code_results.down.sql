-- Undo 20261226120000_promo_code_results. Take the Promo codes page's code out
-- first: it returns 500 without this function. No data is lost.
BEGIN;
DROP FUNCTION IF EXISTS public.promo_code_results(uuid);
NOTIFY pgrst, 'reload schema';
COMMIT;
