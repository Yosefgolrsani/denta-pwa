-- Khalija staff privacy hardening phase 8
-- Staff can see operational booking details only; customer identity and contact data
-- remain restricted to the business owner and manager. RLS stays enabled.

drop policy if exists khalija_bookings_manager_read on public.khalija_bookings;
create policy khalija_bookings_manager_read
on public.khalija_bookings
for select
to authenticated
using (
  (select public.khalija_is_business_owner(business_id))
  or exists (
    select 1
    from public.khalija_business_members m
    where m.business_id = khalija_bookings.business_id
      and m.user_id = (select auth.uid())
      and m.role = 'manager'
  )
);

create or replace function public.khalija_staff_list_booking_schedule(
  p_business_id uuid,
  p_limit integer default 50,
  p_offset integer default 0
)
returns table (
  booking_id uuid,
  service_title text,
  starts_at timestamptz,
  ends_at timestamptz,
  booking_status text,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    bk.id,
    coalesce(s.title, 'خدمت ثبت‌شده'),
    a.starts_at,
    a.ends_at,
    bk.status,
    bk.created_at
  from public.khalija_bookings bk
  join public.khalija_availability a
    on a.id = bk.availability_id
  left join public.khalija_services s
    on s.id = bk.service_id
  where bk.business_id = p_business_id
    and exists (
      select 1
      from public.khalija_business_members m
      where m.business_id = bk.business_id
        and m.user_id = (select auth.uid())
        and m.role = 'staff'
    )
    and p_business_id is not null
    and p_limit between 1 and 100
    and p_offset >= 0
  order by bk.created_at desc, bk.id
  limit p_limit
  offset p_offset;
$$;

revoke all on function public.khalija_staff_list_booking_schedule(uuid, integer, integer) from public;
revoke all on function public.khalija_staff_list_booking_schedule(uuid, integer, integer) from anon;
grant execute on function public.khalija_staff_list_booking_schedule(uuid, integer, integer) to authenticated;

alter table public.khalija_bookings enable row level security;
