create or replace function public.admin_review_settle_match_result(
  p_match_id uuid, p_winner_id uuid, p_admin_note text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  m public.arena_matches%rowtype;
  r record;
  w public.real_wallet_accounts%rowtype;
  treasury public.arena_simulator_treasury%rowtype;
  reservation_count integer;
  pot numeric(20,2);
  fee numeric(20,2);
  payout numeric(20,2);
  ref text;
begin
  if auth.uid() is null or not public.has_admin_role(array['super_admin']::text[]) then raise exception 'Super administrator access required.'; end if;
  if length(trim(coalesce(p_admin_note,''))) < 5 then raise exception 'Enter an administrator review note.'; end if;
  select * into m from public.arena_matches where id=p_match_id for update;
  if not found then raise exception 'Match not found.'; end if;
  if m.funding_status='settled' and m.match_status='completed' then return jsonb_build_object('status','already_settled','match_id',p_match_id,'winner_id',m.winner_id); end if;
  if m.funding_status<>'reserved' or m.match_status not in ('in_progress','awaiting_result','under_review') then raise exception 'Match is not eligible for administrator review settlement.'; end if;
  if p_winner_id is null or p_winner_id not in (m.player_one_id,m.player_two_id) then raise exception 'Select one of the two match participants as the winner.'; end if;

  if lower(coalesce(m.game_name,'')) like '%dream league soccer%' or lower(coalesce(m.game_name,''))='dls' then
    if not exists(select 1 from public.dls_hybrid_result_submissions s where s.match_id=p_match_id and s.player_id=m.player_one_id)
       or not exists(select 1 from public.dls_hybrid_result_submissions s where s.match_id=p_match_id and s.player_id=m.player_two_id) then
      raise exception 'Both DLS players must submit screenshots before review approval.';
    end if;
  else
    if not exists(select 1 from public.match_result_submissions s join public.match_evidence e on e.submission_id=s.id where s.match_id=p_match_id and s.player_id=m.player_one_id and e.uploaded_by=s.player_id and e.bucket_id='match-evidence')
       or not exists(select 1 from public.match_result_submissions s join public.match_evidence e on e.submission_id=s.id where s.match_id=p_match_id and s.player_id=m.player_two_id and e.uploaded_by=s.player_id and e.bucket_id='match-evidence') then
      raise exception 'Both players must submit their own original match screenshots before review approval.';
    end if;
  end if;

  select count(*) into reservation_count from public.arena_simulator_match_reservations
  where match_id=p_match_id and status='reserved' and amount=m.stake_amount
    and player_id in (m.player_one_id,m.player_two_id) and funding_source='available_balance';
  if reservation_count<>2 then raise exception 'Both Available Balance stake reservations are required. No payout was made.'; end if;

  pot:=m.stake_amount*2; fee:=round(pot*0.10,2); payout:=pot-fee;
  for r in select * from public.arena_simulator_match_reservations where match_id=p_match_id and status='reserved' and player_id in (m.player_one_id,m.player_two_id) order by player_id for update loop
    select * into w from public.real_wallet_accounts where user_id=r.player_id and currency=coalesce(m.currency,'NGN') for update;
    if not found or w.reserved_balance<r.amount then raise exception 'Reserved Available Balance does not cover both stakes. No payout was made.'; end if;
    ref:='admin-match-settlement:'||p_match_id::text||':'||r.player_id::text;
    if not exists(select 1 from public.real_wallet_ledger where idempotency_key=ref) then
      update public.real_wallet_accounts set reserved_balance=reserved_balance-r.amount,available_balance=available_balance+case when r.player_id=p_winner_id then payout else 0 end,updated_at=now() where id=w.id;
      insert into public.real_wallet_ledger(wallet_id,transaction_type,amount,available_delta,reserved_delta,idempotency_key,description,match_id)
      values(w.id,case when r.player_id=p_winner_id then 'match_win' else 'match_release' end,case when r.player_id=p_winner_id then payout else r.amount end,case when r.player_id=p_winner_id then payout else 0 end,-r.amount,ref,case when r.player_id=p_winner_id then 'Administrator-approved match winnings' else 'Administrator-approved match stake settled' end,p_match_id);
    end if;
  end loop;

  select * into treasury from public.arena_simulator_treasury where id=1 for update;
  if not found then raise exception 'Platform service-fee treasury is unavailable.'; end if;
  if not exists(select 1 from public.arena_simulator_treasury_ledger where reference_key='admin-platform-fee:'||p_match_id::text) then
    update public.arena_simulator_treasury set balance=balance+fee,updated_at=now() where id=1 returning * into treasury;
    insert into public.arena_simulator_treasury_ledger(match_id,amount,balance_after,reference_key) values(p_match_id,fee,treasury.balance,'admin-platform-fee:'||p_match_id::text);
  end if;

  update public.arena_simulator_match_reservations set status='settled',updated_at=now() where match_id=p_match_id and status='reserved';
  update public.arena_matches set match_status='completed',result_status='approved',winner_id=p_winner_id,funding_status='settled',ended_at=coalesce(ended_at,now()) where id=p_match_id;
  insert into public.player_notifications(recipient_id,match_id,notification_type,title,body)
  values(p_winner_id,p_match_id,'match_result_approved','Match result approved','Your match result was approved by the administrator. Your winnings have been credited to your Available Balance.'),
  (case when p_winner_id=m.player_one_id then m.player_two_id else m.player_one_id end,p_match_id,'match_result_closed','Match review completed','The administrator has completed the match review. The match result is now final.');
  insert into public.admin_activity_logs(admin_user_id,action,target_type,target_id,details)
  values(auth.uid(),'approved_match_result','arena_match',p_match_id::text,jsonb_build_object('winner_id',p_winner_id,'admin_note',trim(p_admin_note),'payout',payout,'fee',fee));
  return jsonb_build_object('status','settled','match_id',p_match_id,'winner_id',p_winner_id,'pot',pot,'fee',fee,'payout',payout);
end;
$function$;
revoke all on function public.admin_review_settle_match_result(uuid,uuid,text) from anon, public;
grant execute on function public.admin_review_settle_match_result(uuid,uuid,text) to authenticated;