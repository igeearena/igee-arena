CREATE OR REPLACE FUNCTION public.admin_delete_player_data(p_actor_id uuid, p_target_id uuid, p_reason text, p_delete_financial_records boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 v_player_id text; v_wallet_ids uuid[]; v_real_wallet_ids uuid[]; v_match_ids uuid[];
 v_team_challenge_ids uuid[]; v_team_match_ids uuid[]; v_session_ids uuid[];
 v_submission_ids uuid[]; v_match_submission_ids uuid[]; v_tournament_ids uuid[]; v_financial_count integer:=0;
begin
 if p_actor_id is null or p_target_id is null or p_actor_id=p_target_id then raise exception 'Invalid administrator or player account.'; end if;
 if p_reason is null or length(btrim(p_reason))<3 or length(btrim(p_reason))>1000 then raise exception 'Enter a deletion reason between 3 and 1000 characters.'; end if;
 if not exists(select 1 from public.admin_users au where au.user_id=p_actor_id and au.role='super_admin' and au.is_active=true and au.access_status='active') then raise exception 'Only the active Super Administrator can permanently delete player accounts.'; end if;
 if exists(select 1 from public.admin_users where user_id=p_target_id) then raise exception 'Administrator and staff accounts are protected and cannot be deleted here.'; end if;
 if exists(select 1 from public.admin_activity_logs where admin_user_id=p_target_id) then raise exception 'Accounts with administrator activity history are protected.'; end if;
 select p.player_id into v_player_id from public.profiles p where p.id=p_target_id for update;
 if not found then raise exception 'Player account was not found.'; end if;

 select coalesce(array_agg(id),array[]::uuid[]) into v_wallet_ids from public.wallet_accounts where user_id=p_target_id;
 select coalesce(array_agg(id),array[]::uuid[]) into v_real_wallet_ids from public.real_wallet_accounts where user_id=p_target_id;
 select coalesce(array_agg(id),array[]::uuid[]) into v_match_ids from public.arena_matches where player_one_id=p_target_id or player_two_id=p_target_id or winner_id=p_target_id;
 select coalesce(array_agg(distinct tc.id),array[]::uuid[]) into v_team_challenge_ids from public.team_challenges tc left join public.team_challenge_members tcm on tcm.challenge_id=tc.id where tc.created_by=p_target_id or tcm.player_id=p_target_id;
 select coalesce(array_agg(id),array[]::uuid[]) into v_tournament_ids from public.arena_tournaments where created_by=p_target_id;
 select coalesce(array_agg(distinct tm.id),array[]::uuid[]) into v_team_match_ids from public.team_matches tm left join public.team_match_players tp on tp.team_match_id=tm.id where tm.team_challenge_id=any(v_team_challenge_ids) or tp.player_id=p_target_id;
 select coalesce(array_agg(id),array[]::uuid[]) into v_session_ids from public.spectator_sessions where player_id=p_target_id or match_id=any(v_match_ids) or team_match_id=any(v_team_match_ids) or team_challenge_id=any(v_team_challenge_ids);
 select coalesce(array_agg(id),array[]::uuid[]) into v_submission_ids from public.team_match_result_submissions where player_id=p_target_id or team_match_id=any(v_team_match_ids);
 select coalesce(array_agg(id),array[]::uuid[]) into v_match_submission_ids from public.match_result_submissions where player_id=p_target_id;

 if not p_delete_financial_records then
  select (select count(*) from public.wallet_accounts where user_id=p_target_id)+(select count(*) from public.wallet_ledger where wallet_id=any(v_wallet_ids))+
   (select count(*) from public.real_wallet_accounts where user_id=p_target_id)+(select count(*) from public.real_wallet_ledger where wallet_id=any(v_real_wallet_ids))+
   (select count(*) from public.real_wallet_withdrawals where user_id=p_target_id)+(select count(*) from public.paystack_deposits where user_id=p_target_id)+
   (select count(*) from public.paystack_dedicated_accounts where user_id=p_target_id)+(select count(*) from public.manual_deposit_requests where user_id=p_target_id)+
   (select count(*) from public.vip_membership_payment_requests where user_id=p_target_id)+
   (select count(*) from public.platform_treasury_ledger where arena_match_id=any(v_match_ids) or team_match_id=any(v_team_match_ids)) into v_financial_count;
  if v_financial_count>0 then raise exception 'This player has linked financial records. Select “Also delete associated in-app financial records” to continue.'; end if;
 end if;
 if p_delete_financial_records then
  delete from public.wallet_ledger where wallet_id=any(v_wallet_ids);
  delete from public.manual_deposit_requests where user_id=p_target_id or reviewed_by=p_target_id;
  delete from public.real_wallet_ledger where wallet_id=any(v_real_wallet_ids);
  delete from public.real_wallet_withdrawals where user_id=p_target_id;
  delete from public.paystack_deposits where user_id=p_target_id;
  delete from public.paystack_dedicated_accounts where user_id=p_target_id;
  delete from public.vip_membership_payment_requests where user_id=p_target_id or reviewed_by=p_target_id;
  update public.platform_treasury_accounts a set balance=a.balance-x.total_delta,updated_at=now() from (select treasury_account_id,sum(balance_delta) total_delta from public.platform_treasury_ledger where arena_match_id=any(v_match_ids) or team_match_id=any(v_team_match_ids) group by treasury_account_id) x where a.id=x.treasury_account_id;
  delete from public.platform_treasury_ledger where arena_match_id=any(v_match_ids) or team_match_id=any(v_team_match_ids);
 end if;
 update public.wallet_ledger set team_challenge_id=null where team_challenge_id=any(v_team_challenge_ids) and wallet_id<>all(v_wallet_ids);
 update public.wallet_ledger set match_id=null where match_id=any(v_match_ids) and wallet_id<>all(v_wallet_ids);
 delete from public.spectator_score_readings where session_id=any(v_session_ids);
 delete from public.spectator_verifications where session_id=any(v_session_ids) or winner_id=p_target_id;
 delete from public.spectator_match_results where winner_id=p_target_id or match_id=any(v_match_ids);
 delete from public.spectator_evidence where player_id=p_target_id;
 delete from public.spectator_match_consents where player_id=p_target_id;
 delete from public.spectator_sessions where id=any(v_session_ids);
 delete from public.match_evidence where submission_id=any(v_match_submission_ids) or uploaded_by=p_target_id;
 delete from public.match_result_submissions where id=any(v_match_submission_ids);

 delete from public.team_match_evidence where submission_id=any(v_submission_ids) or uploaded_by=p_target_id;
 delete from public.team_match_result_submissions where id=any(v_submission_ids);
 delete from public.team_match_players where player_id=p_target_id or team_match_id=any(v_team_match_ids);
 delete from public.team_matches where id=any(v_team_match_ids);
 delete from public.team_challenge_invitations where invited_by=p_target_id or invited_player_id=p_target_id or challenge_id=any(v_team_challenge_ids);
 delete from public.team_challenge_members where player_id=p_target_id or challenge_id=any(v_team_challenge_ids);
 delete from public.team_challenges where id=any(v_team_challenge_ids);

 delete from public.arena_challenge_reservations where player_id=p_target_id;
 delete from public.arena_public_challenges where created_by=p_target_id or player_one_id=p_target_id or player_two_id=p_target_id or invited_player_id=p_target_id or match_id=any(v_match_ids);
 delete from public.dls_challenges where created_by=p_target_id or opponent_id=p_target_id or match_id=any(v_match_ids);
 delete from public.arena_matches where id=any(v_match_ids);
 delete from public.arena_private_messages where sender_id=p_target_id or conversation_id in(select id from public.arena_private_conversations where player_low_id=p_target_id or player_high_id=p_target_id);
 delete from public.arena_private_conversations where player_low_id=p_target_id or player_high_id=p_target_id;
 delete from public.arena_world_message_reactions where user_id=p_target_id;
 delete from public.arena_world_messages where sender_id=p_target_id;
 delete from public.arena_profile_reactions where user_id=p_target_id;
 delete from public.player_friend_requests where sender_id=p_target_id or recipient_id=p_target_id;
 delete from public.player_friendships where player_low_id=p_target_id or player_high_id=p_target_id;
 delete from public.player_follows where follower_id=p_target_id or following_id=p_target_id;
 delete from public.player_notifications where recipient_id=p_target_id or sender_id=p_target_id;
 delete from public.player_profile_visits where visitor_id=p_target_id or profile_id=p_target_id;
 delete from public.player_presence where user_id=p_target_id;
 delete from public.player_privacy_settings where user_id=p_target_id;
 delete from public.player_account_status where user_id=p_target_id or frozen_by=p_target_id;
 delete from public.player_appeals where user_id=p_target_id or reviewed_by=p_target_id;
 delete from public.arena_announcements where created_by=p_target_id;
 delete from public.arena_tournament_entries where player_id=p_target_id or tournament_id=any(v_tournament_ids);
 delete from public.arena_tournaments where id=any(v_tournament_ids);
 delete from public.arena_match_room_details where published_by=p_target_id;
 delete from public.vip_memberships where user_id=p_target_id or approved_by=p_target_id;
 delete from public.vip_membership_settings where updated_by=p_target_id;
 delete from public.simulator_coin_ledger where actor_id=p_target_id;

 if p_delete_financial_records then
  delete from public.wallet_ledger where wallet_id=any(v_wallet_ids);
  delete from public.manual_deposit_requests where user_id=p_target_id or reviewed_by=p_target_id;
  delete from public.real_wallet_ledger where wallet_id=any(v_real_wallet_ids);
  delete from public.real_wallet_withdrawals where user_id=p_target_id;
  delete from public.paystack_deposits where user_id=p_target_id;
  delete from public.paystack_dedicated_accounts where user_id=p_target_id;
  delete from public.vip_membership_payment_requests where user_id=p_target_id or reviewed_by=p_target_id;
  delete from public.wallet_accounts where user_id=p_target_id;
  delete from public.real_wallet_accounts where user_id=p_target_id;
 end if;

 insert into public.admin_activity_logs(admin_user_id,action,target_type,target_id,details) values(p_actor_id,'PLAYER_ACCOUNT_DELETED','player',p_target_id::text,jsonb_build_object('player_id',v_player_id,'reason',btrim(p_reason),'financial_records_deleted',p_delete_financial_records,'paystack_webhook_audit_retained',true));
 return jsonb_build_object('success',true,'player_id',v_player_id,'financial_records_deleted',p_delete_financial_records,'paystack_webhook_audit_retained',true);
end; $function$

revoke all on function public.admin_delete_player_data(uuid,uuid,text,boolean) from public,anon,authenticated;
grant execute on function public.admin_delete_player_data(uuid,uuid,text,boolean) to service_role;
