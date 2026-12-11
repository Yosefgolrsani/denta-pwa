-- Khalija lodging inventory and map foundation.
-- Additive only: does not alter existing appointment bookings or business records.
-- Do not execute on the shared Denta Supabase project. RLS remains enabled.

alter table public.khalija_businesses
  add column if not exists location_lat double precision,
  add column if not exists location_lng double precision;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'khalija_businesses_location_lat_range'
      and conrelid = 'public.khalija_businesses'::regclass
  ) then
    alter table public.khalija_businesses
      add constraint khalija_businesses_location_lat_range
      check (location_lat is null or location_lat between -90 and 90);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'khalija_businesses_location_lng_range'
      and conrelid = 'public.khalija_businesses'::regclass
  ) then
    alter table public.khalija_businesses
      add constraint khalija_businesses_location_lng_range
      check (location_lng is null or location_lng between -180 and 180);
  end if;
end $$;

create index if not exists khalija_businesses_map_location_idx
  on public.khalija_businesses (location_lat, location_lng)
  where status = 'approved' and location_lat is not null and location_lng is not null;

create table if not exists public.khalija_lodging_units (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.khalija_businesses(id) on delete restrict,
  title text not null,
  unit_type text not null default 'room',
  description text,
  capacity_guests integer not null default 2 check (capacity_guests between 1 and 30),
  inventory_total integer not null default 1 check (inventory_total between 1 and 500),
  nightly_rate bigint not null check (nightly_rate >= 0),
  amenities text[] not null default '{}',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (char_length(trim(title)) between 2 and 120),
  check (description is null or char_length(description) <= 2000)
);

create index if not exists khalija_lodging_units_business_active_idx
  on public.khalija_lodging_units (business_id, is_active);

create table if not exists public.khalija_lodging_bookings (
  id uuid primary key default gen_random_uuid(),
  unit_id uuid not null references public.khalija_lodging_units(id) on delete restrict,
  business_id uuid not null references public.khalija_businesses(id) on delete restrict,
  check_in date not null,
  check_out date not null,
  quantity integer not null default 1 check (quantity between 1 and 50),
  guest_count integer not null check (guest_count between 1 and 500),
  guest_name text not null,
  guest_phone text not null,
  guest_note text,
  nightly_rate bigint not null check (nightly_rate >= 0),
  total_amount bigint not null check (total_amount >= 0),
  status text not null default 'pending'
    check (status in ('pending','confirmed','cancelled','expired')),
  hold_expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (check_out > check_in),
  check (char_length(guest_name) between 2 and 100),
  check (char_length(guest_phone) between 10 and 16),
  check (guest_note is null or char_length(guest_note) <= 1000)
);

create index if not exists khalija_lodging_bookings_unit_dates_idx
  on public.khalija_lodging_bookings (unit_id, check_in, check_out, status);

create index if not exists khalija_lodging_bookings_business_created_idx
  on public.khalija_lodging_bookings (business_id, created_at desc);

alter table public.khalija_lodging_units enable row level security;
alter table public.khalija_lodging_bookings enable row level security;

drop policy if exists khalija_lodging_units_public_read on public.khalija_lodging_units;
create policy khalija_lodging_units_public_read
on public.khalija_lodging_units for select to anon, authenticated
using (
  (is_active = true and exists (
    select 1 from public.khalija_businesses b
    where b.id = khalija_lodging_units.business_id and b.status = 'approved'
  ))
  or exists (
    select 1 from public.khalija_businesses b
    where b.id = khalija_lodging_units.business_id and b.owner_user_id = (select auth.uid())
  )
  or exists (
    select 1 from public.khalija_business_members m
    where m.business_id = khalija_lodging_units.business_id
      and m.user_id = (select auth.uid()) and m.role = 'manager'
  )
);

drop policy if exists khalija_lodging_bookings_manager_read on public.khalija_lodging_bookings;
create policy khalija_lodging_bookings_manager_read
on public.khalija_lodging_bookings for select to authenticated
using (
  exists (
    select 1 from public.khalija_businesses b
    where b.id = khalija_lodging_bookings.business_id and b.owner_user_id = (select auth.uid())
  )
  or exists (
    select 1 from public.khalija_business_members m
    where m.business_id = khalija_lodging_bookings.business_id
      and m.user_id = (select auth.uid()) and m.role = 'manager'
  )
);

revoke all on table public.khalija_lodging_units from anon, authenticated;
grant select on table public.khalija_lodging_units to anon, authenticated;
revoke all on table public.khalija_lodging_bookings from anon, authenticated;
grant select on table public.khalija_lodging_bookings to authenticated;

-- Public search returns only approved businesses and real remaining inventory.
create or replace function public.khalija_search_lodging(
  p_city text,
  p_check_in date,
  p_check_out date,
  p_guests integer default 1
)
returns table (
  unit_id uuid,
  business_id uuid,
  business_name text,
  province text,
  city text,
  neighborhood text,
  address text,
  location_lat double precision,
  location_lng double precision,
  unit_title text,
  unit_type text,
  description text,
  capacity_guests integer,
  nightly_rate bigint,
  amenities text[],
  inventory_remaining integer
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    u.id, b.id, b.name, b.province, b.city, b.neighborhood, b.address,
    b.location_lat, b.location_lng, u.title, u.unit_type, u.description,
    u.capacity_guests, u.nightly_rate, u.amenities,
    greatest(0, u.inventory_total - coalesce(occupied.reserved, 0))::integer
  from public.khalija_lodging_units u
  join public.khalija_businesses b on b.id = u.business_id
  cross join lateral (
    -- Use the peak occupied inventory on any single night, not the sum
    -- of every booking that overlaps the whole stay.
    select coalesce(max(daily.reserved), 0)::integer as reserved
    from (
      select nights.stay_date, coalesce(sum(lb.quantity), 0)::integer as reserved
      from generate_series(
        p_check_in::timestamp,
        least(p_check_out - 1, p_check_in + 89)::timestamp,
        interval '1 day'
      ) as nights(stay_date)
      left join public.khalija_lodging_bookings lb
        on lb.unit_id = u.id
       and lb.check_in <= nights.stay_date::date
       and lb.check_out > nights.stay_date::date
       and (
         lb.status = 'confirmed'
         or (lb.status = 'pending' and lb.hold_expires_at > now())
       )
      group by nights.stay_date
    ) daily
  ) occupied
  where b.status = 'approved'
    and u.is_active = true
    and lower(b.city) = lower(trim(p_city))
    and p_check_in >= current_date
    and p_check_out > p_check_in
    and p_check_out <= p_check_in + 90
    and p_check_in is not null
    and p_check_out is not null
    and p_guests between 1 and 500
    and u.capacity_guests * (u.inventory_total - occupied.reserved) >= p_guests
    and u.inventory_total > occupied.reserved
  order by u.nightly_rate asc, b.name asc;
$$;

revoke all on function public.khalija_search_lodging(text,date,date,integer) from public;
grant execute on function public.khalija_search_lodging(text,date,date,integer) to anon, authenticated;

-- A single unit row lock serializes concurrent attempts for the same room type.
-- Pending requests hold inventory for 15 minutes; confirmed bookings hold it until cancelled.
create or replace function public.khalija_create_lodging_booking(
  p_unit_id uuid,
  p_check_in date,
  p_check_out date,
  p_quantity integer,
  p_guest_count integer,
  p_guest_name text,
  p_guest_phone text,
  p_guest_note text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_unit public.khalija_lodging_units%rowtype;
  v_business public.khalija_businesses%rowtype;
  v_reserved integer;
  v_nights integer;
  v_total bigint;
  v_booking_id uuid;
  v_phone text := regexp_replace(translate(coalesce(p_guest_phone,''),'۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩','01234567890123456789'),'[^0-9+]','','g');
begin
  if p_check_in is null or p_check_out is null or p_check_in < current_date or p_check_out <= p_check_in or p_check_out > p_check_in + 90 then
    raise exception 'تاریخ ورود و خروج معتبر نیست؛ حداکثر مدت اقامت ۹۰ شب است.' using errcode='22023';
  end if;
  if p_quantity is null or p_quantity < 1 or p_quantity > 50
     or p_guest_count is null or p_guest_count < 1 or p_guest_count > 500 then
    raise exception 'تعداد اتاق یا مهمان معتبر نیست.' using errcode='22023';
  end if;
  if char_length(trim(coalesce(p_guest_name,''))) < 2 or char_length(trim(p_guest_name)) > 100 then
    raise exception 'نام مسافر باید بین ۲ تا ۱۰۰ نویسه باشد.' using errcode='22023';
  end if;
  if v_phone !~ '^(09[0-9]{9}|[+]989[0-9]{9}|989[0-9]{9})$' then
    raise exception 'شماره موبایل معتبر ایران را وارد کن.' using errcode='22023';
  end if;
  if char_length(coalesce(p_guest_note,'')) > 1000 then
    raise exception 'توضیحات حداکثر ۱۰۰۰ نویسه باشد.' using errcode='22023';
  end if;

  select * into v_unit
  from public.khalija_lodging_units
  where id = p_unit_id and is_active = true
  for update;
  if not found then raise exception 'اتاق یا اقامتگاه پیدا نشد.' using errcode='P0002'; end if;

  select * into v_business
  from public.khalija_businesses
  where id = v_unit.business_id and status = 'approved';
  if not found then raise exception 'این اقامتگاه هنوز تأیید نشده است.' using errcode='55000'; end if;

  if p_guest_count > (v_unit.capacity_guests * p_quantity) then
    raise exception 'ظرفیت تعداد مهمانان از تعداد اتاق انتخابی بیشتر است.' using errcode='22023';
  end if;

  -- The busiest individual night determines whether this stay fits.
  select coalesce(max(daily.reserved),0)::integer into v_reserved
  from (
    select nights.stay_date, coalesce(sum(lb.quantity),0)::integer as reserved
    from generate_series(
      p_check_in::timestamp,
      (p_check_out - 1)::timestamp,
      interval '1 day'
    ) as nights(stay_date)
    left join public.khalija_lodging_bookings lb
      on lb.unit_id = v_unit.id
     and lb.check_in <= nights.stay_date::date
     and lb.check_out > nights.stay_date::date
     and (
       lb.status = 'confirmed'
       or (lb.status = 'pending' and lb.hold_expires_at > now())
     )
    group by nights.stay_date
  ) daily;

  if v_reserved + p_quantity > v_unit.inventory_total then
    raise exception 'برای تمام شب‌های انتخاب‌شده ظرفیت کافی باقی نمانده است.' using errcode='55000';
  end if;

  v_nights := p_check_out - p_check_in;
  v_total := v_unit.nightly_rate * v_nights * p_quantity;

  insert into public.khalija_lodging_bookings(
    unit_id,business_id,check_in,check_out,quantity,guest_count,
    guest_name,guest_phone,guest_note,nightly_rate,total_amount,status,hold_expires_at
  ) values (
    v_unit.id,v_unit.business_id,p_check_in,p_check_out,p_quantity,p_guest_count,
    trim(p_guest_name),v_phone,nullif(trim(coalesce(p_guest_note,'')),''),
    v_unit.nightly_rate,v_total,'pending',now() + interval '15 minutes'
  ) returning id into v_booking_id;

  return v_booking_id;
end;
$$;

revoke all on function public.khalija_create_lodging_booking(uuid,date,date,integer,integer,text,text,text) from public;
revoke all on function public.khalija_create_lodging_booking(uuid,date,date,integer,integer,text,text,text) from anon;
grant execute on function public.khalija_create_lodging_booking(uuid,date,date,integer,integer,text,text,text) to anon, authenticated;

-- RLS deliberately remains enabled on both new tables and the existing business table.
alter table public.khalija_businesses enable row level security;
alter table public.khalija_lodging_units enable row level security;
alter table public.khalija_lodging_bookings enable row level security;


-- Owner/manager-only write APIs: no direct public table writes are granted.
create or replace function public.khalija_owner_set_location(
  p_business_id uuid, p_lat double precision, p_lng double precision
) returns boolean
language plpgsql security definer
set search_path = public, auth, pg_temp
as $$
begin
  if auth.uid() is null or not (
    exists(select 1 from public.khalija_businesses b where b.id=p_business_id and b.owner_user_id=auth.uid())
    or exists(select 1 from public.khalija_business_members m where m.business_id=p_business_id and m.user_id=auth.uid() and m.role='manager')
  ) then
    raise exception 'اجازه تغییر موقعیت این کسب‌وکار را ندارید.' using errcode='42501';
  end if;
  if (p_lat is null) <> (p_lng is null)
     or (p_lat is not null and (p_lat not between -90 and 90 or p_lng not between -180 and 180)) then
    raise exception 'مختصات واردشده معتبر نیست.' using errcode='22023';
  end if;
  update public.khalija_businesses set location_lat=p_lat, location_lng=p_lng where id=p_business_id;
  return found;
end;
$$;
revoke all on function public.khalija_owner_set_location(uuid,double precision,double precision) from public;
grant execute on function public.khalija_owner_set_location(uuid,double precision,double precision) to authenticated;

create or replace function public.khalija_owner_save_lodging_unit(
  p_business_id uuid, p_title text, p_unit_type text, p_description text,
  p_capacity_guests integer, p_inventory_total integer, p_nightly_rate bigint,
  p_amenities text[]
) returns uuid
language plpgsql security definer
set search_path = public, auth, pg_temp
as $$
declare v_id uuid;
begin
  if auth.uid() is null or not (
    exists(select 1 from public.khalija_businesses b where b.id=p_business_id and b.owner_user_id=auth.uid())
    or exists(select 1 from public.khalija_business_members m where m.business_id=p_business_id and m.user_id=auth.uid() and m.role='manager')
  ) then
    raise exception 'اجازه ثبت اتاق برای این کسب‌وکار را ندارید.' using errcode='42501';
  end if;
  if not exists(select 1 from public.khalija_businesses b where b.id=p_business_id and b.status='approved') then
    raise exception 'ابتدا باید کسب‌وکار تأیید شود.' using errcode='55000';
  end if;
  if char_length(trim(coalesce(p_title,''))) not between 2 and 120
     or p_capacity_guests not between 1 and 30
     or p_inventory_total not between 1 and 500
     or p_nightly_rate is null or p_nightly_rate < 0 then
    raise exception 'اطلاعات اتاق معتبر نیست.' using errcode='22023';
  end if;
  insert into public.khalija_lodging_units(business_id,title,unit_type,description,capacity_guests,inventory_total,nightly_rate,amenities,is_active)
  values(p_business_id,trim(p_title),coalesce(nullif(trim(p_unit_type),''),'room'),nullif(trim(coalesce(p_description,'')),''),p_capacity_guests,p_inventory_total,p_nightly_rate,coalesce(p_amenities,'{}'),true)
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.khalija_owner_save_lodging_unit(uuid,text,text,text,integer,integer,bigint,text[]) from public;
grant execute on function public.khalija_owner_save_lodging_unit(uuid,text,text,text,integer,integer,bigint,text[]) to authenticated;

-- Business owner/manager can confirm or cancel only their own lodging requests.
-- Confirmation is rejected after the 15-minute inventory hold has expired.
create or replace function public.khalija_owner_update_lodging_booking(
  p_booking_id uuid,
  p_status text
) returns boolean
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_booking public.khalija_lodging_bookings%rowtype;
  v_unit public.khalija_lodging_units%rowtype;
  v_reserved integer;
begin
  if auth.uid() is null then
    raise exception 'برای این عملیات باید وارد حساب مدیر شوی.' using errcode='42501';
  end if;
  if p_status is null or p_status not in ('confirmed','cancelled') then
    raise exception 'وضعیت درخواستی معتبر نیست.' using errcode='22023';
  end if;

  select * into v_booking
  from public.khalija_lodging_bookings
  where id = p_booking_id
  for update;
  if not found then
    raise exception 'درخواست رزرو پیدا نشد.' using errcode='P0002';
  end if;

  if not (
    exists(select 1 from public.khalija_businesses b
      where b.id=v_booking.business_id and b.owner_user_id=auth.uid())
    or exists(select 1 from public.khalija_business_members m
      where m.business_id=v_booking.business_id and m.user_id=auth.uid() and m.role='manager')
  ) then
    raise exception 'اجازه مدیریت این رزرو را ندارید.' using errcode='42501';
  end if;

  if v_booking.status <> 'pending' then
    raise exception 'فقط درخواست‌های در انتظار را می‌توان تغییر داد.' using errcode='55000';
  end if;

  if p_status = 'confirmed' then
    if v_booking.hold_expires_at is null or v_booking.hold_expires_at <= now() then
      raise exception 'مهلت نگهداری ظرفیت تمام شده؛ این رزرو دیگر قابل تأیید نیست.' using errcode='55000';
    end if;

    select * into v_unit
    from public.khalija_lodging_units
    where id=v_booking.unit_id
    for update;

    -- Recheck peak occupied inventory night by night before confirmation.
    select coalesce(max(daily.reserved),0)::integer into v_reserved
    from (
      select nights.stay_date, coalesce(sum(lb.quantity),0)::integer as reserved
      from generate_series(
        v_booking.check_in::timestamp,
        (v_booking.check_out - 1)::timestamp,
        interval '1 day'
      ) as nights(stay_date)
      left join public.khalija_lodging_bookings lb
        on lb.unit_id=v_booking.unit_id
       and lb.id<>v_booking.id
       and lb.check_in <= nights.stay_date::date
       and lb.check_out > nights.stay_date::date
       and (
         lb.status='confirmed'
         or (lb.status='pending' and lb.hold_expires_at > now())
       )
      group by nights.stay_date
    ) daily;

    if v_reserved + v_booking.quantity > v_unit.inventory_total then
      raise exception 'موجودی این واحد دیگر برای تأیید کافی نیست.' using errcode='55000';
    end if;
  end if;

  update public.khalija_lodging_bookings
  set status=p_status, updated_at=now()
  where id=p_booking_id;

  return true;
end;
$$;

revoke all on function public.khalija_owner_update_lodging_booking(uuid,text) from public;
grant execute on function public.khalija_owner_update_lodging_booking(uuid,text) to authenticated;
