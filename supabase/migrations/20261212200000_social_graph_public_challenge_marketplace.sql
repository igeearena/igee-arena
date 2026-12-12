-- IGEE ARENA social graph and public challenge marketplace foundation.
-- Applied to the live project on 2026-12-12; keep this migration aligned with that schema.

create table if not exists public.player_friend_requests (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references public.profiles(id) on delete cascade,
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','accepted','declined','cancelled')),
  created_at timestamptz not null default now(),
  responded_at timestamptz,
  constraint player_friend_requests_not_self check (sender_id <> recipient_id)
);
create unique index if not exists player_friend_requests_one_pending_pair
  on public.player_friend_requests (least(sender_id,recipient_id), greatest(sender_id,recipient_id))
  where status = 'pending';

create table if not exists public.player_friendships (
  id uuid primary key default gen_random_uuid(),
  player_low_id uuid not null references public.profiles(id) on delete cascade,
  player_high_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint player_friendships_ordered check (player_low_id < player_high_id),
  constraint player_friendships_unique_pair unique(player_low_id,player_high_id)
);

create table if not exists public.player_presence (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  presence_status text not null default 'offline' check (presence_status in ('online','away','offline','in_game')),
  current_game text,
  last_seen_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.arena_public_challenges (
  id uuid primary key default gen_random_uuid(),
  match_code text not null unique,
  game_name text not null,
  stake_amount numeric(14,2) not null check (stake_amount >= 1000),
  currency text not null default 'NGN' check (currency = 'NGN'),
  visibility text not null default 'public' check (visibility in ('public','friends')),
  created_by uuid references public.profiles(id) on delete set null,
  player_one_id uuid references public.profiles(id) on delete set null,
  player_two_id uuid references public.profiles(id) on delete set null,
  status text not null default 'open' check (status in ('open','filled','cancelled','expired','held')),
  match_id uuid unique references public.arena_matches(id) on delete set null,
  rules text,
  expires_at timestamptz not null default (now() + interval '24 hours'),
  created_at timestamptz not null default now(),
  filled_at timestamptz,
  constraint arena_public_challenges_distinct_players check (
    player_one_id is null or player_two_id is null or player_one_id <> player_two_id
  )
);
create index if not exists arena_public_challenges_open_idx
  on public.arena_public_challenges(status,game_name,created_at desc)
  where status = 'open';
create index if not exists arena_public_challenges_code_idx on public.arena_public_challenges(match_code);

create table if not exists public.arena_challenge_reservations (
  id uuid primary key default gen_random_uuid(),
  challenge_id uuid not null references public.arena_public_challenges(id) on delete cascade,
  player_id uuid not null references public.profiles(id) on delete cascade,
  wallet_id uuid not null references public.wallet_accounts(id),
  amount numeric(14,2) not null check (amount >= 1000),
  status text not null default 'reserved' check (status in ('reserved','released','settled')),
  created_at timestamptz not null default now(),
  unique(challenge_id,player_id)
);

alter table public.player_friend_requests enable row level security;
alter table public.player_friendships enable row level security;
alter table public.player_presence enable row level security;
alter table public.arena_public_challenges enable row level security;
alter table public.arena_challenge_reservations enable row level security;

drop policy if exists "friend requests visible to participants" on public.player_friend_requests;
create policy "friend requests visible to participants" on public.player_friend_requests
 for select to authenticated using (auth.uid() = sender_id or auth.uid() = recipient_id);
drop policy if exists "players can send friend requests" on public.player_friend_requests;
create policy "players can send friend requests" on public.player_friend_requests
 for insert to authenticated with check (auth.uid() = sender_id and sender_id <> recipient_id and status = 'pending');
drop policy if exists "friendships visible to members" on public.player_friendships;
create policy "friendships visible to members" on public.player_friendships
 for select to authenticated using (auth.uid() = player_low_id or auth.uid() = player_high_id);
drop policy if exists "presence visible to signed in players" on public.player_presence;
create policy "presence visible to signed in players" on public.player_presence
 for select to authenticated using (true);
drop policy if exists "players manage own presence" on public.player_presence;
create policy "players manage own presence" on public.player_presence
 for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "open challenges visible to players" on public.arena_public_challenges;
create policy "open challenges visible to players" on public.arena_public_challenges
 for select to authenticated using (
   status = 'open' or created_by = auth.uid() or player_one_id = auth.uid() or player_two_id = auth.uid()
 );
drop policy if exists "challenge reservations visible to owner" on public.arena_challenge_reservations;
create policy "challenge reservations visible to owner" on public.arena_challenge_reservations
 for select to authenticated using (player_id = auth.uid());

revoke all on public.player_friend_requests, public.player_friendships, public.player_presence,
  public.arena_public_challenges, public.arena_challenge_reservations from anon;
grant select, insert on public.player_friend_requests to authenticated;
grant select on public.player_friendships to authenticated;
grant select, insert, update on public.player_presence to authenticated;
grant select on public.arena_public_challenges, public.arena_challenge_reservations to authenticated;

create or replace function public.send_friend_request(p_recipient_id uuid)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'Sign in required'; end if;
  if p_recipient_id is null or p_recipient_id = auth.uid() then raise exception 'Choose another player'; end if;
  if not exists(select 1 from public.profiles where id=p_recipient_id) then raise exception 'Player not found'; end if;
  if exists(select 1 from public.player_friendships f where
    f.player_low_id=least(auth.uid(),p_recipient_id) and f.player_high_id=greatest(auth.uid(),p_recipient_id)) then
    raise exception 'You are already friends';
  end if;
  insert into public.player_friend_requests(sender_id,recipient_id) values(auth.uid(),p_recipient_id) returning id into v_id;
  return v_id;
exception when unique_violation then raise exception 'A pending friend request already exists';
end $$;

create or replace function public.respond_friend_request(p_request_id uuid,p_accept boolean)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare v public.player_friend_requests%rowtype;
begin
  if auth.uid() is null then raise exception 'Sign in required'; end if;
  select * into v from public.player_friend_requests where id=p_request_id for update;
  if not found or v.recipient_id<>auth.uid() then raise exception 'Friend request not found'; end if;
  if v.status<>'pending' then raise exception 'This request has already been answered'; end if;
  update public.player_friend_requests set status=case when p_accept then 'accepted' else 'declined' end,
    responded_at=now() where id=p_request_id;
  if p_accept then
    insert into public.player_friendships(player_low_id,player_high_id)
    values(least(v.sender_id,v.recipient_id),greatest(v.sender_id,v.recipient_id)) on conflict do nothing;
  end if;
  return true;
end $$;

create or replace function public.set_my_presence(p_status text,p_current_game text default null)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if auth.uid() is null then raise exception 'Sign in required'; end if;
  if p_status not in ('online','away','offline','in_game') then raise exception 'Invalid presence status'; end if;
  insert into public.player_presence(user_id,presence_status,current_game,last_seen_at,updated_at)
  values(auth.uid(),p_status,nullif(left(coalesce(p_current_game,''),80),''),now(),now())
  on conflict(user_id) do update set presence_status=excluded.presence_status,
    current_game=excluded.current_game,last_seen_at=now(),updated_at=now();
end $$;

create or replace function public.create_public_challenge(
  p_game_name text,p_stake_amount numeric,p_visibility text default 'public',p_rules text default null
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_wallet public.wallet_accounts%rowtype; v_challenge public.arena_public_challenges%rowtype;
  v_code text; v_try integer:=0;
begin
  if auth.uid() is null then raise exception 'Sign in required'; end if;
  if p_game_name not in ('Dream League Soccer','Call of Duty Mobile','Free Fire','PUBG Mobile','Blood Strike','eFootball') then
    raise exception 'This game is not available for challenges yet';
  end if;
  if p_stake_amount < 1000 or p_stake_amount<>trunc(p_stake_amount) then raise exception 'Minimum stake is ₦1,000'; end if;
  if p_visibility not in ('public','friends') then raise exception 'Invalid challenge visibility'; end if;
  select * into v_wallet from public.wallet_accounts where user_id=auth.uid() and currency='NGN' for update;
  if not found or v_wallet.available_balance < p_stake_amount then raise exception 'Insufficient available wallet balance'; end if;
  loop
    v_code := 'IG' || upper(substr(md5(gen_random_uuid()::text),1,6));
    exit when not exists(select 1 from public.arena_public_challenges where match_code=v_code);
    v_try:=v_try+1; if v_try>10 then raise exception 'Could not generate Match ID'; end if;
  end loop;
  insert into public.arena_public_challenges(match_code,game_name,stake_amount,visibility,created_by,player_one_id,rules)
  values(v_code,p_game_name,p_stake_amount,p_visibility,auth.uid(),auth.uid(),left(p_rules,500)) returning * into v_challenge;
  update public.wallet_accounts set available_balance=available_balance-p_stake_amount,
    reserved_balance=reserved_balance+p_stake_amount,updated_at=now() where id=v_wallet.id;
  insert into public.arena_challenge_reservations(challenge_id,player_id,wallet_id,amount)
  values(v_challenge.id,auth.uid(),v_wallet.id,p_stake_amount);
  insert into public.wallet_ledger(wallet_id,transaction_type,amount,available_delta,reserved_delta,match_id,idempotency_key,description)
  values(v_wallet.id,'match_reserve',p_stake_amount,-p_stake_amount,p_stake_amount,null,
    'public-challenge:'||v_challenge.id||':'||auth.uid(),'Stake reserved for public challenge '||v_code);
  return jsonb_build_object('challenge_id',v_challenge.id,'match_code',v_code,'status','open');
end $$;

create or replace function public.join_public_challenge(p_match_code text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v public.arena_public_challenges%rowtype; w public.wallet_accounts%rowtype;
  v_match uuid; v_player_one uuid; v_player_two uuid;
begin
  if auth.uid() is null then raise exception 'Sign in required'; end if;
  select * into v from public.arena_public_challenges where match_code=upper(trim(p_match_code)) for update;
  if not found or v.status<>'open' or v.expires_at<=now() then raise exception 'Challenge is no longer available'; end if;
  if v.player_one_id=auth.uid() or v.player_two_id=auth.uid() then raise exception 'You already joined this challenge'; end if;
  if v.visibility='friends' and v.created_by is not null and not exists(
    select 1 from public.player_friendships f where
    f.player_low_id=least(auth.uid(),v.created_by) and f.player_high_id=greatest(auth.uid(),v.created_by)
  ) then raise exception 'This challenge is only available to the creator’s friends'; end if;
  select * into w from public.wallet_accounts where user_id=auth.uid() and currency='NGN' for update;
  if not found or w.available_balance < v.stake_amount then raise exception 'Insufficient available wallet balance'; end if;
  update public.wallet_accounts set available_balance=available_balance-v.stake_amount,
    reserved_balance=reserved_balance+v.stake_amount,updated_at=now() where id=w.id;
  if v.player_one_id is null then
    update public.arena_public_challenges set player_one_id=auth.uid() where id=v.id;
    insert into public.arena_challenge_reservations(challenge_id,player_id,wallet_id,amount)
    values(v.id,auth.uid(),w.id,v.stake_amount);
    insert into public.wallet_ledger(wallet_id,transaction_type,amount,available_delta,reserved_delta,match_id,idempotency_key,description)
    values(w.id,'match_reserve',v.stake_amount,-v.stake_amount,v.stake_amount,null,
      'public-challenge:'||v.id||':'||auth.uid(),'Stake reserved for public challenge '||v.match_code);
    return jsonb_build_object('challenge_id',v.id,'match_code',v.match_code,'status','waiting_for_opponent');
  end if;
  v_player_one:=v.player_one_id; v_player_two:=auth.uid();
  insert into public.arena_challenge_reservations(challenge_id,player_id,wallet_id,amount)
  values(v.id,auth.uid(),w.id,v.stake_amount);
  insert into public.wallet_ledger(wallet_id,transaction_type,amount,available_delta,reserved_delta,match_id,idempotency_key,description)
  values(w.id,'match_reserve',v.stake_amount,-v.stake_amount,v.stake_amount,null,
    'public-challenge:'||v.id||':'||auth.uid(),'Stake reserved for public challenge '||v.match_code);
  insert into public.arena_matches(player_one_id,player_two_id,game_name,stake_amount,currency,match_status,funding_status,scheduled_at)
  values(v_player_one,v_player_two,v.game_name,v.stake_amount,'NGN','scheduled','reserved',now()) returning id into v_match;
  update public.arena_public_challenges set player_two_id=v_player_two,status='filled',match_id=v_match,filled_at=now()
    where id=v.id;
  update public.wallet_ledger set match_id=v_match
    where idempotency_key in ('public-challenge:'||v.id||':'||v_player_one,'public-challenge:'||v.id||':'||v_player_two);
  return jsonb_build_object('challenge_id',v.id,'match_code',v.match_code,'status','filled','match_id',v_match);
end $$;

revoke all on function public.send_friend_request(uuid) from public,anon;
revoke all on function public.respond_friend_request(uuid,boolean) from public,anon;
revoke all on function public.set_my_presence(text,text) from public,anon;
revoke all on function public.create_public_challenge(text,numeric,text,text) from public,anon;
revoke all on function public.join_public_challenge(text) from public,anon;
grant execute on function public.send_friend_request(uuid) to authenticated;
grant execute on function public.respond_friend_request(uuid,boolean) to authenticated;
grant execute on function public.set_my_presence(text,text) to authenticated;
grant execute on function public.create_public_challenge(text,numeric,text,text) to authenticated;
grant execute on function public.join_public_challenge(text) to authenticated;


-- Friend presence is visible only to the player and accepted friends.
drop policy if exists "presence visible to signed in players" on public.player_presence;
create policy "presence visible to self and friends" on public.player_presence
for select to authenticated using (
  user_id = auth.uid() or exists (
    select 1 from public.player_friendships f
    where f.player_low_id=least(auth.uid(),user_id)
      and f.player_high_id=greatest(auth.uid(),user_id)
  )
);

alter table public.player_notifications drop constraint if exists player_notifications_type_check;
alter table public.player_notifications add constraint player_notifications_type_check
check (notification_type = any(array[
  'match_ready_ping','dls_challenge_invite','dls_challenge_accepted','dls_challenge_declined',
  'friend_request','friend_request_accepted'
]));

create or replace function public.send_friend_request(p_recipient_id uuid)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_id uuid; v_nickname text;
begin
  if auth.uid() is null then raise exception 'Sign in required'; end if;
  if p_recipient_id is null or p_recipient_id = auth.uid() then raise exception 'Choose another player'; end if;
  select nickname into v_nickname from public.profiles where id=auth.uid();
  if not exists(select 1 from public.profiles where id=p_recipient_id) then raise exception 'Player not found'; end if;
  if exists(select 1 from public.player_friendships f where
    f.player_low_id=least(auth.uid(),p_recipient_id) and f.player_high_id=greatest(auth.uid(),p_recipient_id)) then
    raise exception 'You are already friends';
  end if;
  insert into public.player_friend_requests(sender_id,recipient_id)
  values(auth.uid(),p_recipient_id) returning id into v_id;
  insert into public.player_notifications(recipient_id,sender_id,notification_type,title,body)
  values(p_recipient_id,auth.uid(),'friend_request','New friend request',
    coalesce(v_nickname,'An IGEE ARENA player')||' sent you a friend request.');
  return v_id;
exception when unique_violation then raise exception 'A pending friend request already exists';
end $$;

create or replace function public.respond_friend_request(p_request_id uuid,p_accept boolean)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare v public.player_friend_requests%rowtype; v_nickname text;
begin
  if auth.uid() is null then raise exception 'Sign in required'; end if;
  select * into v from public.player_friend_requests where id=p_request_id for update;
  if not found or v.recipient_id<>auth.uid() then raise exception 'Friend request not found'; end if;
  if v.status<>'pending' then raise exception 'This request has already been answered'; end if;
  update public.player_friend_requests set status=case when p_accept then 'accepted' else 'declined' end,
    responded_at=now() where id=p_request_id;
  if p_accept then
    insert into public.player_friendships(player_low_id,player_high_id)
    values(least(v.sender_id,v.recipient_id),greatest(v.sender_id,v.recipient_id)) on conflict do nothing;
    select nickname into v_nickname from public.profiles where id=auth.uid();
    insert into public.player_notifications(recipient_id,sender_id,notification_type,title,body)
    values(v.sender_id,auth.uid(),'friend_request_accepted','Friend request accepted',
      coalesce(v_nickname,'An IGEE ARENA player')||' accepted your friend request.');
  end if;
  return true;
end $$;

revoke all on function public.send_friend_request(uuid) from public,anon;
revoke all on function public.respond_friend_request(uuid,boolean) from public,anon;
grant execute on function public.send_friend_request(uuid) to authenticated;
grant execute on function public.respond_friend_request(uuid,boolean) to authenticated;


-- Extended discovery, friend search, online presence, notifications and expiry handling.
drop policy if exists "presence visible to signed in players" on public.player_presence;
drop policy if exists "presence visible to self and friends" on public.player_presence;
create policy "presence visible to self and friends" on public.player_presence
for select to authenticated using (
 user_id=auth.uid() or exists(select 1 from public.player_friendships f
 where f.player_low_id=least(auth.uid(),user_id) and f.player_high_id=greatest(auth.uid(),user_id))
);

drop policy if exists "open challenges visible to players" on public.arena_public_challenges;
drop policy if exists "visible challenges for players" on public.arena_public_challenges;
create policy "visible challenges for players" on public.arena_public_challenges
for select to authenticated using (
 created_by=auth.uid() or player_one_id=auth.uid() or player_two_id=auth.uid()
 or (status='open' and (visibility='public' or exists(
  select 1 from public.player_friendships f where
  f.player_low_id=least(auth.uid(),created_by) and f.player_high_id=greatest(auth.uid(),created_by)
 )))
);

alter table public.player_notifications drop constraint if exists player_notifications_type_check;
alter table public.player_notifications add constraint player_notifications_type_check
check(notification_type=any(array['match_ready_ping','dls_challenge_invite','dls_challenge_accepted',
'dls_challenge_declined','friend_request','friend_request_accepted','public_challenge_filled']));

create or replace function public.list_public_challenges(p_game_name text default null,p_match_code text default null)
returns table(challenge_id uuid,match_code text,game_name text,stake_amount numeric,visibility text,
 creator_id uuid,creator_nickname text,player_one_id uuid,player_two_id uuid,players_joined integer,
 status text,created_at timestamptz,expires_at timestamptz,match_id uuid)
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 return query select c.id,c.match_code,c.game_name,c.stake_amount,c.visibility,c.created_by,
 coalesce(p.nickname,'IGEE ARENA Player'),c.player_one_id,c.player_two_id,
 ((c.player_one_id is not null)::int+(c.player_two_id is not null)::int),c.status,c.created_at,c.expires_at,c.match_id
 from public.arena_public_challenges c left join public.profiles p on p.id=c.created_by
 where c.status='open' and c.expires_at>now()
 and (p_game_name is null or c.game_name=p_game_name)
 and (p_match_code is null or c.match_code=upper(trim(p_match_code)))
 and (c.visibility='public' or c.created_by=auth.uid() or exists(
  select 1 from public.player_friendships f where f.player_low_id=least(auth.uid(),c.created_by)
  and f.player_high_id=greatest(auth.uid(),c.created_by)))
 order by c.created_at desc limit 100;
end $$;

create or replace function public.get_my_friends()
returns table(friend_id uuid,nickname text,player_id text,presence_status text,current_game text,last_seen_at timestamptz)
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 return query select p.id,p.nickname,p.player_id,
 case when pr.updated_at<now()-interval '2 minutes' then 'offline' else coalesce(pr.presence_status,'offline') end,
 case when pr.updated_at<now()-interval '2 minutes' then null else pr.current_game end,pr.last_seen_at
 from public.player_friendships f
 join public.profiles p on p.id=case when f.player_low_id=auth.uid() then f.player_high_id else f.player_low_id end
 left join public.player_presence pr on pr.user_id=p.id
 where f.player_low_id=auth.uid() or f.player_high_id=auth.uid()
 order by (case when pr.updated_at>=now()-interval '2 minutes' then 0 else 1 end),p.nickname;
end $$;

create or replace function public.search_arena_players(p_search text)
returns table(player_uuid uuid,nickname text,player_code text)
language plpgsql security definer set search_path=public,pg_temp as $$
declare q text:=trim(coalesce(p_search,''));
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 if length(q)<3 then raise exception 'Enter at least 3 characters'; end if;
 return query select p.id,p.nickname,p.player_id from public.profiles p
 where p.id<>auth.uid() and ((q ~ '^[0-9]+$' and p.player_id=q)
 or (q !~ '^[0-9]+$' and p.nickname ilike '%'||left(q,40)||'%'))
 and not exists(select 1 from public.player_friendships f where
 f.player_low_id=least(auth.uid(),p.id) and f.player_high_id=greatest(auth.uid(),p.id))
 order by p.nickname limit 20;
end $$;

create or replace function public.get_my_friend_requests()
returns table(request_id uuid,direction text,other_player_id uuid,other_nickname text,other_player_code text,created_at timestamptz)
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 return query
 select r.id,'incoming'::text,p.id,p.nickname,p.player_id,r.created_at
 from public.player_friend_requests r join public.profiles p on p.id=r.sender_id
 where r.recipient_id=auth.uid() and r.status='pending'
 union all
 select r.id,'outgoing'::text,p.id,p.nickname,p.player_id,r.created_at
 from public.player_friend_requests r join public.profiles p on p.id=r.recipient_id
 where r.sender_id=auth.uid() and r.status='pending' order by 6 desc;
end $$;

create or replace function public.cancel_public_challenge(p_challenge_id uuid)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare c public.arena_public_challenges%rowtype; r public.arena_challenge_reservations%rowtype;
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 select * into c from public.arena_public_challenges where id=p_challenge_id for update;
 if not found or c.created_by<>auth.uid() or c.status<>'open' then raise exception 'Open challenge not found'; end if;
 select * into r from public.arena_challenge_reservations where challenge_id=c.id and player_id=auth.uid() and status='reserved' for update;
 if found then
  update public.wallet_accounts set available_balance=available_balance+r.amount,reserved_balance=reserved_balance-r.amount,updated_at=now() where id=r.wallet_id;
  update public.arena_challenge_reservations set status='released' where id=r.id;
  insert into public.wallet_ledger(wallet_id,transaction_type,amount,available_delta,reserved_delta,match_id,idempotency_key,description)
  values(r.wallet_id,'match_release',r.amount,r.amount,-r.amount,null,'public-challenge-cancel:'||c.id||':'||auth.uid(),
  'Refund for cancelled challenge '||c.match_code);
 end if;
 update public.arena_public_challenges set status='cancelled' where id=c.id;
 return true;
end $$;

create or replace function public.expire_public_challenges()
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare c record; r record; v_count integer:=0;
begin
 for c in select * from public.arena_public_challenges where status='open' and expires_at<=now() for update skip locked loop
  for r in select * from public.arena_challenge_reservations where challenge_id=c.id and status='reserved' for update loop
   update public.wallet_accounts set available_balance=available_balance+r.amount,reserved_balance=reserved_balance-r.amount,updated_at=now() where id=r.wallet_id;
   update public.arena_challenge_reservations set status='released' where id=r.id;
   insert into public.wallet_ledger(wallet_id,transaction_type,amount,available_delta,reserved_delta,match_id,idempotency_key,description)
   values(r.wallet_id,'match_release',r.amount,r.amount,-r.amount,null,'public-challenge-expire:'||c.id||':'||r.player_id,
   'Refund for expired challenge '||c.match_code) on conflict(idempotency_key) do nothing;
  end loop;
  update public.arena_public_challenges set status='expired' where id=c.id;
  v_count:=v_count+1;
 end loop;
 return v_count;
end $$;

revoke all on function public.list_public_challenges(text,text) from public,anon;
revoke all on function public.get_my_friends() from public,anon;
revoke all on function public.search_arena_players(text) from public,anon;
revoke all on function public.get_my_friend_requests() from public,anon;
revoke all on function public.cancel_public_challenge(uuid) from public,anon;
revoke all on function public.expire_public_challenges() from public,anon,authenticated;
grant execute on function public.list_public_challenges(text,text) to authenticated;
grant execute on function public.get_my_friends() to authenticated;
grant execute on function public.search_arena_players(text) to authenticated;
grant execute on function public.get_my_friend_requests() to authenticated;
grant execute on function public.cancel_public_challenge(uuid) to authenticated;


-- Optional single-friend targeting for private friend challenges.
alter table public.arena_public_challenges
 add column if not exists invited_player_id uuid references public.profiles(id) on delete set null;

drop policy if exists "visible challenges for players" on public.arena_public_challenges;
create policy "visible challenges for players" on public.arena_public_challenges
for select to authenticated using (
 created_by=auth.uid() or player_one_id=auth.uid() or player_two_id=auth.uid() or invited_player_id=auth.uid()
 or (status='open' and visibility='public')
 or (status='open' and visibility='friends' and created_by is not null and exists(
  select 1 from public.player_friendships f where f.player_low_id=least(auth.uid(),created_by)
  and f.player_high_id=greatest(auth.uid(),created_by)))
);

create or replace function public.create_public_challenge(
 p_game_name text,p_stake_amount numeric,p_visibility text default 'public',
 p_rules text default null,p_invited_player_id uuid default null
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare w public.wallet_accounts%rowtype; c public.arena_public_challenges%rowtype; code text; tries integer:=0;
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 if p_game_name not in ('Dream League Soccer','Call of Duty Mobile','Free Fire','PUBG Mobile','Blood Strike','eFootball') then raise exception 'Game is not available yet'; end if;
 if p_stake_amount<1000 or p_stake_amount<>trunc(p_stake_amount) then raise exception 'Minimum stake is ₦1,000'; end if;
 if p_visibility not in ('public','friends') then raise exception 'Invalid visibility'; end if;
 if p_invited_player_id is not null and (p_visibility<>'friends' or p_invited_player_id=auth.uid() or not exists(
  select 1 from public.player_friendships f where f.player_low_id=least(auth.uid(),p_invited_player_id)
  and f.player_high_id=greatest(auth.uid(),p_invited_player_id))) then raise exception 'Choose one of your accepted friends'; end if;
 select * into w from public.wallet_accounts where user_id=auth.uid() and currency='NGN' for update;
 if not found or w.available_balance<p_stake_amount then raise exception 'Insufficient available wallet balance'; end if;
 loop
  code:='IG'||upper(substr(md5(gen_random_uuid()::text),1,6));
  exit when not exists(select 1 from public.arena_public_challenges where match_code=code);
  tries:=tries+1;if tries>10 then raise exception 'Could not generate Match ID';end if;
 end loop;
 insert into public.arena_public_challenges(match_code,game_name,stake_amount,visibility,created_by,player_one_id,invited_player_id,rules)
 values(code,p_game_name,p_stake_amount,p_visibility,auth.uid(),auth.uid(),p_invited_player_id,left(p_rules,500)) returning * into c;
 update public.wallet_accounts set available_balance=available_balance-p_stake_amount,
 reserved_balance=reserved_balance+p_stake_amount,updated_at=now() where id=w.id;
 insert into public.arena_challenge_reservations(challenge_id,player_id,wallet_id,amount) values(c.id,auth.uid(),w.id,p_stake_amount);
 insert into public.wallet_ledger(wallet_id,transaction_type,amount,available_delta,reserved_delta,match_id,idempotency_key,description)
 values(w.id,'match_reserve',p_stake_amount,-p_stake_amount,p_stake_amount,null,
 'public-challenge:'||c.id||':'||auth.uid(),'Stake reserved for challenge '||code);
 if p_invited_player_id is not null then
  insert into public.player_notifications(recipient_id,sender_id,notification_type,title,body)
  values(p_invited_player_id,auth.uid(),'dls_challenge_invite','Friend challenge invitation',
  'You have been invited to join challenge '||code||'. Search using its Match ID.');
 end if;
 return jsonb_build_object('challenge_id',c.id,'match_code',code,'status','open');
end $$;

create or replace function public.list_public_challenges(p_game_name text default null,p_match_code text default null)
returns table(challenge_id uuid,match_code text,game_name text,stake_amount numeric,visibility text,
 creator_id uuid,creator_nickname text,player_one_id uuid,player_two_id uuid,players_joined integer,
 status text,created_at timestamptz,expires_at timestamptz,match_id uuid)
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 return query select c.id,c.match_code,c.game_name,c.stake_amount,c.visibility,c.created_by,
 coalesce(p.nickname,'IGEE ARENA Player'),c.player_one_id,c.player_two_id,
 ((c.player_one_id is not null)::int+(c.player_two_id is not null)::int),c.status,c.created_at,c.expires_at,c.match_id
 from public.arena_public_challenges c left join public.profiles p on p.id=c.created_by
 where c.status='open' and c.expires_at>now() and (p_game_name is null or c.game_name=p_game_name)
 and (p_match_code is null or c.match_code=upper(trim(p_match_code)))
 and (c.visibility='public' or c.created_by=auth.uid() or c.invited_player_id=auth.uid() or exists(
  select 1 from public.player_friendships f where f.player_low_id=least(auth.uid(),c.created_by)
  and f.player_high_id=greatest(auth.uid(),c.created_by)))
 order by c.created_at desc limit 100;
end $$;

create or replace function public.join_public_challenge(p_match_code text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare c public.arena_public_challenges%rowtype; w public.wallet_accounts%rowtype; m uuid; p1 uuid; p2 uuid; nick text;
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 select * into c from public.arena_public_challenges where match_code=upper(trim(p_match_code)) for update;
 if not found or c.status<>'open' or c.expires_at<=now() then raise exception 'Challenge is no longer available'; end if;
 if c.player_one_id=auth.uid() or c.player_two_id=auth.uid() then raise exception 'You already joined this challenge'; end if;
 if c.invited_player_id is not null and c.invited_player_id<>auth.uid() then raise exception 'This challenge was created for another friend'; end if;
 if c.visibility='friends' and c.created_by is not null and not exists(select 1 from public.player_friendships f
  where f.player_low_id=least(auth.uid(),c.created_by) and f.player_high_id=greatest(auth.uid(),c.created_by)) then
  raise exception 'This challenge is only for the creator’s friends'; end if;
 select * into w from public.wallet_accounts where user_id=auth.uid() and currency='NGN' for update;
 if not found or w.available_balance<c.stake_amount then raise exception 'Insufficient available wallet balance'; end if;
 update public.wallet_accounts set available_balance=available_balance-c.stake_amount,
 reserved_balance=reserved_balance+c.stake_amount,updated_at=now() where id=w.id;
 p1:=c.player_one_id;p2:=auth.uid();
 insert into public.arena_challenge_reservations(challenge_id,player_id,wallet_id,amount) values(c.id,auth.uid(),w.id,c.stake_amount);
 insert into public.wallet_ledger(wallet_id,transaction_type,amount,available_delta,reserved_delta,match_id,idempotency_key,description)
 values(w.id,'match_reserve',c.stake_amount,-c.stake_amount,c.stake_amount,null,
 'public-challenge:'||c.id||':'||auth.uid(),'Stake reserved for challenge '||c.match_code);
 insert into public.arena_matches(player_one_id,player_two_id,game_name,stake_amount,currency,match_status,funding_status,scheduled_at)
 values(p1,p2,c.game_name,c.stake_amount,'NGN','scheduled','reserved',now()) returning id into m;
 update public.arena_public_challenges set player_two_id=p2,status='filled',match_id=m,filled_at=now() where id=c.id;
 update public.wallet_ledger set match_id=m where idempotency_key in
 ('public-challenge:'||c.id||':'||p1,'public-challenge:'||c.id||':'||p2);
 select nickname into nick from public.profiles where id=p2;
 insert into public.player_notifications(recipient_id,sender_id,match_id,notification_type,title,body)
 values(p1,p2,m,'public_challenge_filled','Your challenge has been joined',
 coalesce(nick,'Another player')||' joined your challenge '||c.match_code||'. Get ready.');
 return jsonb_build_object('challenge_id',c.id,'match_code',c.match_code,'status','filled','match_id',m);
end $$;
revoke all on function public.create_public_challenge(text,numeric,text,text,uuid) from public,anon;
grant execute on function public.create_public_challenge(text,numeric,text,text,uuid) to authenticated;


-- Platform-published public challenge pool. The house publishes empty slots;
-- each player independently funds their own slot when joining.
create or replace function public.join_public_challenge(p_match_code text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare c public.arena_public_challenges%rowtype; w public.wallet_accounts%rowtype; m uuid; p1 uuid; p2 uuid; nick text;
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 select * into c from public.arena_public_challenges where match_code=upper(trim(p_match_code)) for update;
 if not found or c.status<>'open' or c.expires_at<=now() then raise exception 'Challenge is no longer available'; end if;
 if c.player_one_id=auth.uid() or c.player_two_id=auth.uid() then raise exception 'You already joined this challenge'; end if;
 if c.invited_player_id is not null and c.invited_player_id<>auth.uid() then raise exception 'This challenge was created for another friend'; end if;
 if c.visibility='friends' and c.created_by is not null and not exists(select 1 from public.player_friendships f
  where f.player_low_id=least(auth.uid(),c.created_by) and f.player_high_id=greatest(auth.uid(),c.created_by)) then
  raise exception 'This challenge is only for the creator’s friends'; end if;
 select * into w from public.wallet_accounts where user_id=auth.uid() and currency='NGN' for update;
 if not found or w.available_balance<c.stake_amount then raise exception 'Insufficient available wallet balance'; end if;
 update public.wallet_accounts set available_balance=available_balance-c.stake_amount,
  reserved_balance=reserved_balance+c.stake_amount,updated_at=now() where id=w.id;
 if c.player_one_id is null then
  update public.arena_public_challenges set player_one_id=auth.uid() where id=c.id;
  insert into public.arena_challenge_reservations(challenge_id,player_id,wallet_id,amount)
  values(c.id,auth.uid(),w.id,c.stake_amount);
  insert into public.wallet_ledger(wallet_id,transaction_type,amount,available_delta,reserved_delta,match_id,idempotency_key,description)
  values(w.id,'match_reserve',c.stake_amount,-c.stake_amount,c.stake_amount,null,
   'public-challenge:'||c.id||':'||auth.uid(),'Stake reserved for challenge '||c.match_code);
  return jsonb_build_object('challenge_id',c.id,'match_code',c.match_code,'status','waiting_for_opponent');
 end if;
 p1:=c.player_one_id;p2:=auth.uid();
 insert into public.arena_challenge_reservations(challenge_id,player_id,wallet_id,amount)
 values(c.id,auth.uid(),w.id,c.stake_amount);
 insert into public.wallet_ledger(wallet_id,transaction_type,amount,available_delta,reserved_delta,match_id,idempotency_key,description)
 values(w.id,'match_reserve',c.stake_amount,-c.stake_amount,c.stake_amount,null,
  'public-challenge:'||c.id||':'||auth.uid(),'Stake reserved for challenge '||c.match_code);
 insert into public.arena_matches(player_one_id,player_two_id,game_name,stake_amount,currency,match_status,funding_status,scheduled_at)
 values(p1,p2,c.game_name,c.stake_amount,'NGN','scheduled','reserved',now()) returning id into m;
 update public.arena_public_challenges set player_two_id=p2,status='filled',match_id=m,filled_at=now() where id=c.id;
 update public.wallet_ledger set match_id=m where idempotency_key in
 ('public-challenge:'||c.id||':'||p1,'public-challenge:'||c.id||':'||p2);
 if c.created_by is not null then
  select nickname into nick from public.profiles where id=p2;
  insert into public.player_notifications(recipient_id,sender_id,match_id,notification_type,title,body)
  values(p1,p2,m,'public_challenge_filled','Your challenge has been joined',
   coalesce(nick,'Another player')||' joined your challenge '||c.match_code||'. Get ready.');
 end if;
 return jsonb_build_object('challenge_id',c.id,'match_code',c.match_code,'status','filled','match_id',m);
end $$;

create or replace function public.maintain_arena_challenge_pool()
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare g text; s numeric; n integer:=0; code text; tries integer;
begin
 for g in select unnest(array['Dream League Soccer','Call of Duty Mobile','Free Fire','PUBG Mobile','Blood Strike','eFootball']) loop
  for s in select unnest(array[1000::numeric,2000::numeric]) loop
   if not exists(select 1 from public.arena_public_challenges c where c.created_by is null
    and c.game_name=g and c.stake_amount=s and c.status='open' and c.expires_at>now()) then
    tries:=0;
    loop
     code:='IG'||upper(substr(md5(gen_random_uuid()::text),1,6));
     exit when not exists(select 1 from public.arena_public_challenges where match_code=code);
     tries:=tries+1;if tries>10 then raise exception 'Could not generate platform Match ID';end if;
    end loop;
    insert into public.arena_public_challenges(match_code,game_name,stake_amount,currency,visibility,created_by,status,expires_at)
    values(code,g,s,'NGN','public',null,'open',now()+interval '24 hours');
    n:=n+1;
   end if;
  end loop;
 end loop;
 return n;
end $$;
revoke all on function public.maintain_arena_challenge_pool() from public,anon,authenticated;
-- In production, schedule these two jobs with pg_cron after the migration is applied:
-- select cron.schedule('igee-arena-maintain-public-challenge-pool','*/10 * * * *','select public.maintain_arena_challenge_pool();');
-- select cron.schedule('igee-arena-expire-public-challenges','* * * * *','select public.expire_public_challenges();');


-- Friend-only private messaging.
create table if not exists public.arena_private_conversations (
 id uuid primary key default gen_random_uuid(),
 player_low_id uuid not null references public.profiles(id) on delete cascade,
 player_high_id uuid not null references public.profiles(id) on delete cascade,
 created_at timestamptz not null default now(),updated_at timestamptz not null default now(),
 constraint arena_private_conversations_ordered check(player_low_id<player_high_id),
 constraint arena_private_conversations_unique_pair unique(player_low_id,player_high_id)
);
create table if not exists public.arena_private_messages (
 id uuid primary key default gen_random_uuid(),
 conversation_id uuid not null references public.arena_private_conversations(id) on delete cascade,
 sender_id uuid not null references public.profiles(id) on delete cascade,
 body text not null check(length(trim(body)) between 1 and 2000),
 created_at timestamptz not null default now(),read_at timestamptz
);
create index if not exists arena_private_messages_conversation_idx on public.arena_private_messages(conversation_id,created_at desc);
alter table public.arena_private_conversations enable row level security;
alter table public.arena_private_messages enable row level security;
drop policy if exists "conversation members can read" on public.arena_private_conversations;
create policy "conversation members can read" on public.arena_private_conversations
 for select to authenticated using(auth.uid()=player_low_id or auth.uid()=player_high_id);
drop policy if exists "conversation participants read messages" on public.arena_private_messages;
create policy "conversation participants read messages" on public.arena_private_messages
 for select to authenticated using(exists(select 1 from public.arena_private_conversations c where c.id=conversation_id
 and (c.player_low_id=auth.uid() or c.player_high_id=auth.uid())));
revoke all on public.arena_private_conversations,public.arena_private_messages from anon;
grant select on public.arena_private_conversations,public.arena_private_messages to authenticated;

create or replace function public.get_or_create_private_conversation(p_friend_id uuid)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_id uuid;
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 if p_friend_id is null or p_friend_id=auth.uid() then raise exception 'Choose a friend'; end if;
 if not exists(select 1 from public.player_friendships f where f.player_low_id=least(auth.uid(),p_friend_id)
 and f.player_high_id=greatest(auth.uid(),p_friend_id)) then raise exception 'Private chat is only available between accepted friends'; end if;
 insert into public.arena_private_conversations(player_low_id,player_high_id)
 values(least(auth.uid(),p_friend_id),greatest(auth.uid(),p_friend_id))
 on conflict(player_low_id,player_high_id) do update set updated_at=public.arena_private_conversations.updated_at
 returning id into v_id;
 return v_id;
end $$;

create or replace function public.send_private_message(p_conversation_id uuid,p_body text)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_id uuid;
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 if length(trim(coalesce(p_body,'')))<1 or length(p_body)>2000 then raise exception 'Message must be between 1 and 2,000 characters'; end if;
 if not exists(select 1 from public.arena_private_conversations c where c.id=p_conversation_id
 and (c.player_low_id=auth.uid() or c.player_high_id=auth.uid())) then raise exception 'Conversation not found'; end if;
 insert into public.arena_private_messages(conversation_id,sender_id,body)
 values(p_conversation_id,auth.uid(),trim(p_body)) returning id into v_id;
 update public.arena_private_conversations set updated_at=now() where id=p_conversation_id;
 return v_id;
end $$;

create or replace function public.list_my_private_conversations()
returns table(conversation_id uuid,friend_id uuid,friend_nickname text,last_message text,last_message_at timestamptz)
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 return query select c.id,p.id,p.nickname,m.body,m.created_at
 from public.arena_private_conversations c
 join public.profiles p on p.id=case when c.player_low_id=auth.uid() then c.player_high_id else c.player_low_id end
 left join lateral(select body,created_at from public.arena_private_messages x where x.conversation_id=c.id order by x.created_at desc limit 1)m on true
 where c.player_low_id=auth.uid() or c.player_high_id=auth.uid() order by c.updated_at desc;
end $$;

create or replace function public.mark_private_messages_read(p_conversation_id uuid)
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare n integer;
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 if not exists(select 1 from public.arena_private_conversations c where c.id=p_conversation_id
 and (c.player_low_id=auth.uid() or c.player_high_id=auth.uid())) then raise exception 'Conversation not found'; end if;
 update public.arena_private_messages set read_at=now()
 where conversation_id=p_conversation_id and sender_id<>auth.uid() and read_at is null;
 get diagnostics n=row_count;return n;
end $$;
revoke all on function public.get_or_create_private_conversation(uuid) from public,anon;
revoke all on function public.send_private_message(uuid,text) from public,anon;
revoke all on function public.list_my_private_conversations() from public,anon;
revoke all on function public.mark_private_messages_read(uuid) from public,anon;
grant execute on function public.get_or_create_private_conversation(uuid) to authenticated;
grant execute on function public.send_private_message(uuid,text) to authenticated;
grant execute on function public.list_my_private_conversations() to authenticated;
grant execute on function public.mark_private_messages_read(uuid) to authenticated;


-- Keep two empty/partially filled platform listings for every launch game and stake tier.
create or replace function public.maintain_arena_challenge_pool()
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare g text; s numeric; n integer:=0; code text; tries integer; open_count integer;
begin
 for g in select unnest(array['Dream League Soccer','Call of Duty Mobile','Free Fire','PUBG Mobile','Blood Strike','eFootball']) loop
  for s in select unnest(array[1000::numeric,2000::numeric]) loop
   select count(*) into open_count from public.arena_public_challenges c
   where c.created_by is null and c.game_name=g and c.stake_amount=s and c.status='open' and c.expires_at>now();
   while open_count<2 loop
    tries:=0;
    loop
     code:='IG'||upper(substr(md5(gen_random_uuid()::text),1,6));
     exit when not exists(select 1 from public.arena_public_challenges where match_code=code);
     tries:=tries+1;if tries>10 then raise exception 'Could not generate platform Match ID';end if;
    end loop;
    insert into public.arena_public_challenges(match_code,game_name,stake_amount,currency,visibility,created_by,status,expires_at)
    values(code,g,s,'NGN','public',null,'open',now()+interval '24 hours');
    n:=n+1;open_count:=open_count+1;
   end loop;
  end loop;
 end loop;
 return n;
end $$;

create or replace function public.create_public_challenge(
 p_game_name text,p_stake_amount numeric,p_visibility text default 'public',
 p_rules text default null,p_invited_player_id uuid default null
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare w public.wallet_accounts%rowtype; c public.arena_public_challenges%rowtype; code text; tries integer:=0;
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 if p_game_name not in ('Dream League Soccer','Call of Duty Mobile','Free Fire','PUBG Mobile','Blood Strike','eFootball') then raise exception 'Game is not available yet'; end if;
 if p_stake_amount<1000 or p_stake_amount<>trunc(p_stake_amount) then raise exception 'Minimum stake is ₦1,000'; end if;
 if p_visibility not in ('public','friends') then raise exception 'Invalid visibility'; end if;
 if p_invited_player_id is not null and (p_visibility<>'friends' or p_invited_player_id=auth.uid() or not exists(
  select 1 from public.player_friendships f where f.player_low_id=least(auth.uid(),p_invited_player_id)
  and f.player_high_id=greatest(auth.uid(),p_invited_player_id))) then raise exception 'Choose one of your accepted friends'; end if;
 select * into w from public.wallet_accounts where user_id=auth.uid() and currency='NGN' for update;
 if not found or w.available_balance<p_stake_amount then raise exception 'Insufficient available wallet balance'; end if;
 loop
  code:='IG'||upper(substr(md5(gen_random_uuid()::text),1,6));
  exit when not exists(select 1 from public.arena_public_challenges where match_code=code);
  tries:=tries+1;if tries>10 then raise exception 'Could not generate Match ID';end if;
 end loop;
 insert into public.arena_public_challenges(match_code,game_name,stake_amount,visibility,created_by,player_one_id,invited_player_id,rules)
 values(code,p_game_name,p_stake_amount,p_visibility,auth.uid(),auth.uid(),p_invited_player_id,left(p_rules,500)) returning * into c;
 update public.wallet_accounts set available_balance=available_balance-p_stake_amount,
 reserved_balance=reserved_balance+p_stake_amount,updated_at=now() where id=w.id;
 insert into public.arena_challenge_reservations(challenge_id,player_id,wallet_id,amount) values(c.id,auth.uid(),w.id,p_stake_amount);
 insert into public.wallet_ledger(wallet_id,transaction_type,amount,available_delta,reserved_delta,match_id,idempotency_key,description)
 values(w.id,'match_reserve',p_stake_amount,-p_stake_amount,p_stake_amount,null,
 'public-challenge:'||c.id||':'||auth.uid(),'Stake reserved for challenge '||code);
 if p_invited_player_id is not null then
  insert into public.player_notifications(recipient_id,sender_id,notification_type,title,body,challenge_id)
  values(p_invited_player_id,auth.uid(),'dls_challenge_invite','Friend challenge invitation',
  'You have been invited to join challenge '||code||'. Search using its Match ID.',c.id);
 end if;
 return jsonb_build_object('challenge_id',c.id,'match_code',code,'status','open');
end $$;

create or replace function public.get_public_challenge_match_code(p_challenge_id uuid)
returns text language plpgsql security definer set search_path=public,pg_temp as $$
declare code text;
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 select match_code into code from public.arena_public_challenges
 where id=p_challenge_id and (created_by=auth.uid() or invited_player_id=auth.uid() or player_one_id=auth.uid() or player_two_id=auth.uid());
 if code is null then raise exception 'Challenge not found'; end if;
 return code;
end $$;
revoke all on function public.get_public_challenge_match_code(uuid) from public,anon;
grant execute on function public.get_public_challenge_match_code(uuid) to authenticated;


-- Seed the first platform-generated challenge pool and keep it replenished.
create extension if not exists pg_cron;
select public.maintain_arena_challenge_pool();
do $$
begin
 if exists(select 1 from cron.job where jobname='igee-arena-maintain-public-challenge-pool') then
  perform cron.unschedule((select jobid from cron.job where jobname='igee-arena-maintain-public-challenge-pool' limit 1));
 end if;
 if exists(select 1 from cron.job where jobname='igee-arena-expire-public-challenges') then
  perform cron.unschedule((select jobid from cron.job where jobname='igee-arena-expire-public-challenges' limit 1));
 end if;
 perform cron.schedule('igee-arena-maintain-public-challenge-pool','*/10 * * * *','select public.maintain_arena_challenge_pool();');
 perform cron.schedule('igee-arena-expire-public-challenges','* * * * *','select public.expire_public_challenges();');
end $$;


-- Keep platform-created challenge slots joinable by the first and second players.
create or replace function public.join_public_challenge(p_match_code text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare c public.arena_public_challenges%rowtype; w public.wallet_accounts%rowtype; m uuid; p1 uuid; p2 uuid; nick text;
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 select * into c from public.arena_public_challenges where match_code=upper(trim(p_match_code)) for update;
 if not found or c.status<>'open' or c.expires_at<=now() then raise exception 'Challenge is no longer available'; end if;
 if c.player_one_id=auth.uid() or c.player_two_id=auth.uid() then raise exception 'You already joined this challenge'; end if;
 if c.invited_player_id is not null and c.invited_player_id<>auth.uid() then raise exception 'This challenge was created for another friend'; end if;
 if c.visibility='friends' and c.created_by is not null and not exists(select 1 from public.player_friendships f
  where f.player_low_id=least(auth.uid(),c.created_by) and f.player_high_id=greatest(auth.uid(),c.created_by)) then
  raise exception 'This challenge is only for the creator’s friends'; end if;
 select * into w from public.wallet_accounts where user_id=auth.uid() and currency='NGN' for update;
 if not found or w.available_balance<c.stake_amount then raise exception 'Insufficient available wallet balance'; end if;
 update public.wallet_accounts set available_balance=available_balance-c.stake_amount,
  reserved_balance=reserved_balance+c.stake_amount,updated_at=now() where id=w.id;
 if c.player_one_id is null then
  update public.arena_public_challenges set player_one_id=auth.uid() where id=c.id;
  insert into public.arena_challenge_reservations(challenge_id,player_id,wallet_id,amount)
  values(c.id,auth.uid(),w.id,c.stake_amount);
  insert into public.wallet_ledger(wallet_id,transaction_type,amount,available_delta,reserved_delta,match_id,idempotency_key,description)
  values(w.id,'match_reserve',c.stake_amount,-c.stake_amount,c.stake_amount,null,
   'public-challenge:'||c.id||':'||auth.uid(),'Stake reserved for challenge '||c.match_code);
  return jsonb_build_object('challenge_id',c.id,'match_code',c.match_code,'status','waiting_for_opponent');
 end if;
 p1:=c.player_one_id;p2:=auth.uid();
 insert into public.arena_challenge_reservations(challenge_id,player_id,wallet_id,amount)
 values(c.id,auth.uid(),w.id,c.stake_amount);
 insert into public.wallet_ledger(wallet_id,transaction_type,amount,available_delta,reserved_delta,match_id,idempotency_key,description)
 values(w.id,'match_reserve',c.stake_amount,-c.stake_amount,c.stake_amount,null,
  'public-challenge:'||c.id||':'||auth.uid(),'Stake reserved for challenge '||c.match_code);
 insert into public.arena_matches(player_one_id,player_two_id,game_name,stake_amount,currency,match_status,funding_status,scheduled_at)
 values(p1,p2,c.game_name,c.stake_amount,'NGN','scheduled','reserved',now()) returning id into m;
 update public.arena_public_challenges set player_two_id=p2,status='filled',match_id=m,filled_at=now() where id=c.id;
 update public.wallet_ledger set match_id=m where idempotency_key in
 ('public-challenge:'||c.id||':'||p1,'public-challenge:'||c.id||':'||p2);
 select nickname into nick from public.profiles where id=p2;
 insert into public.player_notifications(recipient_id,sender_id,match_id,notification_type,title,body)
 values(p1,p2,m,'public_challenge_filled','Your challenge has been joined',
  coalesce(nick,'Another player')||' joined challenge '||c.match_code||'. Get ready for your match.');
 return jsonb_build_object('challenge_id',c.id,'match_code',c.match_code,'status','filled','match_id',m);
end $$;

create or replace function public.leave_public_challenge(p_challenge_id uuid)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare c public.arena_public_challenges%rowtype; r public.arena_challenge_reservations%rowtype;
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 select * into c from public.arena_public_challenges where id=p_challenge_id for update;
 if not found or c.status<>'open' or c.player_two_id is not null or c.player_one_id<>auth.uid() then
  raise exception 'You cannot leave this challenge now'; end if;
 select * into r from public.arena_challenge_reservations where challenge_id=c.id and player_id=auth.uid() and status='reserved' for update;
 if not found then raise exception 'Stake reservation not found'; end if;
 update public.wallet_accounts set available_balance=available_balance+r.amount,
  reserved_balance=reserved_balance-r.amount,updated_at=now() where id=r.wallet_id;
 update public.arena_challenge_reservations set status='released' where id=r.id;
 insert into public.wallet_ledger(wallet_id,transaction_type,amount,available_delta,reserved_delta,match_id,idempotency_key,description)
 values(r.wallet_id,'match_release',r.amount,r.amount,-r.amount,null,
  'public-challenge-leave:'||c.id||':'||auth.uid(),'Refund for leaving challenge '||c.match_code);
 if c.created_by=auth.uid() then update public.arena_public_challenges set status='cancelled' where id=c.id;
 else update public.arena_public_challenges set player_one_id=null where id=c.id; end if;
 return true;
end $$;
revoke all on function public.leave_public_challenge(uuid) from public,anon;
grant execute on function public.leave_public_challenge(uuid) to authenticated;


-- A targeted friend invitation is visible only to its intended recipient.
drop policy if exists "visible challenges for players" on public.arena_public_challenges;
create policy "visible challenges for players" on public.arena_public_challenges
for select to authenticated using (
 created_by=auth.uid() or player_one_id=auth.uid() or player_two_id=auth.uid() or invited_player_id=auth.uid()
 or (status='open' and visibility='public')
 or (status='open' and visibility='friends' and invited_player_id is null and created_by is not null and exists(
  select 1 from public.player_friendships f where f.player_low_id=least(auth.uid(),created_by)
  and f.player_high_id=greatest(auth.uid(),created_by)))
);

create or replace function public.list_public_challenges(p_game_name text default null,p_match_code text default null)
returns table(challenge_id uuid,match_code text,game_name text,stake_amount numeric,visibility text,
 creator_id uuid,creator_nickname text,player_one_id uuid,player_two_id uuid,players_joined integer,
 status text,created_at timestamptz,expires_at timestamptz,match_id uuid)
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 return query select c.id,c.match_code,c.game_name,c.stake_amount,c.visibility,c.created_by,
 coalesce(p.nickname,'IGEE ARENA'),c.player_one_id,c.player_two_id,
 ((c.player_one_id is not null)::int+(c.player_two_id is not null)::int),c.status,c.created_at,c.expires_at,c.match_id
 from public.arena_public_challenges c left join public.profiles p on p.id=c.created_by
 where c.status='open' and c.expires_at>now() and (p_game_name is null or c.game_name=p_game_name)
 and (p_match_code is null or c.match_code=upper(trim(p_match_code)))
 and (c.visibility='public' or c.created_by=auth.uid() or c.invited_player_id=auth.uid() or
 (c.invited_player_id is null and exists(select 1 from public.player_friendships f
  where f.player_low_id=least(auth.uid(),c.created_by) and f.player_high_id=greatest(auth.uid(),c.created_by))))
 order by c.created_at desc limit 100;
end $$;


-- Marketplace challenges have their own notification reference; challenge_id remains reserved for dls_challenges.
alter table public.player_notifications
 add column if not exists public_challenge_id uuid references public.arena_public_challenges(id) on delete set null;

create or replace function public.create_public_challenge(
 p_game_name text,p_stake_amount numeric,p_visibility text default 'public',
 p_rules text default null,p_invited_player_id uuid default null
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare w public.wallet_accounts%rowtype; c public.arena_public_challenges%rowtype; code text; tries integer:=0;
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 if p_game_name not in ('Dream League Soccer','Call of Duty Mobile','Free Fire','PUBG Mobile','Blood Strike','eFootball') then raise exception 'Game is not available yet'; end if;
 if p_stake_amount<1000 or p_stake_amount<>trunc(p_stake_amount) then raise exception 'Minimum stake is ₦1,000'; end if;
 if p_visibility not in ('public','friends') then raise exception 'Invalid visibility'; end if;
 if p_invited_player_id is not null and (p_visibility<>'friends' or p_invited_player_id=auth.uid() or not exists(
  select 1 from public.player_friendships f where f.player_low_id=least(auth.uid(),p_invited_player_id)
  and f.player_high_id=greatest(auth.uid(),p_invited_player_id))) then raise exception 'Choose one of your accepted friends'; end if;
 select * into w from public.wallet_accounts where user_id=auth.uid() and currency='NGN' for update;
 if not found or w.available_balance<p_stake_amount then raise exception 'Insufficient available wallet balance'; end if;
 loop
  code:='IG'||upper(substr(md5(gen_random_uuid()::text),1,6));
  exit when not exists(select 1 from public.arena_public_challenges where match_code=code);
  tries:=tries+1;if tries>10 then raise exception 'Could not generate Match ID';end if;
 end loop;
 insert into public.arena_public_challenges(match_code,game_name,stake_amount,visibility,created_by,player_one_id,invited_player_id,rules)
 values(code,p_game_name,p_stake_amount,p_visibility,auth.uid(),auth.uid(),p_invited_player_id,left(p_rules,500)) returning * into c;
 update public.wallet_accounts set available_balance=available_balance-p_stake_amount,
 reserved_balance=reserved_balance+p_stake_amount,updated_at=now() where id=w.id;
 insert into public.arena_challenge_reservations(challenge_id,player_id,wallet_id,amount) values(c.id,auth.uid(),w.id,p_stake_amount);
 insert into public.wallet_ledger(wallet_id,transaction_type,amount,available_delta,reserved_delta,match_id,idempotency_key,description)
 values(w.id,'match_reserve',p_stake_amount,-p_stake_amount,p_stake_amount,null,
 'public-challenge:'||c.id||':'||auth.uid(),'Stake reserved for challenge '||code);
 if p_invited_player_id is not null then
  insert into public.player_notifications(recipient_id,sender_id,notification_type,title,body,public_challenge_id)
  values(p_invited_player_id,auth.uid(),'dls_challenge_invite','Friend challenge invitation',
  'You have been invited to join challenge '||code||'. Search using its Match ID.',c.id);
 end if;
 return jsonb_build_object('challenge_id',c.id,'match_code',code,'status','open');
end $$;
