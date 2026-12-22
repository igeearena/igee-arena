-- IGEE ARENA: staff permissions and staff-safe moderation RPCs
alter table public.admin_users
 add column if not exists permissions jsonb not null default '[]'::jsonb,
 add column if not exists display_name text,
 add column if not exists access_status text not null default 'active',
 add column if not exists updated_at timestamptz not null default now();
alter table public.admin_users drop constraint if exists admin_users_access_status_check;
alter table public.admin_users add constraint admin_users_access_status_check check(access_status in ('active','suspended','revoked'));
update public.admin_users set access_status=case when is_active then 'active' else 'suspended' end where access_status is null or (is_active and access_status<>'active');

create or replace function public.has_staff_permission(p_permission text) returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select au.is_active and au.access_status='active' and (au.role in ('super_admin','admin') or (au.role='staff' and au.permissions ? p_permission)) from public.admin_users au where au.user_id=(select auth.uid())),false);
$$;
revoke all on function public.has_staff_permission(text) from public,anon;
grant execute on function public.has_staff_permission(text) to authenticated;

create or replace function public.get_admin_staff_counts() returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if (select auth.uid()) is null or not public.has_admin_role(array['super_admin','admin']::text[]) then raise exception 'Administrator access required'; end if;
 return jsonb_build_object('total_staff',(select count(*) from public.admin_users where role='staff'),'active_staff',(select count(*) from public.admin_users where role='staff' and is_active and access_status='active'),'suspended_staff',(select count(*) from public.admin_users where role='staff' and access_status='suspended'),'revoked_staff',(select count(*) from public.admin_users where role='staff' and access_status='revoked'),'total_members',(select count(*) from public.profiles),'active_members',(select count(*) from public.profiles p left join public.player_account_status s on s.user_id=p.id where coalesce(s.status,'active')='active'),'frozen_members',(select count(*) from public.profiles p join public.player_account_status s on s.user_id=p.id where s.status='frozen'),'pending_appeals',(select count(*) from public.player_appeals where status='pending'));
end; $$;
revoke all on function public.get_admin_staff_counts() from public,anon;
grant execute on function public.get_admin_staff_counts() to authenticated;

create or replace function public.get_staff_dashboard_metrics() returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if (select auth.uid()) is null or not public.has_staff_permission('dashboard.view') then raise exception 'Staff dashboard access required'; end if;
 return jsonb_build_object('total_members',(select count(*) from public.profiles),'active_members',(select count(*) from public.profiles p left join public.player_account_status s on s.user_id=p.id where coalesce(s.status,'active')='active'),'frozen_members',(select count(*) from public.profiles p join public.player_account_status s on s.user_id=p.id where s.status='frozen'),'pending_appeals',(select count(*) from public.player_appeals where status='pending'),'my_role',(select role from public.admin_users where user_id=(select auth.uid()) and is_active and access_status='active'));
end; $$;
revoke all on function public.get_staff_dashboard_metrics() from public,anon;
grant execute on function public.get_staff_dashboard_metrics() to authenticated;

create or replace function public.get_admin_players(p_search text default null,p_limit integer default 50,p_offset integer default 0) returns table(user_id uuid,player_id text,full_name text,nickname text,created_at timestamptz,account_status text,status_reason text,frozen_at timestamptz) language plpgsql stable security definer set search_path='' as $$
begin
 if (select auth.uid()) is null or not public.has_staff_permission('players.view') then raise exception 'Player management access required'; end if;
 return query select p.id,p.player_id,p.full_name,p.nickname,p.created_at,coalesce(s.status,'active')::text,s.reason,s.frozen_at from public.profiles p left join public.player_account_status s on s.user_id=p.id where p_search is null or btrim(p_search)='' or p.player_id ilike '%'||btrim(p_search)||'%' or p.full_name ilike '%'||btrim(p_search)||'%' or p.nickname ilike '%'||btrim(p_search)||'%' order by p.created_at desc nulls last,p.player_id limit least(greatest(coalesce(p_limit,50),1),100) offset greatest(coalesce(p_offset,0),0);
end; $$;
revoke all on function public.get_admin_players(text,integer,integer) from public,anon;
grant execute on function public.get_admin_players(text,integer,integer) to authenticated;

create or replace function public.freeze_player(p_user_id uuid,p_reason text) returns uuid language plpgsql security definer set search_path='' as $$
begin
 if (select auth.uid()) is null or not public.has_staff_permission('players.freeze') then raise exception 'Player freeze permission required'; end if;
 if p_user_id is null or p_user_id=(select auth.uid()) then raise exception 'Invalid player account'; end if;
 if p_reason is null or length(trim(p_reason))<3 then raise exception 'A valid freeze reason is required'; end if;
 if exists(select 1 from public.admin_users where user_id=p_user_id and is_active=true and access_status='active') then raise exception 'Active administrator or staff accounts cannot be frozen here'; end if;
 insert into public.player_account_status(user_id,status,reason,frozen_by,frozen_at,updated_at) values(p_user_id,'frozen',trim(p_reason),(select auth.uid()),now(),now()) on conflict(user_id) do update set status='frozen',reason=excluded.reason,frozen_by=excluded.frozen_by,frozen_at=now(),updated_at=now();
 perform public.log_admin_activity('PLAYER_FROZEN','player',p_user_id::text,jsonb_build_object('reason',trim(p_reason))); return p_user_id;
end; $$;
revoke all on function public.freeze_player(uuid,text) from public,anon;
grant execute on function public.freeze_player(uuid,text) to authenticated;

create or replace function public.restore_player(p_user_id uuid,p_reason text) returns boolean language plpgsql security definer set search_path='' as $$
declare v_deleted integer; begin
 if (select auth.uid()) is null or not public.has_staff_permission('players.restore') then raise exception 'Player restoration permission required'; end if;
 if p_user_id is null or p_user_id=(select auth.uid()) then raise exception 'Invalid player account'; end if;
 if p_reason is null or length(trim(p_reason))<3 then raise exception 'A restoration reason is required'; end if;
 delete from public.player_account_status where user_id=p_user_id; get diagnostics v_deleted=row_count;
 if v_deleted=0 then raise exception 'Player account is not frozen'; end if;
 perform public.log_admin_activity('PLAYER_RESTORED','player',p_user_id::text,jsonb_build_object('reason',trim(p_reason))); return true;
end; $$;
revoke all on function public.restore_player(uuid,text) from public,anon;
grant execute on function public.restore_player(uuid,text) to authenticated;

create or replace function public.get_pending_player_appeals(p_limit integer default 50,p_offset integer default 0) returns table(appeal_id uuid,user_id uuid,player_id text,full_name text,nickname text,appeal_message text,created_at timestamptz) language plpgsql stable security definer set search_path='' as $$
begin
 if (select auth.uid()) is null or not public.has_staff_permission('appeals.view') then raise exception 'Appeal review access required'; end if;
 return query select a.id,a.user_id,p.player_id,p.full_name,p.nickname,a.appeal_message,a.created_at from public.player_appeals a join public.profiles p on p.id=a.user_id where a.status='pending' order by a.created_at asc limit least(greatest(coalesce(p_limit,50),1),100) offset greatest(coalesce(p_offset,0),0);
end; $$;
revoke all on function public.get_pending_player_appeals(integer,integer) from public,anon;
grant execute on function public.get_pending_player_appeals(integer,integer) to authenticated;

create or replace function public.review_player_appeal(p_appeal_id uuid,p_decision text,p_admin_response text) returns boolean language plpgsql security definer set search_path='' as $$
declare v_user_id uuid; v_status text; begin
 if (select auth.uid()) is null or not public.has_staff_permission('appeals.review') then raise exception 'Appeal review permission required'; end if;
 if p_decision is null or p_decision not in ('approved','rejected') then raise exception 'Decision must be approved or rejected'; end if;
 if p_admin_response is null or length(trim(p_admin_response))<3 or length(trim(p_admin_response))>1000 then raise exception 'A response between 3 and 1000 characters is required'; end if;
 select a.user_id,a.status into v_user_id,v_status from public.player_appeals a where a.id=p_appeal_id for update;
 if not found then raise exception 'Appeal not found'; end if;
 if v_status<>'pending' then raise exception 'This appeal has already been reviewed'; end if;
 if p_decision='approved' then
  if not exists(select 1 from public.player_account_status s where s.user_id=v_user_id and s.status='frozen') then raise exception 'Player is not currently frozen'; end if;
  delete from public.player_account_status where user_id=v_user_id;
 end if;
 update public.player_appeals set status=p_decision,reviewed_by=(select auth.uid()),admin_response=trim(p_admin_response),reviewed_at=now() where id=p_appeal_id;
 perform public.log_admin_activity('PLAYER_APPEAL_'||upper(p_decision),'player_appeal',p_appeal_id::text,jsonb_build_object('player_user_id',v_user_id,'admin_response',trim(p_admin_response)));
 if p_decision='approved' then perform public.log_admin_activity('PLAYER_RESTORED','player',v_user_id::text,jsonb_build_object('reason','Player appeal approved','appeal_id',p_appeal_id)); end if;
 return true;
end; $$;
revoke all on function public.review_player_appeal(uuid,text,text) from public,anon;
grant execute on function public.review_player_appeal(uuid,text,text) to authenticated;
