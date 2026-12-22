-- Staff activity viewing is permission-scoped. Direct client writes to audit logs are disabled.
create or replace function public.get_admin_activity_logs(p_limit integer default 50,p_offset integer default 0)
returns table(id uuid,admin_user_id uuid,action text,target_type text,target_id text,details jsonb,created_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
begin
 if (select auth.uid()) is null or not public.has_staff_permission('activity.view') then
  raise exception 'Activity history permission required';
 end if;
 return query
 select l.id,l.admin_user_id,l.action,l.target_type,l.target_id,l.details,l.created_at
 from public.admin_activity_logs l order by l.created_at desc,l.id desc
 limit least(greatest(coalesce(p_limit,50),1),100) offset greatest(coalesce(p_offset,0),0);
end; $$;
revoke all on function public.get_admin_activity_logs(integer,integer) from public,anon;
grant execute on function public.get_admin_activity_logs(integer,integer) to authenticated;
revoke all on function public.log_admin_activity(text,text,text,jsonb) from public,anon,authenticated;
