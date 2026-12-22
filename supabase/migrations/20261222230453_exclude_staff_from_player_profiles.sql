-- Staff accounts are not player registrations.
create or replace function public.handle_new_player()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if coalesce(new.raw_user_meta_data->>'account_type','')='igee_staff' then return new; end if;
 insert into public.profiles(id,full_name,phone,nickname,avatar_path)
 values(new.id,coalesce(nullif(new.raw_user_meta_data->>'full_name',''),nullif(new.raw_user_meta_data->>'name',''),'Player'),nullif(new.raw_user_meta_data->>'phone',''),coalesce(nullif(new.raw_user_meta_data->>'nickname',''),'Player'),null);
 return new;
end; $$;
