-- Khalija: enforce one business per account and prevent reusing a verified phone across owners.
-- Existing business rows are preserved; this migration does not delete or reject them.
-- RLS remains enabled. New registrations must go through the SECURITY DEFINER RPC.

CREATE OR REPLACE FUNCTION public.khalija_register_business(
  p_name text,
  p_slug text,
  p_category_slug text,
  p_province text,
  p_city text,
  p_neighborhood text,
  p_address text,
  p_owner_name text,
  p_phone text,
  p_services text[] DEFAULT '{}',
  p_description text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_auth_phone text;
  v_phone_confirmed_at timestamptz;
  v_category_id uuid;
  v_business_id uuid;
  v_service text;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'برای ثبت کسب‌وکار ابتدا وارد حساب شو.' USING ERRCODE = '28000';
  END IF;

  -- Serialize registration attempts for the same account, including simultaneous requests.
  PERFORM pg_advisory_xact_lock(hashtextextended(v_user_id::text, 0));

  IF EXISTS (
    SELECT 1
    FROM public.khalija_businesses b
    WHERE b.owner_user_id = v_user_id
  ) OR EXISTS (
    SELECT 1
    FROM public.khalija_business_members m
    WHERE m.user_id = v_user_id AND m.role = 'manager'
  ) THEN
    RAISE EXCEPTION 'این حساب قبلاً یک کسب‌وکار ثبت کرده است. هر حساب فقط مجاز به ثبت یک کسب‌وکار است.'
      USING ERRCODE = '23505';
  END IF;

  SELECT u.phone, u.phone_confirmed_at
    INTO v_auth_phone, v_phone_confirmed_at
  FROM auth.users u
  WHERE u.id = v_user_id;

  IF v_auth_phone IS NULL OR v_phone_confirmed_at IS NULL THEN
    RAISE EXCEPTION 'شماره موبایل حساب هنوز تأیید نشده است.' USING ERRCODE = '28000';
  END IF;

  IF p_phone IS DISTINCT FROM v_auth_phone THEN
    RAISE EXCEPTION 'شماره ثبت‌شده با شماره تأییدشده حساب یکسان نیست.' USING ERRCODE = '22023';
  END IF;

  -- Serialize by verified phone as well as account, then prevent reusing a phone
  -- already attached to another Khalija business owner.
  PERFORM pg_advisory_xact_lock(
    hashtextextended(regexp_replace(v_auth_phone, '[^0-9]', '', 'g'), 1)
  );

  IF EXISTS (
    SELECT 1
    FROM public.khalija_businesses b
    WHERE regexp_replace(COALESCE(b.phone, ''), '[^0-9]', '', 'g')
          = regexp_replace(v_auth_phone, '[^0-9]', '', 'g')
      AND b.owner_user_id <> v_user_id
  ) THEN
    RAISE EXCEPTION 'این شماره موبایل قبلاً برای کسب‌وکار دیگری ثبت شده است.'
      USING ERRCODE = '23505';
  END IF;

  IF NULLIF(trim(p_name), '') IS NULL
     OR NULLIF(trim(p_slug), '') IS NULL
     OR NULLIF(trim(p_province), '') IS NULL
     OR NULLIF(trim(p_city), '') IS NULL
     OR NULLIF(trim(p_owner_name), '') IS NULL THEN
    RAISE EXCEPTION 'لطفاً همه فیلدهای ضروری را تکمیل کن.' USING ERRCODE = '22023';
  END IF;

  SELECT c.id INTO v_category_id
  FROM public.khalija_categories c
  WHERE c.slug = p_category_slug AND c.is_active = true
  LIMIT 1;

  IF v_category_id IS NULL THEN
    RAISE EXCEPTION 'دسته‌بندی انتخاب‌شده معتبر نیست.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.khalija_businesses (
    owner_user_id, owner_name, name, slug, category_id,
    province, city, neighborhood, address, phone, description,
    status, is_verified
  ) VALUES (
    v_user_id, trim(p_owner_name), trim(p_name), trim(p_slug), v_category_id,
    trim(p_province), trim(p_city), NULLIF(trim(COALESCE(p_neighborhood, '')), ''),
    NULLIF(trim(COALESCE(p_address, '')), ''), v_auth_phone,
    NULLIF(trim(COALESCE(p_description, '')), ''),
    'pending', false
  )
  RETURNING id INTO v_business_id;

  IF COALESCE(array_length(p_services, 1), 0) > 0 THEN
    FOREACH v_service IN ARRAY p_services LOOP
      IF NULLIF(trim(v_service), '') IS NOT NULL THEN
        INSERT INTO public.khalija_services (business_id, title, is_active)
        VALUES (v_business_id, trim(v_service), true);
      END IF;
    END LOOP;
  END IF;

  RETURN v_business_id;
END;
$$;

REVOKE ALL ON FUNCTION public.khalija_register_business(text,text,text,text,text,text,text,text,text,text[],text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.khalija_register_business(text,text,text,text,text,text,text,text,text,text[],text) TO authenticated;

-- Prevent bypassing the registration RPC with a direct table INSERT.
REVOKE INSERT ON TABLE public.khalija_businesses FROM anon, authenticated;

-- Keep row-level security enabled.
ALTER TABLE public.khalija_businesses ENABLE ROW LEVEL SECURITY;
