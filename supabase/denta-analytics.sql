-- Denta analytics: privacy-conscious page views and super-admin aggregates.
-- Run once in Supabase SQL Editor. RLS stays ENABLED. No IP addresses or raw user agents are stored.

CREATE TABLE IF NOT EXISTS public.denta_page_views (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  visitor_id uuid NOT NULL,
  page_path text NOT NULL CHECK (page_path LIKE '/%' AND length(page_path) <= 180),
  device_type text NOT NULL CHECK (device_type IN ('mobile','desktop','tablet','other')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS denta_page_views_created_at_idx ON public.denta_page_views(created_at DESC);
CREATE INDEX IF NOT EXISTS denta_page_views_visitor_created_idx ON public.denta_page_views(visitor_id, created_at DESC);
ALTER TABLE public.denta_page_views ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.denta_page_views FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.denta_page_views_id_seq FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.denta_track_page_view(
  p_visitor_id uuid,
  p_page_path text,
  p_device_type text DEFAULT 'other'
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_visitor_id IS NULL OR p_page_path IS NULL
     OR p_page_path !~ '^/[A-Za-z0-9_./-]{0,179}$'
     OR p_page_path LIKE '/api/%'
     OR p_page_path IN ('/super-admin','/super-admin.html','/index.html')
     OR p_device_type NOT IN ('mobile','desktop','tablet','other') THEN
    RETURN false;
  END IF;

  INSERT INTO public.denta_page_views(visitor_id, page_path, device_type)
  VALUES (p_visitor_id, p_page_path, p_device_type);
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.denta_super_admin_analytics(p_period text DEFAULT '30d')
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_since timestamptz;
  v_pageviews bigint := 0;
  v_visitors bigint := 0;
  v_registrations bigint := 0;
  v_appointments bigint := 0;
  v_users bigint := 0;
  v_clinics bigint := 0;
  v_members bigint := 0;
  v_patients bigint := 0;
  v_payments bigint := 0;
  v_support bigint := 0;
  v_contact bigint := 0;
  v_table text;
  v_count bigint;
  v_top_pages jsonb := '[]'::jsonb;
  v_devices jsonb := '{}'::jsonb;
  v_appointment_time_column text;
BEGIN
  IF NOT public.is_denta_super_admin() THEN
    RAISE EXCEPTION 'اجازه دسترسی ندارید';
  END IF;

  v_since := CASE p_period
    WHEN 'today' THEN date_trunc('day', now())
    WHEN '7d' THEN now() - interval '7 days'
    WHEN '30d' THEN now() - interval '30 days'
    ELSE '-infinity'::timestamptz
  END;

  SELECT count(*), count(DISTINCT visitor_id)
    INTO v_pageviews, v_visitors
  FROM public.denta_page_views WHERE created_at >= v_since;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('path', page_path, 'views', views)), '[]'::jsonb)
    INTO v_top_pages
  FROM (
    SELECT page_path, count(*) AS views
    FROM public.denta_page_views
    WHERE created_at >= v_since
    GROUP BY page_path ORDER BY count(*) DESC LIMIT 8
  ) pages;

  SELECT COALESCE(jsonb_object_agg(device_type, amount), '{}'::jsonb)
    INTO v_devices
  FROM (
    SELECT device_type, count(*) AS amount
    FROM public.denta_page_views WHERE created_at >= v_since
    GROUP BY device_type
  ) devices;

  SELECT count(*) INTO v_registrations
  FROM public.clinic_registration_requests WHERE created_at >= v_since;

  SELECT count(*) INTO v_users FROM auth.users WHERE created_at >= v_since;
  SELECT count(*) INTO v_clinics FROM public.clinics WHERE created_at >= v_since;
  SELECT count(*) INTO v_members FROM public.clinic_members WHERE created_at >= v_since;
  SELECT count(*) INTO v_patients FROM public.patients WHERE created_at >= v_since;
  SELECT count(*) INTO v_payments FROM public.payments WHERE created_at >= v_since;

  -- Optional request tables are counted only when they really exist.
  FOREACH v_table IN ARRAY ARRAY['support_tickets','support_messages'] LOOP
    IF EXISTS (SELECT 1 FROM information_schema.tables
      WHERE table_schema='public' AND table_name=v_table) THEN
      IF EXISTS (SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name=v_table AND column_name='created_at') THEN
        EXECUTE format('SELECT count(*) FROM public.%I WHERE created_at >= $1',v_table)
          INTO v_count USING v_since;
      ELSE
        EXECUTE format('SELECT count(*) FROM public.%I',v_table) INTO v_count;
      END IF;
      v_support := v_support + COALESCE(v_count,0);
    END IF;
  END LOOP;

  FOREACH v_table IN ARRAY ARRAY['contact_requests','consultation_requests','contact_messages'] LOOP
    IF EXISTS (SELECT 1 FROM information_schema.tables
      WHERE table_schema='public' AND table_name=v_table) THEN
      IF EXISTS (SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name=v_table AND column_name='created_at') THEN
        EXECUTE format('SELECT count(*) FROM public.%I WHERE created_at >= $1',v_table)
          INTO v_count USING v_since;
      ELSE
        EXECUTE format('SELECT count(*) FROM public.%I',v_table) INTO v_count;
      END IF;
      v_contact := v_contact + COALESCE(v_count,0);
    END IF;
  END LOOP;

  SELECT column_name INTO v_appointment_time_column
  FROM information_schema.columns
  WHERE table_schema='public' AND table_name='appointments'
    AND column_name IN ('created_at','appointment_at')
  ORDER BY CASE column_name WHEN 'created_at' THEN 1 ELSE 2 END
  LIMIT 1;

  IF v_appointment_time_column IS NOT NULL THEN
    EXECUTE format('SELECT count(*) FROM public.appointments WHERE %I >= $1', v_appointment_time_column)
      INTO v_appointments USING v_since;
  END IF;

  RETURN jsonb_build_object(
    'period', p_period,
    'page_views', v_pageviews,
    'unique_visitors', v_visitors,
    'clinic_registration_requests', v_registrations,
    'appointments', v_appointments,
    'new_users', v_users,
    'new_clinics', v_clinics,
    'clinic_members', v_members,
    'new_patients', v_patients,
    'payments', v_payments,
    'support_requests', v_support,
    'contact_requests', v_contact,
    'top_pages', v_top_pages,
    'devices', v_devices
  );
END;
$$;

REVOKE ALL ON FUNCTION public.denta_track_page_view(uuid,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.denta_super_admin_analytics(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.denta_track_page_view(uuid,text,text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.denta_super_admin_analytics(text) TO authenticated;
