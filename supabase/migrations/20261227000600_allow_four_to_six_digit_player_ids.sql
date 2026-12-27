ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_player_id_six_digits;

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_player_id_six_digits
  CHECK (player_id ~ '^[0-9]{4,6}$');
