-- Khalija staff read-only access
-- Staff can view their business profile, services, capacity and bookings, but cannot write.
-- Existing manager/owner write policies remain unchanged and RLS stays enabled.

drop policy if exists khalija_bookings_manager_read on public.khalija_bookings;
create policy khalija_bookings_manager_read
on public.khalija_bookings
for select
to authenticated
using (
  (select public.khalija_is_business_owner(business_id))
  or exists (
    select 1 from public.khalija_business_members m
    where m.business_id=khalija_bookings.business_id
      and m.user_id=(select auth.uid())
      and m.role in ('manager','staff')
  )
);

drop policy if exists khalija_services_staff_read on public.khalija_services;
create policy khalija_services_staff_read
on public.khalija_services
for select
to authenticated
using (
  exists (
    select 1 from public.khalija_business_members m
    where m.business_id=khalija_services.business_id
      and m.user_id=(select auth.uid())
      and m.role='staff'
  )
);

drop policy if exists khalija_availability_staff_read on public.khalija_availability;
create policy khalija_availability_staff_read
on public.khalija_availability
for select
to authenticated
using (
  exists (
    select 1 from public.khalija_business_members m
    where m.business_id=khalija_availability.business_id
      and m.user_id=(select auth.uid())
      and m.role='staff'
  )
);

alter table public.khalija_bookings enable row level security;
alter table public.khalija_services enable row level security;
alter table public.khalija_availability enable row level security;
