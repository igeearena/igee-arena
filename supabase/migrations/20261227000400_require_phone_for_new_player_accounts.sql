-- Require a phone number for every newly created player profile.
-- Staff accounts remain exempt because they do not create player profiles.
CREATE OR REPLACE FUNCTION public.handle_new_player()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_phone text;
BEGIN
  IF coalesce(new.raw_user_meta_data->>'account_type','') = 'igee_staff' THEN
    RETURN new;
  END IF;

  v_phone := nullif(btrim(new.raw_user_meta_data->>'phone'),'');
  IF v_phone IS NULL THEN
    RAISE EXCEPTION 'A phone number is required to create an IGEE ARENA player account.';
  END IF;

  INSERT INTO public.profiles(id,full_name,phone,nickname,avatar_path)
  VALUES (
    new.id,
    coalesce(nullif(new.raw_user_meta_data->>'full_name',''),
             nullif(new.raw_user_meta_data->>'name',''),'Player'),
    v_phone,
    coalesce(nullif(new.raw_user_meta_data->>'nickname',''),'Player'),
    null
  );
  RETURN new;
END;
$function$;
