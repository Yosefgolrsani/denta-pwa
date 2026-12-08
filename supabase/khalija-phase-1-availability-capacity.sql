-- Khalija Denta: capacity management foundation
-- Safe additive migration. Existing rows are preserved; RLS remains enabled.
-- Run this in Supabase SQL Editor after the business-core migration.

alter table public.khalija_availability
  add column if not exists capacity_total integer not null default 1;

alter table public.khalija_availability
  add column if not exists capacity_booked integer not null default 0;

alter table public.khalija_availability
  add column if not exists capacity_remaining integer
  generated always as (capacity_total - capacity_booked) stored;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'khalija_availability_capacity_total_check'
      and conrelid = 'public.khalija_availability'::regclass
  ) then
    alter table public.khalija_availability
      add constraint khalija_availability_capacity_total_check
      check (capacity_total between 1 and 1000);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'khalija_availability_capacity_booked_check'
      and conrelid = 'public.khalija_availability'::regclass
  ) then
    alter table public.khalija_availability
      add constraint khalija_availability_capacity_booked_check
      check (capacity_booked between 0 and capacity_total);
  end if;
end $$;

create index if not exists khalija_availability_open_capacity_idx
  on public.khalija_availability (business_id, starts_at)
  where status = 'open' and capacity_booked < capacity_total;

comment on column public.khalija_availability.capacity_total is
  'Maximum number of customers that can reserve this availability slot.';
comment on column public.khalija_availability.capacity_booked is
  'Number of confirmed reservations; must never exceed capacity_total.';
comment on column public.khalija_availability.capacity_remaining is
  'Generated remaining capacity; calculated by the database.';
