-- Khalija privacy hardening phase 9
-- Keep business ownership identifiers private while preserving public search.
-- RLS remains enabled. This migration is for the dedicated Khalija database only.
-- Do not run against the shared Denta Supabase project.

-- Table-level SELECT would expose owner_user_id on every approved public business row.
-- Replace it with an explicit allowlist of columns required by public search and manager UI.
revoke select on table public.khalija_businesses from public, anon, authenticated;
revoke select (owner_user_id, phone, address, owner_name)
  on table public.khalija_businesses from public, anon, authenticated;

grant select (
  id,
  name,
  slug,
  category_id,
  province,
  city,
  neighborhood,
  description,
  logo_url,
  cover_url,
  status,
  is_verified,
  created_at,
  updated_at,
  location_lat,
  location_lng
) on table public.khalija_businesses to anon, authenticated;

-- Private profile endpoint: owners/managers can read their own contact fields;
-- staff receive only operational business identity and location.
create or replace function public.khalija_manager_get_business_profile()
returns table (
  id uuid,
  name text,
  status text,
  is_verified boolean,
  phone text,
  province text,
  city text,
  owner_name text,
  created_at timestamptz,
  location_lat double precision,
  location_lng double precision,
  member_role text
)
language sql
stable
security definer
set search_path = ''
as $khalija_profile$
  select
    b.id,
    b.name,
    b.status,
    b.is_verified,
    case when b.owner_user_id = (select auth.uid()) or m.role = 'manager' then b.phone else null end,
    b.province,
    b.city,
    case when b.owner_user_id = (select auth.uid()) or m.role = 'manager' then b.owner_name else null end,
    b.created_at,
    b.location_lat,
    b.location_lng,
    case when b.owner_user_id = (select auth.uid()) then 'owner' else m.role end
  from public.khalija_businesses b
  left join public.khalija_business_members m
    on m.business_id = b.id and m.user_id = (select auth.uid())
  where (select auth.uid()) is not null
    and (b.owner_user_id = (select auth.uid()) or m.id is not null)
  order by (b.owner_user_id = (select auth.uid())) desc, b.created_at desc
  limit 1;
$khalija_profile$;

revoke all on function public.khalija_manager_get_business_profile() from public, anon;
grant execute on function public.khalija_manager_get_business_profile() to authenticated;

-- Keep row-level filtering in force; approved businesses remain the only public rows.
alter table public.khalija_businesses enable row level security;
