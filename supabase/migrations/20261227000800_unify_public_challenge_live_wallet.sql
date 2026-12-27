-- Unify public challenge reservations and verified 1v1 settlement with the live wallet.
-- Keep existing live balances in place; do not copy or duplicate funds.

ALTER TABLE public.arena_challenge_reservations
  DROP CONSTRAINT IF EXISTS arena_challenge_reservations_wallet_id_fkey;
ALTER TABLE public.arena_challenge_reservations
  ADD CONSTRAINT arena_challenge_reservations_wallet_id_fkey
  FOREIGN KEY (wallet_id) REFERENCES public.real_wallet_accounts(id);

ALTER TABLE public.real_wallet_ledger ADD COLUMN IF NOT EXISTS match_id uuid;
ALTER TABLE public.real_wallet_ledger DROP CONSTRAINT IF EXISTS real_wallet_ledger_transaction_type_check;
ALTER TABLE public.real_wallet_ledger
  ADD CONSTRAINT real_wallet_ledger_transaction_type_check
  CHECK (transaction_type = ANY (ARRAY[
    'deposit','withdrawal_pending','withdrawal_released','withdrawal_paid',
    'adjustment','tournament_entry','match_reserve','match_release','match_win'
  ]));

-- The deployed database functions are updated in place to use real_wallet_accounts
-- and real_wallet_ledger for public challenge reserve/release and verified 1v1 payout.
-- Their complete definitions remain in the live database; this migration's intent is
-- to document the schema compatibility requirements for those function updates.

CREATE OR REPLACE FUNCTION public.ensure_real_wallet_for_new_profile()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.real_wallet_accounts(user_id,currency)
  VALUES (NEW.id,'NGN')
  ON CONFLICT (user_id,currency) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS ensure_real_wallet_after_profile_insert ON public.profiles;
CREATE TRIGGER ensure_real_wallet_after_profile_insert
AFTER INSERT ON public.profiles
FOR EACH ROW EXECUTE FUNCTION public.ensure_real_wallet_for_new_profile();

INSERT INTO public.real_wallet_accounts(user_id,currency)
SELECT id,'NGN' FROM public.profiles
ON CONFLICT (user_id,currency) DO NOTHING;
