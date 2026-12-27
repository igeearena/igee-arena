drop function if exists public.get_admin_player_details(uuid);
create function public.get_admin_player_details(p_user_id uuid)
returns table (
  user_id uuid,
  player_id text,
  real_name text,
  gaming_name text,
  phone text,
  email text,
  country text,
  country_code text,
  current_game text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null
     or not public.has_admin_role(array['super_admin']::text[]) then
    raise exception 'Super administrator access required';
  end if;

  return query
  select p.id,
         p.player_id,
         p.full_name,
         p.nickname,
         p.phone,
         u.email::text,
         coalesce(nullif(btrim(p.country_name), ''), 'Not provided')::text,
         coalesce(nullif(btrim(p.country_code), ''), '')::text,
         coalesce(nullif(btrim(pp.current_game), ''), 'Not set')::text
  from public.profiles p
  join auth.users u on u.id = p.id
  left join public.player_presence pp on pp.user_id = p.id
  where p.id = p_user_id;
end;
$$;
revoke all on function public.get_admin_player_details(uuid) from public;
grant execute on function public.get_admin_player_details(uuid) to authenticated;