create or replace function public.admin_command_centre_snapshot()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v jsonb;
begin
  if auth.uid() is null or not public.has_admin_role(array['super_admin','admin']::text[]) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'registered_players',(select count(*) from public.profiles),
    'active_players',(select count(*) from public.profiles p left join public.player_account_status s on s.user_id=p.id where coalesce(s.status,'active') not in ('frozen','suspended','banned')),
    'active_matches',(select count(*) from public.arena_matches where match_status in ('scheduled','in_progress','awaiting_result','under_review')),
    'pending_results',(select count(*) from public.arena_matches where result_status in ('awaiting_claim','awaiting_opponent','evidence_review','disputed')),
    'open_risk_alerts',(select count(*) from public.fraud_alerts where status in ('open','investigating')),
    'critical_risk_alerts',(select count(*) from public.fraud_alerts where status in ('open','investigating') and severity in ('critical','high')),
    'pending_appeals',(select count(*) from public.player_appeals where status in ('pending','submitted','under_review')),
    'active_tournaments',(select count(*) from public.arena_tournaments where status in ('active','published','registration_open','in_progress')),
    'live_spectator_sessions',(select count(*) from public.spectator_sessions where session_status in ('active','recording','capturing','started')),
    'published_announcements',(select count(*) from public.arena_announcements where status in ('published','active')),
    'recent_activity',(select coalesce(jsonb_agg(jsonb_build_object('action',l.action,'target_type',l.target_type,'created_at',l.created_at) order by l.created_at desc),'[]'::jsonb) from (select action,target_type,created_at from public.admin_activity_logs order by created_at desc limit 8) l),
    'generated_at',now()
  ) into v;
  return v;
end;
$$;
revoke all on function public.admin_command_centre_snapshot() from public, anon;
grant execute on function public.admin_command_centre_snapshot() to authenticated;
