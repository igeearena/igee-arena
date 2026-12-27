DO $$
DECLARE
  fn regprocedure;
  def text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'public.create_public_challenge(text,numeric,text,text)'::regprocedure,
    'public.create_public_challenge(text,numeric,text,text,uuid)'::regprocedure,
    'public.join_public_challenge(text,numeric)'::regprocedure
  ]
  LOOP
    def := pg_get_functiondef(fn);
    def := replace(def, '20000', '500');
    EXECUTE def;
  END LOOP;
END $$;

REVOKE ALL ON FUNCTION public.create_public_challenge(text,numeric,text,text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.create_public_challenge(text,numeric,text,text,uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.join_public_challenge(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.join_public_challenge(text,numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_public_challenge(text,numeric,text,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_public_challenge(text,numeric,text,text,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.join_public_challenge(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.join_public_challenge(text,numeric) TO authenticated;
