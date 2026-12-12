-- Canonical paired-device AI result for one 1v1 match.
-- This table stores the single authoritative comparison of both player sessions.
-- It does not itself move wallet funds; settlement must be a separate atomic backend operation.

create table if not exists public.spectator_match_results (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null unique references public.arena_matches(id) on delete restrict,
  player_one_session_id uuid not null unique references public.spectator_sessions(id) on delete restrict,
  player_two_session_id uuid not null unique references public.spectator_sessions(id) on delete restrict,
  final_score_player_one integer,
  final_score_player_two integer,
  winner_id uuid,
  verification_status text not null default 'collecting'
    check (verification_status in ('collecting','comparing','verified','review_required','rejected')),
  player_one_readings_count integer not null default 0 check (player_one_readings_count >= 0),
  player_two_readings_count integer not null default 0 check (player_two_readings_count >= 0),
  score_agreement boolean,
  confidence numeric(5,4) check (confidence is null or (confidence >= 0 and confidence <= 1)),
  model_version text,
  decision_reason text,
  evidence_manifest jsonb not null default '{}'::jsonb,
  verified_at timestamptz,
  settlement_status text not null default 'not_eligible'
    check (settlement_status in ('not_eligible','pending','held','settled')),
  settlement_reference text,
  settled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint spectator_match_result_distinct_sessions
    check (player_one_session_id <> player_two_session_id),
  constraint spectator_match_result_nonnegative_scores
    check (
      (final_score_player_one is null or final_score_player_one >= 0)
      and (final_score_player_two is null or final_score_player_two >= 0)
    ),
  constraint spectator_match_result_verified_complete
    check (
      verification_status <> 'verified'
      or (
        final_score_player_one is not null
        and final_score_player_two is not null
        and winner_id is not null
        and score_agreement is true
        and confidence is not null
        and verified_at is not null
      )
    ),
  constraint spectator_match_result_settlement_guard
    check (
      settlement_status <> 'settled'
      or (verification_status = 'verified' and settled_at is not null and settlement_reference is not null)
    )
);

alter table public.spectator_match_results enable row level security;
revoke all on table public.spectator_match_results from anon, authenticated;
grant all on table public.spectator_match_results to service_role;

create index if not exists idx_spectator_match_results_status_created
  on public.spectator_match_results (verification_status, created_at desc);

comment on table public.spectator_match_results is
  'Canonical match-level AI result combining both participant capture sessions. Service-side only; not a payout trigger by itself.';
