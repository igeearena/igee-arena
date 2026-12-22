-- Permit the dedicated staff role used by the staff-management service.
alter table public.admin_users drop constraint if exists admin_users_role_check;
alter table public.admin_users add constraint admin_users_role_check
 check (role = any (array['super_admin','admin','moderator','finance','support','staff']::text[]));
