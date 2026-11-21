-- Sierra Leone Connect — smaller attack surface (v1.8)
-- admin_users() was replaced by admin_members() in v1.4 and nothing calls it any more.
drop function if exists public.admin_users(text);
