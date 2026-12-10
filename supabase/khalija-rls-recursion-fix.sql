-- Khalija: break the circular RLS dependency between businesses and members.
-- RLS remains enabled on every table. These narrowly-scoped SECURITY DEFINER
-- helpers read membership/ownership without recursively invoking the caller's RLS policies.

create or replace function public.khalija_is_business_member(p_business_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select exists (
    select 1
    from public.khalija_business_members m
    where m.business_id = p_business_id
      and m.user_id = (select auth.uid())
  );
$$;

create or replace function public.khalija_is_business_owner(p_business_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select exists (
    select 1
    from public.khalija_businesses b
    where b.id = p_business_id
      and b.owner_user_id = (select auth.uid())
  );
$$;

revoke all on function public.khalija_is_business_member(uuid) from public;
revoke all on function public.khalija_is_business_owner(uuid) from public;
grant execute on function public.khalija_is_business_member(uuid) to anon, authenticated;
grant execute on function public.khalija_is_business_owner(uuid) to authenticated;

-- Replace only the policies involved in the circular lookup.
drop policy if exists khalija_businesses_public_read on public.khalija_businesses;
create policy khalija_businesses_public_read
on public.khalija_businesses
for select
to anon, authenticated
using (
  status = 'approved'
  or owner_user_id = (select auth.uid())
  or (select public.khalija_is_business_member(id))
);

drop policy if exists khalija_members_read on public.khalija_business_members;
create policy khalija_members_read
on public.khalija_business_members
for select
to authenticated
using (
  user_id = (select auth.uid())
  or (select public.khalija_is_business_owner(business_id))
);

drop policy if exists khalija_members_owner_manage on public.khalija_business_members;
create policy khalija_members_owner_manage
on public.khalija_business_members
for all
to authenticated
using ((select public.khalija_is_business_owner(business_id)))
with check ((select public.khalija_is_business_owner(business_id)));

-- Explicitly preserve RLS; do not disable it.
alter table public.khalija_businesses enable row level security;
alter table public.khalija_business_members enable row level security;
