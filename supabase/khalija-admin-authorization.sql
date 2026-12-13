-- Khalija administrator authorization and business queue
-- Install only in the dedicated Khalija Supabase project.
-- Admin identities are stored server-side; user-editable metadata is never trusted.
-- RLS remains enabled and no existing business or user data is changed.

create table if not exists public.khalija_admins (
  user_id uuid primary key references auth.users(id) on delete restrict,
  created_at timestamptz not null default now()
);

alter table public.khalija_admins enable row level security;
revoke all on table public.khalija_admins from public, anon, authenticated;
grant all on table public.khalija_admins to postgres, service_role;

create or replace function public.khalija_is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.khalija_admins a
    where a.user_id = (select auth.uid())
  );
$$;

revoke all on function public.khalija_is_admin() from public, anon;
grant execute on function public.khalija_is_admin() to authenticated, service_role;

-- One-time bootstrap: call from the Supabase SQL Editor with the verified
-- Auth user UUID of the first platform administrator. Never expose this RPC
-- to anon/authenticated clients.
create or replace function public.khalija_bootstrap_admin(p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_user_id is null or not exists (
    select 1 from auth.users u where u.id = p_user_id
  ) then
    raise exception 'شناسه کاربر معتبر نیست';
  end if;

  insert into public.khalija_admins(user_id)
  values (p_user_id)
  on conflict (user_id) do nothing;

  return true;
end;
$$;

revoke all on function public.khalija_bootstrap_admin(uuid) from public, anon, authenticated;
grant execute on function public.khalija_bootstrap_admin(uuid) to postgres, service_role;

create or replace function public.khalija_admin_list_businesses(
  p_status text default null,
  p_limit integer default 100,
  p_offset integer default 0
)
returns table (
  id uuid,
  name text,
  owner_name text,
  phone text,
  province text,
  city text,
  status text,
  created_at timestamptz,
  owner_user_id uuid
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.khalija_is_admin() then
    raise exception 'اجازه دسترسی ندارید';
  end if;

  if p_status is not null and p_status not in ('pending','approved','rejected','suspended') then
    raise exception 'فیلتر وضعیت معتبر نیست';
  end if;

  return query
    select b.id, b.name, b.owner_name, b.phone, b.province, b.city,
           b.status, b.created_at, b.owner_user_id
    from public.khalija_businesses b
    where p_status is null or b.status = p_status
    order by b.created_at desc
    limit greatest(1, least(coalesce(p_limit,100),200))
    offset greatest(coalesce(p_offset,0),0);
end;
$$;

revoke all on function public.khalija_admin_list_businesses(text,integer,integer) from public, anon;
grant execute on function public.khalija_admin_list_businesses(text,integer,integer) to authenticated;

comment on table public.khalija_admins is
  'Private server-managed allowlist of Khalija platform administrators.';
comment on function public.khalija_bootstrap_admin(uuid) is
  'One-time privileged bootstrap helper; callable only by postgres/service_role.';
