-- Include legacy DLS admin-settlement fees in both admin revenue summaries.
-- DLS review settlement writes to arena_simulator_treasury_ledger, while newer
-- platform/team settlements write to platform_treasury_ledger. Keep one source
-- row per match if both ledgers ever contain the same arena match.

CREATE OR REPLACE FUNCTION public.admin_service_fee_analytics(
  p_period_start timestamptz DEFAULT NULL,
  p_period_end timestamptz DEFAULT NULL,
  p_month_start date DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$
declare
  v_today_start timestamptz := date_trunc('day', now() at time zone 'Africa/Lagos') at time zone 'Africa/Lagos';
  v_period_end timestamptz := coalesce(p_period_end, now());
  v_period_start timestamptz := coalesce(p_period_start, now() - interval '1 hour');
  v_month_start timestamptz;
  v_month_end timestamptz;
  v_result jsonb;
begin
  if (select auth.uid()) is null or not public.has_admin_role(array['super_admin','admin','finance']::text[]) then
    raise exception 'Administrator access required';
  end if;
  if p_period_start is not null and p_period_end is not null and p_period_start > p_period_end then
    raise exception 'Invalid reporting period';
  end if;
  if p_month_start is not null then
    v_month_start := p_month_start::timestamp at time zone 'Africa/Lagos';
    v_month_end := (p_month_start + interval '1 month')::timestamp at time zone 'Africa/Lagos';
  end if;

  with fee_entries as (
    select l.amount, 'NGN'::text as currency, l.created_at, l.match_id as source_match_id
    from public.arena_simulator_treasury_ledger l
    where l.reference_key like 'admin-dls-platform-fee:%'
    union all
    select l.amount, a.currency, l.created_at, l.arena_match_id as source_match_id
    from public.platform_treasury_ledger l
    join public.platform_treasury_accounts a on a.id=l.treasury_account_id
    where l.transaction_type='platform_fee'
      and not exists (
        select 1 from public.arena_simulator_treasury_ledger old_fee
        where old_fee.match_id=l.arena_match_id
          and old_fee.reference_key like 'admin-dls-platform-fee:%'
      )
  )
  select jsonb_build_object(
    'today', coalesce((select jsonb_object_agg(currency,total) from (
      select currency,sum(amount) total from fee_entries
      where created_at >= v_today_start and created_at < now() group by currency
    ) q), '{}'::jsonb),
    'lifetime', coalesce((select jsonb_object_agg(currency,total) from (
      select currency,sum(amount) total from fee_entries group by currency
    ) q), '{}'::jsonb),
    'period', coalesce((select jsonb_object_agg(currency,total) from (
      select currency,sum(amount) total from fee_entries
      where created_at >= v_period_start and created_at < v_period_end group by currency
    ) q), '{}'::jsonb),
    'month', coalesce((select jsonb_object_agg(currency,total) from (
      select currency,sum(amount) total from fee_entries
      where v_month_start is not null and created_at >= v_month_start and created_at < v_month_end
      group by currency
    ) q), '{}'::jsonb),
    'period_entries', (select count(*) from fee_entries where created_at >= v_period_start and created_at < v_period_end)
  ) into v_result;
  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.get_admin_dashboard_metrics()
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_result jsonb;
begin
  if auth.uid() is null or not public.has_admin_role(array['super_admin','admin']) then
    raise exception 'Administrator access required';
  end if;
  select jsonb_build_object(
    'registered_players',(select count(*) from public.profiles),
    'active_players',(select count(*) from public.profiles p
      left join public.player_account_status s on s.user_id=p.id
      where coalesce(s.status,'active')='active'),
    'frozen_players',(select count(*) from public.profiles p
      join public.player_account_status s on s.user_id=p.id where s.status='frozen'),
    'countries',(select coalesce(jsonb_agg(jsonb_build_object(
      'country_code',country_code,'country_name',coalesce(nullif(country_name,''),nullif(country_code,''),'Country not set'),'players',players
    ) order by players desc),'[]'::jsonb)
      from (select country_code,country_name,count(*)::int as players from public.profiles group by country_code,country_name) c),
    'wallet_balances',(select coalesce(jsonb_agg(jsonb_build_object(
      'currency',currency,'available',available,'reserved',reserved,'total',available+reserved
    ) order by currency),'[]'::jsonb)
      from (select currency,coalesce(sum(available_balance),0) available,coalesce(sum(reserved_balance),0) reserved
        from public.wallet_accounts group by currency) w),
    'successful_deposits',(select coalesce(jsonb_agg(jsonb_build_object(
      'currency',currency,'amount',amount,'records',records
    ) order by currency),'[]'::jsonb)
      from (select currency,sum(amount_kobo)::numeric/100 amount,count(*)::int records
        from public.paystack_deposits where deposit_status='successful' group by currency) d),
    'pending_deposits',(select coalesce(jsonb_agg(jsonb_build_object(
      'currency',currency,'amount',amount,'records',records
    ) order by currency),'[]'::jsonb)
      from (select currency,sum(amount_kobo)::numeric/100 amount,count(*)::int records
        from public.paystack_deposits where deposit_status='pending' group by currency) d),
    'treasury_balances',(select coalesce(jsonb_agg(jsonb_build_object(
      'currency',currency,'balance',balance
    ) order by currency),'[]'::jsonb) from public.platform_treasury_accounts),
    'platform_fees',(with fee_entries as (
      select l.amount,'NGN'::text currency
      from public.arena_simulator_treasury_ledger l
      where l.reference_key like 'admin-dls-platform-fee:%'
      union all
      select l.amount,a.currency
      from public.platform_treasury_ledger l
      join public.platform_treasury_accounts a on a.id=l.treasury_account_id
      where l.transaction_type='platform_fee'
        and not exists (
          select 1 from public.arena_simulator_treasury_ledger old_fee
          where old_fee.match_id=l.arena_match_id
            and old_fee.reference_key like 'admin-dls-platform-fee:%'
        )
    ) select coalesce(jsonb_agg(jsonb_build_object('currency',currency,'amount',amount) order by currency),'[]'::jsonb)
      from (select currency,sum(amount) amount from fee_entries group by currency) f),
    'active_matches',(select count(*) from public.arena_matches where match_status not in ('completed','cancelled','settled')),
    'country_attribution_ready',(select count(*)>0 from public.profiles
      where nullif(country_code,'') is not null or nullif(country_name,'') is not null),
    'player_growth',(select coalesce(jsonb_agg(jsonb_build_object('day',d::date,'registrations',registrations) order by d),'[]'::jsonb)
      from (select gs.d,count(p.id)::int registrations from generate_series(current_date-29,current_date,interval '1 day') gs(d)
        left join public.profiles p on p.created_at::date=gs.d::date group by gs.d) g)
  ) into v_result;
  return v_result;
end;
$function$;
