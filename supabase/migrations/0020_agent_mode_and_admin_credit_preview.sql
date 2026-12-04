-- 0020 — Router agent_mode + admin_credit_preview.
--
-- IMPORTANT: this migration was ALREADY APPLIED TO LIVE on 2026-12-04 12:56 UTC
-- (supabase_migrations.schema_migrations version 20261204125621) by the previous
-- session, before the file was committed. This file reproduces the recorded live
-- statements VERBATIM so the repository and the live database stay in sync and
-- fresh environments (CI, local SQL suite) get the same schema. Do NOT re-apply
-- it to live. Every statement is idempotent.

ALTER TABLE public.routers
  ADD COLUMN IF NOT EXISTS agent_mode boolean NOT NULL DEFAULT true;

ALTER TABLE public.platform_routers
  ADD COLUMN IF NOT EXISTS agent_mode boolean NOT NULL DEFAULT true;

CREATE OR REPLACE FUNCTION public.admin_credit_preview(
  p_mode text,
  p_amount numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_count integer := 0;
  v_total_delta numeric := 0;
BEGIN
  IF p_mode NOT IN ('add', 'deduct', 'set') THEN
    RAISE EXCEPTION 'Invalid mode: %', p_mode;
  END IF;

  SELECT count(*)::integer INTO v_user_count FROM auth.users;

  IF p_mode = 'add' THEN
    v_total_delta := COALESCE(p_amount, 0) * v_user_count;
  ELSIF p_mode = 'deduct' THEN
    v_total_delta := -COALESCE(p_amount, 0) * v_user_count;
  ELSE
    SELECT COALESCE(SUM(COALESCE(p_amount, 0) - COALESCE(uc.balance, 0)), 0)
    INTO v_total_delta
    FROM auth.users u
    LEFT JOIN public.user_credits uc ON uc.user_id = u.id;
  END IF;

  RETURN jsonb_build_object(
    'user_count', v_user_count,
    'total_delta', ROUND(v_total_delta, 4),
    'mode', p_mode,
    'amount', p_amount
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_credit_preview(text, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_credit_preview(text, numeric) TO service_role;