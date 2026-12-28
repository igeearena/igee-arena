-- Start a funded DLS match only after both distinct players confirm READY.
create or replace function public.set_arena_match_ready(p_match_id uuid, p_ready boolean)
returns table(player_one_ready boolean, player_two_ready boolean, all_players_ready boolean, dls_room_code text)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user uuid := auth.uid();
  v_match public.arena_matches%rowtype;
  v_code text;
begin
  if v_user is null then raise exception 'Sign in first.'; end if;
  select * into v_match from public.arena_matches m where m.id = p_match_id for update;
  if not found then raise exception 'Match not found.'; end if;
  if v_user not in (v_match.player_one_id, v_match.player_two_id) then raise exception 'You are not a participant in this match.'; end if;
  if not (lower(v_match.game_name) like '%dream league soccer%' or lower(v_match.game_name) = 'dls') then raise exception 'Readiness controls are currently enabled for DLS only.'; end if;
  if v_match.match_status <> 'scheduled' then raise exception 'This match is no longer waiting for players.'; end if;
  if v_match.player_one_id is null or v_match.player_two_id is null or v_match.player_one_id = v_match.player_two_id then raise exception 'Both different players must join before the match can start.'; end if;
  if v_match.funding_status <> 'reserved' then raise exception 'Both players must have secured their stakes before the match can start.'; end if;

  v_code := public.assign_dls_room_code(p_match_id);

  update public.arena_matches m
  set player_one_ready = case when v_user = v_match.player_one_id then p_ready else m.player_one_ready end,
      player_two_ready = case when v_user = v_match.player_two_id then p_ready else m.player_two_ready end,
      player_one_ready_at = case when v_user = v_match.player_one_id then case when p_ready then now() else null end else m.player_one_ready_at end,
      player_two_ready_at = case when v_user = v_match.player_two_id then case when p_ready then now() else null end else m.player_two_ready_at end,
      match_status = case
        when (case when v_user = v_match.player_one_id then p_ready else m.player_one_ready end)
         and (case when v_user = v_match.player_two_id then p_ready else m.player_two_ready end)
        then 'in_progress' else m.match_status end,
      started_at = case
        when (case when v_user = v_match.player_one_id then p_ready else m.player_one_ready end)
         and (case when v_user = v_match.player_two_id then p_ready else m.player_two_ready end)
        then coalesce(m.started_at, now()) else m.started_at end
  where m.id = p_match_id
  returning m.player_one_ready, m.player_two_ready, (m.player_one_ready and m.player_two_ready), m.dls_room_code
  into player_one_ready, player_two_ready, all_players_ready, dls_room_code;
  return next;
end;
$function$;

revoke all on function public.set_arena_match_ready(uuid, boolean) from public, anon;
grant execute on function public.set_arena_match_ready(uuid, boolean) to authenticated;
