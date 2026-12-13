-- Khalija multi-booking capacity support
-- Additive and data-preserving. Existing availability and booking rows are retained.
-- RLS remains enabled. Pending and confirmed bookings both consume one seat.

-- The old partial unique index enforced one booking per slot and prevented capacities > 1.
drop index if exists public.khalija_bookings_one_active_per_capacity;
create index if not exists khalija_bookings_active_capacity_idx
  on public.khalija_bookings(availability_id)
  where status in ('pending','confirmed');

-- Reconcile the counter from the existing booking history without deleting records.
with active_counts as (
  select availability_id, count(*)::integer as active_count
  from public.khalija_bookings
  where status in ('pending','confirmed')
  group by availability_id
)
update public.khalija_availability a
set capacity_booked = coalesce(c.active_count,0),
    status = case
      when coalesce(c.active_count,0) >= a.capacity_total then 'booked'
      when coalesce(c.active_count,0) > 0 and coalesce(c.active_count,0) < a.capacity_total then 'open'
      else a.status
    end
from (select a2.id, coalesce(ac.active_count,0) as active_count
      from public.khalija_availability a2
      left join active_counts ac on ac.availability_id=a2.id) c
where a.id=c.id;

comment on column public.khalija_availability.capacity_booked is
  'Number of active pending and confirmed bookings consuming capacity.';
comment on column public.khalija_availability.capacity_remaining is
  'Generated remaining seats; calculated as capacity_total minus active bookings.';

create or replace function public.khalija_create_availability_with_capacity(
  p_business_id uuid,
  p_service_id uuid,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_price_amount bigint default null,
  p_note text default null,
  p_capacity_total integer default 1
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_id uuid;
begin
  if v_user_id is null then
    raise exception 'برای ثبت ظرفیت ابتدا وارد حساب مدیر شو.' using errcode='28000';
  end if;
  if not exists (
    select 1 from public.khalija_businesses b
    where b.id=p_business_id and b.owner_user_id=v_user_id
  ) and not exists (
    select 1 from public.khalija_business_members m
    where m.business_id=p_business_id and m.user_id=v_user_id and m.role='manager'
  ) then
    raise exception 'اجازه ثبت ظرفیت برای این کسب‌وکار را نداری.' using errcode='42501';
  end if;
  if p_service_id is null or not exists (
    select 1 from public.khalija_services s
    where s.id=p_service_id and s.business_id=p_business_id and s.is_active=true
  ) then
    raise exception 'خدمت انتخاب‌شده معتبر یا فعال نیست.' using errcode='22023';
  end if;
  if p_starts_at is null or p_ends_at is null or p_ends_at<=p_starts_at or p_starts_at<=now() then
    raise exception 'زمان شروع باید در آینده و قبل از زمان پایان باشد.' using errcode='22023';
  end if;
  if p_price_amount is not null and p_price_amount<0 then
    raise exception 'قیمت نمی‌تواند منفی باشد.' using errcode='22023';
  end if;
  if p_capacity_total is null or p_capacity_total<1 or p_capacity_total>1000 then
    raise exception 'ظرفیت باید بین ۱ تا ۱۰۰۰ نفر باشد.' using errcode='22023';
  end if;
  if length(coalesce(p_note,''))>500 then
    raise exception 'توضیحات حداکثر ۵۰۰ نویسه باشد.' using errcode='22023';
  end if;
  insert into public.khalija_availability(
    business_id,service_id,starts_at,ends_at,price_amount,note,status,capacity_total,capacity_booked
  ) values (
    p_business_id,p_service_id,p_starts_at,p_ends_at,p_price_amount,
    nullif(trim(coalesce(p_note,'')),''),'open',p_capacity_total,0
  ) returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.khalija_create_booking(
  p_availability_id uuid,
  p_customer_name text,
  p_customer_phone text,
  p_customer_note text default null
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_slot public.khalija_availability%rowtype;
  v_booking_id uuid;
  v_name text := trim(coalesce(p_customer_name,''));
  v_phone text := regexp_replace(translate(coalesce(p_customer_phone,''),'۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩','01234567890123456789'),'[^0-9+]','','g');
  v_note text := nullif(trim(coalesce(p_customer_note,'')),'');
begin
  if p_availability_id is null then raise exception 'ظرفیت انتخاب‌شده معتبر نیست.' using errcode='22023'; end if;
  if char_length(v_name)<2 or char_length(v_name)>100 then raise exception 'نام باید بین ۲ تا ۱۰۰ نویسه باشد.' using errcode='22023'; end if;
  if v_phone !~ '^(09[0-9]{9}|[+]989[0-9]{9}|989[0-9]{9})$' then raise exception 'شماره موبایل معتبر ایران را وارد کن.' using errcode='22023'; end if;
  if char_length(coalesce(v_note,''))>500 then raise exception 'توضیحات حداکثر ۵۰۰ نویسه باشد.' using errcode='22023'; end if;

  select * into v_slot from public.khalija_availability a
  where a.id=p_availability_id for update;
  if not found then raise exception 'این ظرفیت پیدا نشد.' using errcode='P0002'; end if;
  if v_slot.status not in ('open','booked') or v_slot.starts_at<=now() then
    raise exception 'این ظرفیت دیگر قابل رزرو نیست.' using errcode='55000';
  end if;
  if v_slot.capacity_booked>=v_slot.capacity_total then
    raise exception 'ظرفیت این زمان تکمیل شده است.' using errcode='55000';
  end if;
  if not exists(select 1 from public.khalija_businesses b where b.id=v_slot.business_id and b.status='approved') then
    raise exception 'این کسب‌وکار هنوز برای رزرو عمومی فعال نشده است.' using errcode='55000';
  end if;
  if not exists(select 1 from public.khalija_services s where s.id=v_slot.service_id and s.is_active=true) then
    raise exception 'این خدمت دیگر فعال نیست.' using errcode='55000';
  end if;

  insert into public.khalija_bookings(
    availability_id,business_id,service_id,customer_name,customer_phone,customer_note,status
  ) values(v_slot.id,v_slot.business_id,v_slot.service_id,v_name,v_phone,v_note,'pending')
  returning id into v_booking_id;

  update public.khalija_availability
  set capacity_booked=capacity_booked+1,
      status=case when capacity_booked+1>=capacity_total then 'booked' else 'open' end
  where id=v_slot.id;
  return v_booking_id;
end;
$$;

create or replace function public.khalija_update_booking_status(
  p_booking_id uuid,
  p_new_status text
)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_user_id uuid:=auth.uid();
  v_booking public.khalija_bookings%rowtype;
begin
  if v_user_id is null then raise exception 'ابتدا وارد حساب مدیر شو.' using errcode='28000'; end if;
  if p_new_status not in ('confirmed','cancelled') then raise exception 'وضعیت درخواستی معتبر نیست.' using errcode='22023'; end if;
  select * into v_booking from public.khalija_bookings bk where bk.id=p_booking_id for update;
  if not found then raise exception 'رزرو پیدا نشد.' using errcode='P0002'; end if;
  if not public.khalija_is_business_owner(v_booking.business_id) and not exists(
    select 1 from public.khalija_business_members m
    where m.business_id=v_booking.business_id and m.user_id=v_user_id and m.role='manager'
  ) then raise exception 'اجازه مدیریت این رزرو را نداری.' using errcode='42501'; end if;
  if v_booking.status='cancelled' then raise exception 'این رزرو قبلاً لغو شده است.' using errcode='55000'; end if;
  if p_new_status='confirmed' and v_booking.status<>'pending' then raise exception 'فقط رزرو در انتظار را می‌توان تأیید کرد.' using errcode='55000'; end if;

  update public.khalija_bookings set status=p_new_status,updated_at=now() where id=p_booking_id;
  if p_new_status='cancelled' then
    update public.khalija_availability
    set capacity_booked=greatest(capacity_booked-1,0),
        status=case when starts_at>now() and capacity_booked-1<capacity_total then 'open' else 'cancelled' end
    where id=v_booking.availability_id;
  end if;
  return p_new_status;
end;
$$;

create or replace function public.khalija_admin_update_booking_status(
  p_booking_id uuid,
  p_new_status text
)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_booking public.khalija_bookings%rowtype;
begin
  if not public.khalija_is_admin() then raise exception 'اجازه دسترسی ندارید'; end if;
  if p_new_status not in ('confirmed','cancelled') then raise exception 'وضعیت درخواستی معتبر نیست'; end if;
  select * into v_booking from public.khalija_bookings where id=p_booking_id for update;
  if not found then raise exception 'رزرو پیدا نشد'; end if;
  if v_booking.status='cancelled' then raise exception 'این رزرو قبلاً لغو شده است'; end if;
  if p_new_status='confirmed' and v_booking.status<>'pending' then raise exception 'فقط رزرو در انتظار را می‌توان تأیید کرد'; end if;
  update public.khalija_bookings set status=p_new_status,updated_at=now() where id=p_booking_id;
  if p_new_status='cancelled' then
    update public.khalija_availability
    set capacity_booked=greatest(capacity_booked-1,0),
        status=case when starts_at>now() and capacity_booked-1<capacity_total then 'open' else 'cancelled' end
    where id=v_booking.availability_id;
  end if;
  insert into public.khalija_admin_audit_logs(actor_user_id,action,entity_type,entity_id,details)
  values(auth.uid(),'booking_status_changed','booking',p_booking_id,
         jsonb_build_object('old_status',v_booking.status,'new_status',p_new_status));
  return p_new_status;
end;
$$;

revoke all on function public.khalija_create_availability_with_capacity(uuid,uuid,timestamptz,timestamptz,bigint,text,integer) from public,anon;
grant execute on function public.khalija_create_availability_with_capacity(uuid,uuid,timestamptz,timestamptz,bigint,text,integer) to authenticated;
revoke all on function public.khalija_create_booking(uuid,text,text,text) from public;
grant execute on function public.khalija_create_booking(uuid,text,text,text) to anon,authenticated;
revoke all on function public.khalija_update_booking_status(uuid,text) from public,anon;
grant execute on function public.khalija_update_booking_status(uuid,text) to authenticated;
revoke all on function public.khalija_admin_update_booking_status(uuid,text) from public,anon;
grant execute on function public.khalija_admin_update_booking_status(uuid,text) to authenticated;

alter table public.khalija_availability enable row level security;
alter table public.khalija_bookings enable row level security;
