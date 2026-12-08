-- Khalija Denta: secure owner profile updates
-- Safe, additive migration. Does not delete or alter legacy Denta data.
-- RLS remains enabled. Owners can edit profile fields, but cannot update
-- status, is_verified, owner_user_id, or system timestamps through the API.

alter table public.khalija_businesses enable row level security;

drop policy if exists khalija_businesses_owner_update on public.khalija_businesses;

create policy khalija_businesses_owner_update
on public.khalija_businesses
for update
to authenticated
using (owner_user_id = (select auth.uid()))
with check (owner_user_id = (select auth.uid()));

-- Remove broad table-level UPDATE grants, then allow only editable profile columns.
revoke update on table public.khalija_businesses from anon, authenticated;

-- Also remove any previously granted column-level access to protected fields.
revoke update (owner_user_id, status, is_verified, created_at, updated_at)
on public.khalija_businesses from anon, authenticated;

grant update (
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
  cover_url
)
on public.khalija_businesses to authenticated;
