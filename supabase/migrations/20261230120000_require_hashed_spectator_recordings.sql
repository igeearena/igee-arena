-- Require both participants' original uploaded recordings to have a server-computed SHA-256
-- before a paired spectator result can become verified or settled.
create or replace function public.guard_spectator_result_recording_integrity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_one_count integer := 0;
  v_two_count integer := 0;
begin
  if new.verification_status = 'verified' or new.settlement_status = 'settled' then
    select count(*) into v_one_count
    from public.spectator_evidence e
    join public.spectator_sessions s on s.id = e.session_id
    where e.session_id = new.player_one_session_id
      and e.player_id = s.player_id
      and s.player_id is not null
      and e.bucket_id = 'spectator-recordings'
      and e.evidence_type = 'screen_recording'
      and e.file_size_bytes > 0
      and e.sha256 ~ '^[0-9a-f]{64}$'
      and (e.expires_at is null or e.expires_at > now());

    select count(*) into v_two_count
    from public.spectator_evidence e
    join public.spectator_sessions s on s.id = e.session_id
    where e.session_id = new.player_two_session_id
      and e.player_id = s.player_id
      and s.player_id is not null
      and e.bucket_id = 'spectator-recordings'
      and e.evidence_type = 'screen_recording'
      and e.file_size_bytes > 0
      and e.sha256 ~ '^[0-9a-f]{64}$'
      and (e.expires_at is null or e.expires_at > now());

    if v_one_count < 1 or v_two_count < 1 then
      raise exception 'Both players must have uploaded original recordings with server-verified SHA-256 integrity hashes before automatic verification or settlement.';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.guard_spectator_result_recording_integrity() from public, anon, authenticated;

drop trigger if exists trg_guard_spectator_result_recording_integrity on public.spectator_match_results;
create trigger trg_guard_spectator_result_recording_integrity
before insert or update on public.spectator_match_results
for each row
execute function public.guard_spectator_result_recording_integrity();

comment on function public.guard_spectator_result_recording_integrity() is
'Blocks verified/settled spectator results unless both paired sessions have stored screen recordings whose SHA-256 hashes were computed by the trusted ingest Edge Function.';
