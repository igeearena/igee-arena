-- Enforce one player account per international phone number.
-- Normalize punctuation and spacing so formatting cannot bypass uniqueness.
CREATE UNIQUE INDEX IF NOT EXISTS profiles_phone_digits_unique
ON public.profiles ((pg_catalog.regexp_replace(phone, '[^0-9]', '', 'g')))
WHERE phone IS NOT NULL AND btrim(phone) <> '';

CREATE OR REPLACE FUNCTION public.is_player_phone_registered(p_phone text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.phone IS NOT NULL
      AND pg_catalog.regexp_replace(p.phone, '[^0-9]', '', 'g')
          = pg_catalog.regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g')
      AND pg_catalog.regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') <> ''
  );
$$;

REVOKE ALL ON FUNCTION public.is_player_phone_registered(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_player_phone_registered(text) TO anon, authenticated;

-- Do not silently replace duplicate phone numbers with NULL.
-- The unique index rejects duplicate numbers, including simultaneous signups.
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
