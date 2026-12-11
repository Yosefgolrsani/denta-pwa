-- Khalija privacy hardening phase 9
-- Keep business ownership identifiers private while preserving public search.
-- RLS remains enabled. This migration is for the dedicated Khalija database only.
-- Do not run against the shared Denta Supabase project.

-- Table-level SELECT would expose owner_user_id on every approved public business row.
-- Replace it with an explicit allowlist of columns required by public search and manager UI.
revoke select on table public.khalija_businesses from public, anon, authenticated;

grant select (
  id,
  name,
  slug,
  category_id,
  province,
  city,
  neighborhood,
  address,
  phone,
  description,
  logo_url,
  cover_url,
  status,
  is_verified,
  created_at,
  updated_at,
  owner_name,
  location_lat,
  location_lng
) on table public.khalija_businesses to anon, authenticated;

-- Keep row-level filtering in force; approved businesses remain the only public rows.
alter table public.khalija_businesses enable row level security;
