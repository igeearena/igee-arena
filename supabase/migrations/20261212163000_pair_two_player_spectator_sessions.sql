-- Pair the two participant capture sessions into one canonical result row.
create or replace function public.pair_spectator_match_sessions()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_match public.arena_matches%rowtype;
  v_one uuid;
  v_two uuid;
begin
  if new.match_id is null then
    return new;
  end if;

  select * into v_match
  from public.arena_matches
  where id = new.match_id;

  if not found then
    return new;
  end if;

  select s.id into v_one
  from public.spectator_sessions s
  where s.match_id = new.match_id
    and s.player_id = v_match.player_one_id
    and s.session_status in ('created','active')
  order by s.created_at desc
  limit 1;

  select s.id into v_two
  from public.spectator_sessions s
  where s.match_id = new.match_id
    and s.player_id = v_match.player_two_id
    and s.session_status in ('created','active')
  order by s.created_at desc
  limit 1;

  if v_one is not null and v_two is not null and v_one <> v_two then
    insert into public.spectator_match_results (
      match_id, player_one_session_id, player_two_session_id,
      verification_status, settlement_status
    ) values (
      new.match_id, v_one, v_two, 'collecting', 'not_eligible'
    )
    on conflict (match_id) do nothing;
  end if;

  return new;
end;
$$;

revoke all on function public.pair_spectator_match_sessions() from public, anon, authenticated;
drop trigger if exists trg_pair_spectator_match_sessions on public.spectator_sessions;
create trigger trg_pair_spectator_match_sessions
after insert or update of session_status on public.spectator_sessions
for each row
execute function public.pair_spectator_match_sessions();

comment on function public.pair_spectator_match_sessions() is
'Creates exactly one canonical match result after both 1v1 participant capture sessions exist.';
