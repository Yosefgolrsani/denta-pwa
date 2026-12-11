-- Khalija privacy-conscious anonymous page analytics.
-- Run manually in Supabase SQL Editor only after reviewing the migration.
-- RLS remains ENABLED. No IP address, raw user-agent, name, phone, or form content is stored.

CREATE TABLE IF NOT EXISTS public.khalija_page_views (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  visitor_id uuid NOT NULL,
  page_path text NOT NULL CHECK (page_path LIKE '/%' AND length(page_path) <= 180),
  device_type text NOT NULL CHECK (device_type IN ('mobile','desktop','tablet','other')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS khalija_page_views_created_at_idx
  ON public.khalija_page_views(created_at DESC);
CREATE INDEX IF NOT EXISTS khalija_page_views_visitor_created_idx
  ON public.khalija_page_views(visitor_id, created_at DESC);

ALTER TABLE public.khalija_page_views ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.khalija_page_views FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.khalija_page_views_id_seq FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.khalija_track_page_view(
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
  IF p_visitor_id IS NULL
     OR p_page_path IS NULL
     OR p_page_path !~ '^/[A-Za-z0-9_./-]{0,179}$'
     OR p_page_path LIKE '/api/%'
     OR p_page_path ~ '^/(admin|super-admin|panel|login|register)(/|$)'
     OR p_device_type NOT IN ('mobile','desktop','tablet','other') THEN
    RETURN false;
  END IF;

  INSERT INTO public.khalija_page_views(visitor_id, page_path, device_type)
  VALUES (p_visitor_id, p_page_path, p_device_type);

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.khalija_track_page_view(uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.khalija_track_page_view(uuid,text,text) TO anon, authenticated;
