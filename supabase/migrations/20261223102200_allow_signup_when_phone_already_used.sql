-- Prevent a duplicate optional phone number from blocking a new player signup.
-- A duplicate phone is left blank on the new profile and can be updated after signup.
create or replace function public.handle_new_player()
returns trigger
language plpgsql
security definer
set search_path=''
as $function$
declare
  v_phone text;
begin
  if coalesce(new.raw_user_meta_data->>'account_type','') = 'igee_staff' then
    return new;
  end if;
  v_phone := nullif(btrim(new.raw_user_meta_data->>'phone'),'');
  if v_phone is not null then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(v_phone));
    if exists(select 1 from public.profiles p where p.phone = v_phone) then
      v_phone := null;
    end if;
  end if;
  insert into public.profiles(id,full_name,phone,nickname,avatar_path)
  values (
    new.id,
    coalesce(nullif(new.raw_user_meta_data->>'full_name',''),
             nullif(new.raw_user_meta_data->>'name',''),'Player'),
    v_phone,
    coalesce(nullif(new.raw_user_meta_data->>'nickname',''),'Player'),
    null
  );
  return new;
end;
$function$;
