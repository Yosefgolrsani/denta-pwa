-- Khalija Phase 1: secure booking foundation.
-- Additive only: preserves businesses, services, capacities, and existing records.
-- RLS stays enabled. Public users can create a booking only through the validated RPC.
-- Managers can read their business bookings and change pending/confirmed bookings.

create table if not exists public.khalija_bookings (
  id uuid primary key default gen_random_uuid(),
  availability_id uuid not null references public.khalija_availability(id) on delete restrict,
  business_id uuid not null references public.khalija_businesses(id) on delete restrict,
  service_id uuid references public.khalija_services(id) on delete set null,
  customer_name text not null,
  customer_phone text not null,
  customer_note text,
  status text not null default 'pending'
    check (status in ('pending', 'confirmed', 'cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (char_length(customer_name) between 2 and 100),
  check (char_length(customer_phone) between 10 and 13),
  check (customer_note is null or char_length(customer_note) <= 500)
);

create index if not exists khalija_bookings_business_status_created_idx
  on public.khalija_bookings (business_id, status, created_at desc);

create index if not exists khalija_bookings_availability_idx
  on public.khalija_bookings (availability_id);

-- A capacity can have only one live booking. Cancelled bookings remain as history,
-- while the released capacity can be booked again.
create unique index if not exists khalija_bookings_one_active_per_capacity
  on public.khalija_bookings (availability_id)
  where status in ('pending', 'confirmed');

alter table public.khalija_bookings enable row level security;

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

-- No direct public writes or manager status edits. All writes use the RPCs below.
revoke all on table public.khalija_bookings from anon, authenticated;
grant select on table public.khalija_bookings to authenticated;

create or replace function public.khalija_create_booking(
  p_availability_id uuid,
  p_customer_name text,
  p_customer_phone text,
  p_customer_note text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_slot public.khalija_availability%rowtype;
  v_booking_id uuid;
  v_name text := trim(coalesce(p_customer_name, ''));
  v_phone text := regexp_replace(translate(coalesce(p_customer_phone, ''), '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789'), '[^0-9+]', '', 'g');
  v_note text := nullif(trim(coalesce(p_customer_note, '')), '');
begin
  if p_availability_id is null then
    raise exception 'ظرفیت انتخاب‌شده معتبر نیست.' using errcode = '22023';
  end if;

  if char_length(v_name) < 2 or char_length(v_name) > 100 then
    raise exception 'نام باید بین ۲ تا ۱۰۰ نویسه باشد.' using errcode = '22023';
  end if;

  if v_phone !~ '^(09[0-9]{9}|\+989[0-9]{9}|989[0-9]{9})$' then
    raise exception 'شماره موبایل معتبر ایران را وارد کن.' using errcode = '22023';
  end if;

  if char_length(coalesce(v_note, '')) > 500 then
    raise exception 'توضیحات حداکثر ۵۰۰ نویسه باشد.' using errcode = '22023';
  end if;

  -- Serialize requests for the same slot so two customers cannot take it.
  select a.*
    into v_slot
  from public.khalija_availability a
  where a.id = p_availability_id
  for update;

  if not found then
    raise exception 'این ظرفیت پیدا نشد.' using errcode = 'P0002';
  end if;

  if v_slot.status <> 'open' or v_slot.starts_at <= now() then
    raise exception 'این ظرفیت دیگر آزاد نیست.' using errcode = '55000';
  end if;

  if not exists (
    select 1
    from public.khalija_businesses b
    where b.id = v_slot.business_id
      and b.status = 'approved'
  ) then
    raise exception 'این کسب‌وکار هنوز برای رزرو عمومی فعال نشده است.' using errcode = '55000';
  end if;

  insert into public.khalija_bookings (
    availability_id, business_id, service_id,
    customer_name, customer_phone, customer_note, status
  ) values (
    v_slot.id, v_slot.business_id, v_slot.service_id,
    v_name, v_phone, v_note, 'pending'
  )
  returning id into v_booking_id;

  update public.khalija_availability
  set status = 'booked'
  where id = v_slot.id;

  return v_booking_id;
end;
$$;

create or replace function public.khalija_update_booking_status(
  p_booking_id uuid,
  p_new_status text
)
returns text
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_booking public.khalija_bookings%rowtype;
begin
  if v_user_id is null then
    raise exception 'ابتدا وارد حساب مدیر شو.' using errcode = '28000';
  end if;

  if p_new_status is null or p_new_status not in ('confirmed', 'cancelled') then
    raise exception 'وضعیت درخواستی معتبر نیست.' using errcode = '22023';
  end if;

  select bk.*
    into v_booking
  from public.khalija_bookings bk
  where bk.id = p_booking_id
  for update;

  if not found then
    raise exception 'رزرو پیدا نشد.' using errcode = 'P0002';
  end if;

  if not public.khalija_is_business_owner(v_booking.business_id)
     and not exists (
       select 1
       from public.khalija_business_members m
       where m.business_id = v_booking.business_id
         and m.user_id = v_user_id
         and m.role = 'manager'
     ) then
    raise exception 'اجازه مدیریت این رزرو را نداری.' using errcode = '42501';
  end if;

  if v_booking.status = 'cancelled' then
    raise exception 'این رزرو قبلاً لغو شده است.' using errcode = '55000';
  end if;

  if p_new_status = 'confirmed' and v_booking.status <> 'pending' then
    raise exception 'فقط رزرو در انتظار را می‌توان تأیید کرد.' using errcode = '55000';
  end if;

  update public.khalija_bookings
  set status = p_new_status, updated_at = now()
  where id = p_booking_id;

  if p_new_status = 'cancelled' then
    update public.khalija_availability
    set status = case when starts_at > now() then 'open' else 'cancelled' end
    where id = v_booking.availability_id
      and status = 'booked';
  end if;

  return p_new_status;
end;
$$;

revoke all on function public.khalija_create_booking(uuid, text, text, text) from public;
revoke all on function public.khalija_create_booking(uuid, text, text, text) from authenticated;
revoke all on function public.khalija_create_booking(uuid, text, text, text) from anon;
grant execute on function public.khalija_create_booking(uuid, text, text, text) to anon, authenticated;

revoke all on function public.khalija_update_booking_status(uuid, text) from public;
revoke all on function public.khalija_update_booking_status(uuid, text) from anon;
grant execute on function public.khalija_update_booking_status(uuid, text) to authenticated;

-- Explicitly keep RLS enabled.
alter table public.khalija_bookings enable row level security;
