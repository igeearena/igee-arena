do $migration$
begin
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='arena_matches' and policyname='Admins can view all arena matches') then
    create policy "Admins can view all arena matches" on public.arena_matches for select to authenticated
      using (public.has_admin_role(array['super_admin','admin']::text[]));
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='match_result_submissions' and policyname='Super admins can review all match result submissions') then
    create policy "Super admins can review all match result submissions" on public.match_result_submissions for select to authenticated
      using (public.has_admin_role(array['super_admin']::text[]));
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='match_evidence' and policyname='Super admins can review all match evidence') then
    create policy "Super admins can review all match evidence" on public.match_evidence for select to authenticated
      using (public.has_admin_role(array['super_admin']::text[]));
  end if;
end;
$migration$;