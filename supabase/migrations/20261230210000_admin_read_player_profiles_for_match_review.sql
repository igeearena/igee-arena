create policy "Admins can view player profiles for support and match review"
on public.profiles
for select
to authenticated
using (public.has_admin_role(array['super_admin','admin']::text[]));
