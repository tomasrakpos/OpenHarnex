-- 0021 — Lock down admin_credit_preview EXECUTE grants (finding A-1).
--
-- 0020 revoked from PUBLIC, but Supabase's default privileges had already
-- granted EXECUTE on the new function to `anon` and `authenticated` explicitly,
-- so REVOKE FROM PUBLIC left those grants in place: any signed-in user (and
-- anon) could call this SECURITY DEFINER admin preview and read the user count
-- and balance totals. Revoke the role grants explicitly; service_role only.
--
-- Idempotent. Read-only function; no data is touched.
-- LIVE APPLICATION REQUIRES OWNER APPROVAL (audit rule 2).

REVOKE ALL ON FUNCTION public.admin_credit_preview(text, numeric) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_credit_preview(text, numeric) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_credit_preview(text, numeric) TO service_role;