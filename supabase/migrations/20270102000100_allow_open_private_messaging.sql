-- Allow authenticated IGEE ARENA players to start private conversations with any other player.
-- Friendship remains a separate social feature and is no longer a messaging prerequisite.

create or replace function public.get_or_create_private_conversation(p_friend_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Sign in required';
  end if;

  if exists (
    select 1 from public.player_account_status s
    where s.user_id = auth.uid() and s.status = 'frozen'
  ) then
    raise exception 'Your account is frozen. You can read existing private messages, but cannot start new conversations.';
  end if;

  if p_friend_id is null or p_friend_id = auth.uid() then
    raise exception 'Choose another player';
  end if;

  if not exists (select 1 from public.profiles where id = p_friend_id) then
    raise exception 'Player not found';
  end if;

  insert into public.arena_private_conversations(player_low_id, player_high_id)
  values (least(auth.uid(), p_friend_id), greatest(auth.uid(), p_friend_id))
  on conflict (player_low_id, player_high_id)
  do update set updated_at = public.arena_private_conversations.updated_at
  returning id into v_id;

  return v_id;
end;
$$;

revoke all on function public.get_or_create_private_conversation(uuid) from public, anon;
grant execute on function public.get_or_create_private_conversation(uuid) to authenticated;

create or replace function public.search_arena_players(p_search text)
returns table(player_uuid uuid, nickname text, player_code text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  q text := trim(coalesce(p_search, ''));
begin
  if auth.uid() is null then
    raise exception 'Sign in required';
  end if;
  if length(q) < 3 then
    raise exception 'Enter at least 3 characters';
  end if;

  return query
  select p.id, p.nickname, p.player_id
  from public.profiles p
  where p.id <> auth.uid()
    and (
      (q ~ '^[0-9]+$' and p.player_id = q)
      or (q !~ '^[0-9]+$' and p.nickname ilike '%' || left(q, 40) || '%')
    )
  order by p.nickname
  limit 20;
end;
$$;

revoke all on function public.search_arena_players(text) from public, anon;
grant execute on function public.search_arena_players(text) to authenticated;
